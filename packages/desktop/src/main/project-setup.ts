// A worktree's project setup: the files its local preview starts from,
// checked and written, then the preview's start (or only the preparation
// of its images and dependencies), one at a time per worktree, and the
// runtime's cleanup once no start runs.

import type {
  ApplyPreviewInitializationInput,
  ProjectRunConfiguration,
} from "@blame/agent-runtime";
import { parsePreviewManifest } from "@blame/agent-runtime/preview-manifest";
import {
  manifestWithProjectPackageManager,
  projectPackageManager,
} from "@blame/agent-runtime/preview-package-manager";
import { parseRunConfigurations } from "@blame/agent-runtime/project-run-configurations";
import { type PreviewManifest } from "@blame/preview-contract";
import { type RuntimeProfileId } from "@blame/preview-runtime";
import { randomUUID } from "node:crypto";
import { assertHostDependencies } from "./host-dependencies";
import { stalePreviewSetupReason } from "./preview-setup-preflight.ts";
import {
  previewRunConfigurationServiceIds,
  selectedPreviewRunConfiguration,
} from "./preview-run-state";
import { sendToClients } from "./server-events.ts";
import { collectPreviewGarbage } from "./preview-runtime/local/local-preview-cleanup.ts";
import { recordPreviewUse } from "./preview-runtime/local/local-preview-idle.ts";
import {
  compileLocalPreviewPlan,
  LocalPreviewError as PreviewRuntimeError,
  readLocalPreviewManifest,
  readLocalRunConfigurations,
  readLocalRuntimeState,
  type LocalPreviewInitializationOptions,
  writeLocalPreviewInitialization,
  writeLocalRuntimeState,
} from "./preview-runtime/local/local-preview-files.ts";
import {
  localPreviewLogs,
  prefetchLocalPreview,
  stopLocalPreview,
} from "./preview-runtime/local/local-preview-runner.ts";
import { localPreviewChanged } from "./preview-runtime/local/local-preview-changes.ts";
import { startLocalPreviewServing } from "./preview-runtime/local/local-preview-serving.ts";
import { platformWorktreeRoot } from "./workspace-mode.ts";
import {
  dirnameWorkspacePath,
  joinWorkspacePath,
  readFile as readRuntimeFile,
  resolveWorkspacePath as resolveRuntimePath,
} from "./workspace-runtime";
import { runRuntimeGit } from "./workspace-runtime-git.ts";
import {
  removingWorktrees,
  worktreeActivity,
  appendRunLog,
  appendRunLogSection,
  appendRecoveryLog,
  appendTimingLog,
  errorMessage,
} from "./worktree-work.ts";
import { setupEnvironment } from "./setup-environment.ts";
import { startProjectLogStream } from "./project-service-logs.ts";

export type RunProjectSetupInput = {
  worktree: string;
  previewManifest: PreviewManifest;
  runConfigurations: ProjectRunConfiguration[];
  runConfigurationId?: string | null;
  hostDependenciesChecked?: boolean;
  runtimeProfile: RuntimeProfileId;
  databaseMode?: ApplyPreviewInitializationInput["databaseMode"] | null;
};

export type PrepareProjectPreviewInput = RunProjectSetupInput & {
  /**
   * A start follows at once: it prepares images and dependencies itself.
   */
  startsNext?: boolean;
};

type SetupRun = {
  id: string;
  abort: AbortController;
  startedAt: number;
  worktree: string;
};

const setupRuns = new Map<string, SetupRun>();

export async function runProjectSetup(input: RunProjectSetupInput) {
  const { worktree } = await prepareProjectPreviewArtifacts(input);
  return startProjectSetupRun(
    worktree,
    input.runtimeProfile === "local-container",
  );
}

// Preparing a preview starts nothing. When a start follows, the preview is
// already meant to run: recovery makes the start that would be lost.
export async function prepareProjectPreview(input: PrepareProjectPreviewInput) {
  const { worktree } = await prepareProjectPreviewArtifacts(input, {
    selectOnly: !input.startsNext,
  });
  if (input.runtimeProfile === "local-container" && !input.startsNext)
    prefetchProjectPreview(worktree);
  return { prepared: true };
}

// Writes what a local preview starts from: the canonical manifest, compiled
// once here so an invalid one fails now, and the run configurations with
// the selected one.
export function prepareProjectPreviewArtifacts(
  input: PrepareProjectPreviewInput,
  options?: LocalPreviewInitializationOptions,
) {
  return worktreeActivity.run(resolveRuntimePath(input.worktree), () =>
    writeProjectPreviewArtifacts(input, options),
  );
}

async function writeProjectPreviewArtifacts(
  input: PrepareProjectPreviewInput,
  options?: LocalPreviewInitializationOptions,
) {
  const worktree = resolveRuntimePath(input.worktree);
  const env = await setupEnvironment(worktree);
  const manifest = manifestWithProjectPackageManager(
    parsePreviewManifest(input.previewManifest),
    projectPackageManager(
      await readRuntimeFile(joinWorkspacePath(worktree, "package.json")).catch(
        () => undefined,
      ),
    ),
  );
  compileLocalPreviewPlan(manifest);
  const runConfigurations = parseRunConfigurations(input.runConfigurations);
  validateContainerizedRunConfigurations(runConfigurations, manifest);
  await validateProjectSetup(
    worktree,
    // Containerized previews need no tool on this computer.
    "",
    env,
    input.hostDependenciesChecked,
    input.runtimeProfile,
  );
  await timedRecoveryStep(worktree, "initialization files", () =>
    writeLocalPreviewInitialization(
      worktree,
      manifest,
      runConfigurations,
      input.runConfigurationId,
      input.databaseMode,
      options,
    ),
  );
  return { env, worktree };
}

async function validateProjectSetup(
  worktree: string,
  setupScript: string,
  env: NodeJS.ProcessEnv,
  hostDependenciesChecked?: boolean,
  runtimeProfile?: RuntimeProfileId,
) {
  if (!hostDependenciesChecked) {
    await timedRecoveryStep(worktree, "host dependencies", () =>
      assertHostDependencies({ env, runtimeProfile, setupScript }),
    );
  }
  await timedRecoveryStep(worktree, "git repository check", () =>
    assertGitRepository(worktree),
  );
}

function validateContainerizedRunConfigurations(
  configurations: ProjectRunConfiguration[],
  manifest: PreviewManifest,
) {
  const serviceIds = new Set(manifest.services.map(({ id }) => id));
  for (const configuration of configurations) {
    for (const service of configuration.services) {
      if (!serviceIds.has(service)) {
        throw new PreviewRuntimeError(
          "preview_manifest_invalid",
          `Run configuration ${configuration.id} references unknown service ${service}`,
        );
      }
    }
  }
}

// The renderer subscribes to the run's events once it has the run id, so
// the run itself starts on the next tick.
function startProjectSetupRun(worktree: string, startLocalPreview: boolean) {
  const run: SetupRun = {
    id: randomUUID(),
    abort: new AbortController(),
    startedAt: Date.now(),
    worktree,
  };
  setupRuns.set(run.id, run);
  setTimeout(() => void completeProjectSetupRun(run, startLocalPreview), 0);
  return { runId: run.id };
}

async function completeProjectSetupRun(
  run: SetupRun,
  startLocalPreview: boolean,
) {
  const { id: runId, worktree } = run;
  try {
    const previewUrl = startLocalPreview
      ? await startProjectCompose(worktree, {
          output: (chunk) => emitSetupOutput(runId, worktree, "stdout", chunk),
          signal: run.abort.signal,
        })
      : null;
    if (run.abort.signal.aborted) return;
    await finishSetupRun(run);
    emitSetupOutput(
      runId,
      worktree,
      "stdout",
      previewUrl
        ? "Project preview containers are running.\n"
        : "Project runtime is ready.\n",
    );
    emitSetupOutput(runId, worktree, "exit", "0");
  } catch (error) {
    if (run.abort.signal.aborted) return;
    await finishSetupRun(run);
    emitSetupOutput(runId, worktree, "stderr", errorMessage(error));
    emitSetupOutput(runId, worktree, "exit", "1");
  }
}

function finishSetupRun(run: SetupRun) {
  setupRuns.delete(run.id);
  return appendTimingLog(
    run.worktree,
    "setup process runtime",
    Date.now() - run.startedAt,
  );
}

type StartProjectComposeOptions = {
  /** Live output; without it the output goes to the run log. */
  output?: (chunk: string) => void;
  signal?: AbortSignal;
};

export const previewStarts = new Map<string, Promise<string | undefined>>();
export const previewPrefetches = new Map<string, Promise<void>>();

export function startProjectCompose(
  worktree: string,
  options: StartProjectComposeOptions = {},
) {
  const current = previewStarts.get(worktree);
  if (current) return current;
  // A cleanup removes unused images and networks: let it finish first, and
  // a running prefetch of this worktree, whose work the start reuses.
  const next = worktreeActivity
    .run(worktree, async () => {
      await previewCleanup;
      const prefetch = previewPrefetches.get(worktree);
      if (prefetch) {
        void recordPreviewStartStep(
          worktree,
          "Finishing the preparation of images and dependencies",
        );
        await prefetch;
      }
      return startProjectComposeOperation(worktree, options);
    })
    .finally(() => {
      previewStarts.delete(worktree);
      localPreviewChanged(worktree);
    });
  previewStarts.set(worktree, next);
  return next;
}

// Nothing starts a story's preview unless it is asked to. Its images and
// dependency installs are still prepared, so it then starts in seconds: a
// start waits for them and reuses them.
function prefetchProjectPreview(worktree: string) {
  if (worktreeActivity.isClosed(worktree)) return;
  if (previewStarts.has(worktree) || previewPrefetches.has(worktree)) return;
  const next = worktreeActivity
    .run(worktree, async () => {
      await previewCleanup;
      await appendRunLogSection(worktree, "Preparing the preview");
      await prefetchLocalPreview(worktree, {
        log: (chunk) => appendRunLog(worktree, chunk),
      });
    })
    .catch((error) => {
      appendRunLog(
        worktree,
        `Preparing the preview failed: ${errorMessage(error)}\n`,
      );
    })
    .finally(() => {
      previewPrefetches.delete(worktree);
      schedulePreviewCleanup();
    });
  previewPrefetches.set(worktree, next);
}

async function startProjectComposeOperation(
  worktree: string,
  options: StartProjectComposeOptions,
) {
  if (await stopPreviewStartWhenRequested(worktree)) return undefined;
  // A likely stale setup explains a failed start; it never blocks one.
  const stale = await timedRecoveryStep(worktree, "setup preflight", async () =>
    stalePreviewSetupReason(worktree, await readLocalPreviewManifest(worktree)),
  );
  try {
    const previewUrl = await startLocalPreviewServing(worktree, {
      log: options.output ?? ((chunk) => appendRunLog(worktree, chunk)),
      step: (step) => void recordPreviewStartStep(worktree, step),
      timing: (label, durationMs) =>
        void appendTimingLog(worktree, label, durationMs),
      wanted: async () =>
        !options.signal?.aborted &&
        !removingWorktrees.has(worktree) &&
        !(await previewRuntimeStopped(worktree)),
    });
    if (await stopPreviewStartWhenRequested(worktree)) return undefined;
    recordPreviewUse(worktree);
    // A changed lockfile moves the story onto new dependency volumes, often
    // gigabytes each: collect the ones nothing uses anymore.
    schedulePreviewCleanup();
    await startProjectLogStream(worktree);
    return previewUrl;
  } catch (error) {
    await appendServiceLogTail(worktree);
    if (!stale || !(error instanceof Error)) throw error;
    // Docker's own settings: no repair of the setup helps.
    if (
      error instanceof PreviewRuntimeError &&
      error.code === "preview_docker_userns_remap"
    )
      throw error;
    throw new PreviewRuntimeError(
      "preview_setup_stale",
      `${stale} (${error.message})`,
    );
  }
}

// The last lines of every service, so the run log says why a start failed.
async function appendServiceLogTail(worktree: string) {
  const logs = await localPreviewLogs(worktree, undefined, {
    tail: 120,
    timeoutMs: 15_000,
  }).catch(() => undefined);
  const text = `${logs?.stdout ?? ""}${logs?.stderr ?? ""}`.trim();
  if (text) await appendRecoveryLog(worktree, `service logs\n${text}`);
}

let previewCleanupTimer: NodeJS.Timeout | undefined;
let previewCleanup: Promise<void> | undefined;

/**
 * Cleans the Blame Runtime a minute after the last request, once no
 * preview is starting: an image just pulled for a start is not used by a
 * container yet, so the cleanup must not run alongside one.
 */
export function schedulePreviewCleanup() {
  if (previewCleanupTimer) clearTimeout(previewCleanupTimer);
  previewCleanupTimer = setTimeout(() => {
    previewCleanupTimer = undefined;
    if (previewStarts.size || previewPrefetches.size || setupRuns.size) {
      schedulePreviewCleanup();
      return;
    }
    const worktrees = platformWorktreeRoot(
      process.platform,
      process.env,
      "local-container",
    );
    previewCleanup = collectPreviewGarbage([
      worktrees,
      joinWorkspacePath(dirnameWorkspacePath(worktrees), "repos"),
    ])
      .then(
        () => undefined,
        () => undefined,
      )
      .finally(() => {
        previewCleanup = undefined;
      });
  }, 60_000);
  previewCleanupTimer.unref?.();
}

export async function stopRunConfigurationServices(
  worktree: string,
  configuration: ProjectRunConfiguration,
) {
  await stopLocalPreview(
    worktree,
    await runConfigurationServiceIds(worktree, configuration),
  );
}

async function runConfigurationServiceIds(
  worktree: string,
  configuration: ProjectRunConfiguration,
) {
  const manifest = await readProjectPreviewManifest(worktree);
  if (!manifest) {
    throw new PreviewRuntimeError(
      "preview_manifest_invalid",
      "A canonical preview manifest is required",
    );
  }
  return previewRunConfigurationServiceIds(configuration, manifest);
}

async function stopPreviewStartWhenRequested(worktree: string) {
  if (worktreeActivity.isClosed(worktree)) return true;
  const state = await readPreviewRuntimeFileState(worktree);
  if (state.desiredStatus === "running") return false;
  const configurations = await readProjectRunConfigurations(worktree);
  const selected = selectedPreviewRunConfiguration(configurations, state);
  if (selected) await stopRunConfigurationServices(worktree, selected);
  return true;
}

export async function previewRuntimeStopped(worktree: string) {
  return (
    (await readPreviewRuntimeFileState(worktree)).desiredStatus === "stopped"
  );
}

export const readProjectRunConfigurations = readLocalRunConfigurations;
export const readPreviewRuntimeFileState = readLocalRuntimeState;
export const writePreviewRuntimeState: typeof writeLocalRuntimeState = (
  worktree,
  state,
) =>
  worktreeActivity.write(worktree, () =>
    writeLocalRuntimeState(worktree, state),
  );
export const readProjectPreviewManifest = readLocalPreviewManifest;

export function setupRunningForWorktree(worktree: string) {
  return Array.from(setupRuns.values()).some(
    (run) => run.worktree === worktree,
  );
}

/** Every project setup stops: the app or the server is quitting. */
export function abortSetupRuns() {
  Array.from(setupRuns.values()).forEach((run) => run.abort.abort());
  setupRuns.clear();
}

export async function stopSetupRunsForWorktree(worktree: string) {
  for (const run of Array.from(setupRuns.values())) {
    if (run.worktree !== worktree) continue;
    run.abort.abort();
    setupRuns.delete(run.id);
  }
}

async function timedRecoveryStep<T>(
  worktree: string,
  label: string,
  action: () => Promise<T> | T,
) {
  const start = Date.now();
  try {
    return await action();
  } finally {
    await appendTimingLog(worktree, label, Date.now() - start);
  }
}

async function recordPreviewStartStep(worktree: string, step: string) {
  try {
    const state = await readPreviewRuntimeFileState(worktree);
    const lifecycle = state.lifecycle;
    if (lifecycle?.status !== "pending" || lifecycle.phase !== "starting")
      return;
    await writePreviewRuntimeState(worktree, {
      ...state,
      lifecycle: { ...lifecycle, step },
    });
  } catch {}
}

async function assertGitRepository(cwd: string) {
  await runRuntimeGit(cwd, ["rev-parse", "--show-toplevel"]);
}

function emitSetupEvent(
  runId: string,
  type: "stdout" | "stderr" | "exit",
  data: string,
) {
  sendToClients(`workspace:setup:event:${runId}`, { runId, type, data });
}

function emitSetupOutput(
  runId: string,
  worktree: string,
  type: "stdout" | "stderr" | "exit",
  data: string,
) {
  appendRunLog(worktree, setupLogText(type, data));
  emitSetupEvent(runId, type, data);
}

function setupLogText(type: "stdout" | "stderr" | "exit", data: string) {
  if (type !== "exit") return data;
  return `\n[setup exited with code ${data}]\n`;
}
