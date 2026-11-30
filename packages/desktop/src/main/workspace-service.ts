// The workspace and preview services, without Electron: a local preview's
// life (its state, start, stop, restart, recovery, hibernation and
// suspension when nobody uses it), the removal of a story's worktree with
// its preview, and what a story's mode needs on this computer. The app's
// windows reach them through workspace-ipc.ts; a headless Blame server can
// call the same functions.

import type {
  ApplyPreviewInitializationInput,
  ProjectPreviewRuntimeState,
  ProjectRunConfiguration,
} from "@blame/agent-runtime";
import { type RuntimeProfileId } from "@blame/preview-runtime";
import { createHash } from "node:crypto";
import { relative, sep } from "node:path";
import { checkHostDependencies } from "./host-dependencies";
import { inspectWorktreeRemoval } from "./worktree-removal.ts";
import type { DesktopBridgeGrant } from "./preview-browser/preview-bridge-grant";
import { previewComposeProjectName } from "./preview-readiness";
import { PreviewLiveness } from "./preview-liveness";
import { PreviewRecoveryCircuit } from "./preview-recovery-circuit";
import {
  selectedPreviewRunConfiguration,
  shouldStartBrowserPreview,
} from "./preview-run-state";
import {
  idleLocalPreviewLifecycle,
  localPreviewOperationInFlight,
  persistLocalPreviewFailure,
  readyLocalPreviewLifecycle,
  pendingLocalPreviewLifecycle,
  suspendedLocalPreviewLifecycle,
  runLocalPreviewOperation,
  trackLocalPreviewOperation,
} from "./preview-runtime/local/local-preview-lifecycle.ts";
import { LocalPreviewService } from "./preview-runtime/local/local-preview-service";
import {
  previewRecoveryConfigurationFingerprint,
  previewRecoveryFailureFingerprint,
} from "./preview-recovery-fingerprint.ts";
import {
  removePreviewProject,
  runningPreviewWorktrees,
} from "./preview-runtime/local/local-preview-cleanup.ts";
import {
  previewIdleTimeoutMs,
  recordPreviewUse,
  startIdlePreviewSweeper,
} from "./preview-runtime/local/local-preview-idle.ts";
import {
  adoptPausedLocalPreviews,
  configureLocalPreviewHibernation,
  ensureLocalPreviewAwake,
  hibernateLocalPreview,
  localPreviewHibernated,
  localPreviewWaking,
} from "./preview-runtime/local/local-preview-hibernation.ts";
import {
  LocalPreviewError as PreviewRuntimeError,
  localPreviewManifest,
  readLocalPreviewFiles,
  type LocalPreviewFiles,
} from "./preview-runtime/local/local-preview-files.ts";
import {
  localPreviewEndpoints,
  localPreviewHealthy,
  localPreviewProbesPass,
  localPreviewServicesRunning,
  assertLocalPreviewHasServices,
  localPreviewStarts,
  removeLocalPreview,
  stopLocalPreview,
} from "./preview-runtime/local/local-preview-runner.ts";
import {
  forgetPreviewWorktree,
  localPreviewCurrentUrl,
  localPreviewRuntimeState,
  previewWorktreeIsRepository,
  unmanagedPreviewRuntimeState,
} from "./preview-runtime/local/local-preview-state.ts";
import { startReviewBuildSweeper } from "./preview-runtime/local/local-preview-serving.ts";
import { forgetStoryVariables } from "./preview-environment/variables-store.ts";
import { gitSnapshot } from "./workspace-git";
import type { WorkspaceMode } from "./workspace-mode.ts";
import {
  findProjectFilesByName,
  joinWorkspacePath,
  readExistingFiles as readExistingRuntimeFiles,
  resolveWorkspacePath as resolveRuntimePath,
  rm as rmRuntime,
  pathExists as runtimePathExists,
  writeFileAtomic as writeRuntimeFileAtomic,
} from "./workspace-runtime";
import { worktreeRegistered } from "./workspace-runtime-git.ts";
import {
  removingWorktrees,
  removedWorktrees,
  worktreeActivity,
  worktreeLogs,
  appendRunLog,
  flushRunLogs,
  appendRecoveryLog,
  errorMessage,
} from "./worktree-work.ts";
import { setupEnvironment } from "./setup-environment.ts";
import {
  stopProjectLogStreams,
  stopProjectLogStream,
} from "./project-service-logs.ts";
import { removeGitWorktree } from "./story-worktrees.ts";
import {
  abortSetupRuns,
  prepareProjectPreviewArtifacts,
  previewStarts,
  previewPrefetches,
  startProjectCompose,
  schedulePreviewCleanup,
  stopRunConfigurationServices,
  previewRuntimeStopped,
  readProjectRunConfigurations,
  readPreviewRuntimeFileState,
  writePreviewRuntimeState,
  readProjectPreviewManifest,
  setupRunningForWorktree,
  stopSetupRunsForWorktree,
} from "./project-setup.ts";

const previewRequestTimeoutMs = 5_000;

export type ApplyProjectPreviewInitializationInput =
  ApplyPreviewInitializationInput;

export type CheckHostDependenciesInput = {
  includeRuntime?: boolean;
  runtimeProfile?: RuntimeProfileId;
  workspaceMode?: WorkspaceMode;
  setupScript?: string;
  worktree?: string;
};

export type StopProjectSetupInput = {
  workspaceMode?: WorkspaceMode;
  worktree: string;
};

export type RemoveWorktreeInput = {
  projectSetupStopped?: boolean;
  repositoryRoot: string;
  workspaceMode?: WorkspaceMode;
  worktree: string;
};

export type ResolveProjectPreviewUrlInput = {
  worktree: string;
};

export type EnsureProjectPreviewUrlInput = ResolveProjectPreviewUrlInput & {
  workspaceMode?: WorkspaceMode;
};

export type ControlProjectPreviewInput = {
  action: "start" | "stop" | "restart";
  configurationId?: string;
  worktree: string;
};

type PreviewControlSelection = {
  current?: ProjectRunConfiguration;
  selected: ProjectRunConfiguration;
  worktree: string;
};
const previewRecoveries = new Map<string, Promise<string | null>>();
const previewRecoveryCircuit = new PreviewRecoveryCircuit();
const previewLiveness = new PreviewLiveness();
export const localPreviewService = new LocalPreviewService();

/** What this computer needs to run a story or a project setup in that mode. */
export async function checkWorkspaceHostDependencies(
  input: CheckHostDependenciesInput,
) {
  return checkHostDependencies({
    env: await setupEnvironment(
      input.worktree ? resolveRuntimePath(input.worktree) : "",
    ),
    includeRuntime: input.includeRuntime,
    runtimeProfile: input.runtimeProfile,
    workspaceMode: input.workspaceMode,
    setupScript: input.setupScript ?? "",
  });
}

/** Stops a worktree's project setup and its local preview. */
export function stopStoryProjectSetup(input: StopProjectSetupInput) {
  return stopProjectSetup(input);
}

/** Removes a story's worktree with its preview; the project folder stays. */
export function removeStoryWorktree(input: RemoveWorktreeInput) {
  return removeWorktree(input);
}

function writeRuntimeJson(path: string, value: unknown) {
  return writeRuntimeFileAtomic(path, `${JSON.stringify(value, null, 2)}\n`);
}

function operationErrorType(error: unknown) {
  if (error instanceof PreviewRuntimeError) return error.code;
  return error instanceof Error && error.name ? error.name : "Error";
}

export async function stopProjectSetup(input: StopProjectSetupInput) {
  const worktree = resolveRuntimePath(input.worktree);
  await stopSetupRunsForWorktree(worktree);
  if (
    input.workspaceMode === "cloud-mirror" ||
    input.workspaceMode === "direct"
  )
    return true;
  try {
    await stopProjectLogStream(worktree);
    await stopLocalPreview(worktree);
    return true;
  } catch {
    return false;
  }
}

export async function removeWorktree(input: RemoveWorktreeInput) {
  const repositoryRoot = resolveRuntimePath(input.repositoryRoot);
  const worktree = resolveRuntimePath(input.worktree);
  const { mode, state } = await inspectWorktreeRemoval({
    repositoryRoot,
    worktree,
    workspaceMode: input.workspaceMode,
  });
  // Direct mode runs in the project folder, which other agents (chats, plan
  // mode, other Direct stories) share: the story's own agent was stopped by
  // its session. Never delete the folder or stop what else runs in it.
  if (state === "project") {
    await stopSetupRunsForWorktree(worktree);
    return true;
  }
  if (removingWorktrees.has(worktree))
    throw new Error("The workspace is still being removed.");
  removingWorktrees.add(worktree);
  forgetPreviewWorktree(worktree);
  const settled = worktreeActivity.close(worktree);
  worktreeLogs.discard(worktree);
  try {
    await stopSetupRunsForWorktree(worktree);
    await stopProjectLogStream(worktree);
    await settled;
    // A create or prefetch may have completed while removal was waiting.
    const current = await inspectWorktreeRemoval({
      repositoryRoot,
      worktree,
      workspaceMode: mode,
    });
    if (current.state === "project")
      throw new Error("Refusing to delete the project folder.");
    previewRecoveries.delete(worktree);
    if (mode === "local-container") await removeWorktreePreview(worktree);
    if (current.state === "registered")
      await removeGitWorktree(repositoryRoot, worktree, mode);
    else await rmRuntime(worktree);
    if (
      (await runtimePathExists(worktree)) ||
      (await worktreeRegistered(repositoryRoot, worktree, mode))
    )
      throw new Error(
        "Unable to completely remove the worktree. Please retry deletion.",
      );
    removedWorktrees.add(worktree);
    void forgetStoryVariables(worktree);
    return true;
  } finally {
    removingWorktrees.delete(worktree);
  }
}

// A removed worktree takes its containers, network and volumes along; the
// dependency volumes it shared go at the next cleanup once unused.
async function removeWorktreePreview(worktree: string) {
  // Label-based cleanup also works when a failed setup left no valid manifest.
  await removeLocalPreview(worktree).catch(() => undefined);
  if (!(await removePreviewProject(previewComposeProjectName(worktree))))
    throw new Error(
      "Unable to remove the preview containers and volumes. Please retry deletion.",
    );
  schedulePreviewCleanup();
}

export async function resolveProjectPreviewUrl(
  input: ResolveProjectPreviewUrlInput,
  files?: LocalPreviewFiles,
) {
  const worktree = resolveRuntimePath(input.worktree);
  if (removedWorktrees.has(worktree)) return null;
  return (await localPreviewCurrentUrl(worktree, files)) ?? null;
}

export async function localPreviewBridgeGrant(
  worktreeInput: string,
): Promise<DesktopBridgeGrant> {
  const worktree = resolveRuntimePath(worktreeInput);
  if (removedWorktrees.has(worktree))
    throw new Error("Local preview worktree was removed");
  if (!(await previewWorktreeIsRepository(worktree)))
    throw new Error("Local preview worktree is invalid");
  const { routes: endpoints, primary } = await localPreviewEndpoints(worktree);
  if (!endpoints.length)
    throw new Error("Local preview has no published endpoint");
  const expiresAt = new Date(Date.now() + 60_000).toISOString();
  const sessionId = `local:${createHash("sha256")
    .update(worktree)
    .digest("hex")
    .slice(0, 24)}`;
  const routes = endpoints.map((endpoint) => ({
    routeId: `${sessionId}:${endpoint.serviceId}:${endpoint.endpointId}`,
    serviceId: endpoint.serviceId,
    endpointId: endpoint.endpointId,
    logicalHost: "localhost" as const,
    logicalPort: endpoint.port,
    protocol: endpoint.protocol,
    providerUrl: `${endpoint.protocol}://127.0.0.1:${endpoint.port}/`,
    provider: "local" as const,
    capabilityExpiresAt: expiresAt,
  }));
  const primaryRoute = routes.find(
    (route) =>
      route.serviceId === primary?.serviceId &&
      route.endpointId === primary?.endpoint.id,
  );
  return {
    sessionId,
    endpointRevision: 1,
    integratedPreviewRequired: true,
    primaryRouteId: primaryRoute?.routeId ?? routes[0]?.routeId ?? "",
    routes,
  };
}

export async function ensureProjectPreviewUrl(
  input: EnsureProjectPreviewUrlInput,
) {
  if (
    input.workspaceMode === "cloud-mirror" ||
    input.workspaceMode === "direct"
  )
    return null;
  const worktree = resolveRuntimePath(input.worktree);
  if (removedWorktrees.has(worktree)) return null;
  if (removingWorktrees.has(worktree)) return null;
  if (!(await previewWorktreeIsRepository(worktree))) return null;
  if (setupRunningForWorktree(worktree)) return null;
  const files = await readLocalPreviewFiles(worktree);
  const { configurations, state: runtimeState } = files;
  const manifest = localPreviewManifest(files);
  if (runtimeState.desiredStatus === "stopped") return null;
  if (!shouldStartBrowserPreview(configurations, runtimeState, manifest)) {
    return null;
  }
  const currentUrl = await resolveProjectPreviewUrl({ worktree }, files);
  // Polled for every story: a hibernated preview serves once woken.
  if (currentUrl && localPreviewHibernated(worktree)) return currentUrl;
  if (
    currentUrl &&
    (await previewLiveness.serving(worktree, {
      answers: () => previewAnswers(currentUrl),
      servicesRunning: () => localPreviewServicesRunning(worktree),
      probesPass: () => previewProbesPass(worktree),
    }))
  )
    return currentUrl;
  previewLiveness.forget(worktree);
  const recovery = previewRecoveries.get(worktree);
  if (recovery) return recovery;
  const configurationFingerprint = previewRecoveryConfigurationFingerprint({
    configurations,
    files: await previewRecoveryFingerprintFiles(worktree),
    manifest,
    runtimeState,
  });
  const decision = previewRecoveryCircuit.decision(
    worktree,
    configurationFingerprint,
  );
  if (!decision.allowed) {
    await appendRecoveryLog(
      worktree,
      `preview recovery deferred for ${decision.retryAfterMs}ms`,
    );
    return null;
  }
  const nextRecovery = recoverProjectPreview(worktree)
    .then((result) => {
      previewRecoveryCircuit.succeeded(worktree);
      return result;
    })
    .catch((error) => {
      previewRecoveryCircuit.failed(
        worktree,
        configurationFingerprint,
        previewRecoveryFailureFingerprint(
          configurationFingerprint,
          configurations,
          runtimeState,
          error,
          operationErrorType(error),
        ),
      );
      throw error;
    })
    .finally(() => {
      previewRecoveries.delete(worktree);
    });
  previewRecoveries.set(worktree, nextRecovery);
  return nextRecovery;
}

export async function projectPreviewRuntimeState(
  worktreeInput: string,
  workspaceMode: WorkspaceMode = "local-container",
): Promise<ProjectPreviewRuntimeState> {
  const worktree = resolveRuntimePath(worktreeInput);
  // No managed preview runs for these: report it as stopped.
  if (workspaceMode === "cloud-mirror" || workspaceMode === "direct")
    return unmanagedPreviewRuntimeState(worktree);
  // Read before the files: an operation that settles during this read has
  // written its result by the time it stops being in flight.
  const inFlight =
    localPreviewOperationInFlight(worktree) || previewStarts.has(worktree);
  return localPreviewRuntimeState(worktree, {
    inFlight,
    waking: localPreviewWaking(worktree),
    served: !removedWorktrees.has(worktree),
  });
}

export async function projectPreviewLifecycleState(worktreeInput: string) {
  const worktree = resolveRuntimePath(worktreeInput);
  const persisted = await readPreviewRuntimeFileState(worktree);
  if (persisted.desiredStatus === "stopped") {
    if (
      persisted.lifecycle?.status === "error" ||
      persisted.lifecycle?.phase === "stopping" ||
      persisted.lifecycle?.phase === "suspending" ||
      persisted.lifecycle?.phase === "suspended"
    ) {
      return persisted.lifecycle;
    }
    return idleLocalPreviewLifecycle(persisted.lifecycle?.since);
  }
  if (persisted.lifecycle?.status === "error") {
    return persisted.lifecycle;
  }
  return (await projectPreviewRuntimeState(worktree)).lifecycle;
}

export async function controlProjectPreview(input: ControlProjectPreviewInput) {
  const worktree = resolveRuntimePath(input.worktree);
  // Starting the hibernated configuration only wakes it.
  if (input.action === "start" && localPreviewHibernated(worktree)) {
    const { selectedConfigurationId: hibernated } =
      await readPreviewRuntimeFileState(worktree);
    if ((input.configurationId || hibernated) === hibernated) {
      await ensureLocalPreviewAwake(worktree, "a start request");
      return projectPreviewRuntimeState(worktree);
    }
  }
  // In flight from the request on, so no read sees it half applied; the
  // state it returns is read once it settled.
  await trackLocalPreviewOperation(worktree, () =>
    controlProjectPreviewNow(input),
  );
  return projectPreviewRuntimeState(worktree);
}

async function controlProjectPreviewNow(input: ControlProjectPreviewInput) {
  return worktreeActivity.run(resolveRuntimePath(input.worktree), async () => {
    const selection = await previewControlSelection(input);
    recordPreviewUse(selection.worktree);
    await appendRecoveryLog(
      selection.worktree,
      `run configuration ${input.action}: ${selection.selected.id}`,
    );
    if (input.action === "stop") return stopProjectPreview(selection);
    previewRecoveryCircuit.reset(selection.worktree);
    return startProjectPreview(selection, input.action === "restart");
  });
}

export async function refreshProjectPreviewDependencies(worktreeInput: string) {
  const worktree = resolveRuntimePath(worktreeInput);
  const state = await readPreviewRuntimeFileState(worktree);
  if (state.desiredStatus !== "running")
    return { status: "not_running" as const };
  await refreshProjectDependencyArtifacts(worktree);
  previewRecoveryCircuit.reset(worktree);
  await controlProjectPreview({ action: "restart", worktree });
  return { status: "ready" as const };
}

export async function applyProjectPreviewInitialization(
  input: ApplyProjectPreviewInitializationInput,
) {
  const worktree = resolveRuntimePath(input.worktree);
  return worktreeActivity.run(worktree, async () => {
    const state = await readPreviewRuntimeFileState(worktree);
    const running = state.desiredStatus === "running";
    if (running) await controlProjectPreview({ action: "stop", worktree });
    await prepareProjectPreviewArtifacts(
      {
        worktree,
        previewManifest: input.previewManifest,
        runConfigurations: input.runConfigurations,
        // Not prepared yet, it is on its story's.
        runConfigurationId:
          state.selectedConfigurationId ?? input.runConfigurationId,
        hostDependenciesChecked: true,
        runtimeProfile: "local-container",
        databaseMode: input.databaseMode,
      },
      { selectOnly: !running, repair: true },
    );
    // A start checks the repair, be it the first one of a preview that was
    // on its configuration before it. One that was stopped, or sleeps,
    // stays so.
    if (
      running ||
      (!state.lifecycle &&
        (await localPreviewStarts(worktree, state.selectedConfigurationId)))
    ) {
      await controlProjectPreview({ action: "start", worktree });
      await writeProjectPreviewRepairCandidate(worktree, input);
    }
  });
}

async function writeProjectPreviewRepairCandidate(
  worktree: string,
  input: ApplyProjectPreviewInitializationInput,
) {
  const sourceTree = await gitSnapshot({
    id: `preview-repair-${input.storyId}`,
    root: worktree,
  });
  await writeRuntimeJson(
    joinWorkspacePath(
      worktree,
      ".blame",
      "initialization",
      "preview-repair.json",
    ),
    {
      databaseMode: input.databaseMode,
      previewManifest: input.previewManifest,
      reason: input.reason,
      repairSessionId: input.repairSessionId,
      runConfigurations: input.runConfigurations,
      sourceTree,
    },
  );
}

async function refreshProjectDependencyArtifacts(worktree: string) {
  const [manifest, runConfigurations, state] = await Promise.all([
    readProjectPreviewManifest(worktree),
    readProjectRunConfigurations(worktree),
    readPreviewRuntimeFileState(worktree),
  ]);
  if (!manifest) return;
  await prepareProjectPreviewArtifacts({
    worktree,
    previewManifest: manifest,
    runConfigurations,
    runConfigurationId: state.selectedConfigurationId,
    hostDependenciesChecked: true,
    runtimeProfile: "local-container",
  });
}

async function previewRecoveryFingerprintFiles(worktree: string) {
  const paths = await dependencyInputPaths(worktree);
  const contents = await readExistingRuntimeFiles(
    paths.map(({ path }) => path),
  );
  return paths.flatMap(({ file, path }) => {
    const content = contents[path];
    return typeof content === "string" ? [{ content, file }] : [];
  });
}

async function previewControlSelection(input: ControlProjectPreviewInput) {
  assertPreviewRunnerAction(input.action);
  const worktree = resolveRuntimePath(input.worktree);
  const configurations = await readProjectRunConfigurations(worktree);
  const state = await readPreviewRuntimeFileState(worktree);
  const current = selectedPreviewRunConfiguration(configurations, state);
  const selected = input.configurationId
    ? configurations.find(({ id }) => id === input.configurationId)
    : current;
  if (!selected) throw new Error("Preview run configuration not found");
  return {
    current,
    selected,
    worktree,
  } satisfies PreviewControlSelection;
}

async function stopProjectPreview(
  selection: PreviewControlSelection,
  options: { suspend?: boolean } = {},
) {
  const { current, selected, worktree } = selection;
  await runLocalPreviewOperation(
    worktree,
    selected.id,
    "stopped",
    options.suspend ? "suspending" : "stopping",
    async () => {
      if (current && current.id !== selected.id) {
        await stopRunConfigurationServices(worktree, current);
      }
      await stopRunConfigurationServices(worktree, selected);
      return options.suspend
        ? suspendedLocalPreviewLifecycle()
        : idleLocalPreviewLifecycle();
    },
    writePreviewRuntimeState,
    readPreviewRuntimeFileState,
  );
  return projectPreviewRuntimeState(worktree);
}

// Stops a preview nobody used for a while, as suspended: opening it in the
// app starts it again, and so do the agent's preview tools.
async function suspendIdleProjectPreview(worktree: string) {
  if (previewStarts.has(worktree) || previewPrefetches.has(worktree)) return;
  const state = await readPreviewRuntimeFileState(worktree);
  if (state.desiredStatus !== "running") return;
  if (state.lifecycle?.status === "pending") return;
  const selection = await previewControlSelection({ action: "stop", worktree });
  await appendRecoveryLog(
    worktree,
    `run configuration suspended after ${previewIdleTimeoutMs / 60_000} minutes without use: ${selection.selected.id}`,
  );
  await stopProjectPreview(selection, { suspend: true });
}

// Hibernates a ready preview nobody used for a few minutes.
async function hibernateIdleProjectPreview(worktree: string) {
  if (previewStarts.has(worktree) || previewPrefetches.has(worktree)) return;
  if (localPreviewOperationInFlight(worktree)) return;
  const state = await readPreviewRuntimeFileState(worktree);
  if (state.desiredStatus !== "running" || state.lifecycle?.status !== "ready")
    return;
  await hibernateLocalPreview(worktree);
}

/** Starts hibernating, then stopping, the local previews nobody uses. */
export function startIdlePreviewSuspension() {
  configureLocalPreviewHibernation({
    log: (worktree, line) => void appendRecoveryLog(worktree, line),
    // Only a preview still wanted: a stop may have overtaken a hibernation.
    restart: async (worktree) => {
      const { desiredStatus } = await readPreviewRuntimeFileState(worktree);
      if (desiredStatus === "running")
        await controlProjectPreview({ action: "restart", worktree });
    },
  });
  startIdlePreviewSweeper({
    runningWorktrees: () =>
      adoptPausedLocalPreviews().then(() => runningPreviewWorktrees()),
    hibernated: localPreviewHibernated,
    hibernate: hibernateIdleProjectPreview,
    suspend: suspendIdleProjectPreview,
  });
  // Stories in review serve a production build where the manifest has one.
  startReviewBuildSweeper({
    runningWorktrees: () => runningPreviewWorktrees(),
    restart: (worktree) => startProjectCompose(worktree),
    log: appendRunLog,
  });
}

async function startProjectPreview(
  selection: PreviewControlSelection,
  restart: boolean,
) {
  const { current, selected, worktree } = selection;
  await runLocalPreviewOperation(
    worktree,
    selected.id,
    "running",
    restart ? "stopping" : "starting",
    async () => {
      if (current && current.id !== selected.id) {
        await stopRunConfigurationServices(worktree, current);
      }
      if (restart) {
        await stopRunConfigurationServices(worktree, selected);
        await writePreviewRuntimeState(worktree, {
          desiredStatus: "running",
          lifecycle: pendingLocalPreviewLifecycle("starting"),
          selectedConfigurationId: selected.id,
        });
      }
      await assertLocalPreviewHasServices(worktree, selected);
      await startProjectCompose(worktree);
      // Ready once the start has passed its readiness checks, not when
      // the containers merely run.
      return (await previewRuntimeStopped(worktree))
        ? undefined
        : readyLocalPreviewLifecycle();
    },
    writePreviewRuntimeState,
    readPreviewRuntimeFileState,
  );
  return projectPreviewRuntimeState(worktree);
}

function assertPreviewRunnerAction(action: string) {
  if (action === "start" || action === "stop" || action === "restart") return;
  throw new Error("Preview runner action is invalid");
}

async function previewProbesPass(worktree: string) {
  const passed = await localPreviewProbesPass(worktree);
  if (!passed)
    await appendRecoveryLog(worktree, "preview functional check failed");
  return passed;
}

async function recoverProjectPreview(worktree: string) {
  if (await previewRuntimeStopped(worktree)) return null;
  if (removedWorktrees.has(worktree)) return null;
  if (removingWorktrees.has(worktree)) return null;
  await appendRecoveryLog(worktree, "compose starting");
  // A recovery is a start: it owns the lifecycle until it settles.
  return trackLocalPreviewOperation(worktree, async () => {
    try {
      const previewUrl = await startProjectCompose(worktree);
      await appendRecoveryLog(
        worktree,
        previewUrl
          ? `preview ready at ${previewUrl}`
          : "run configuration ready",
      );
      await settleRecoveredPreview(worktree);
      return previewUrl ?? null;
    } catch (error) {
      await stopProjectLogStream(worktree);
      await appendRecoveryLog(worktree, errorMessage(error).trim());
      const state = await readPreviewRuntimeFileState(worktree);
      if (state.desiredStatus === "running" && state.selectedConfigurationId)
        await persistLocalPreviewFailure(
          worktree,
          state.selectedConfigurationId,
          "running",
          error,
          writePreviewRuntimeState,
        );
      throw error;
    }
  });
}

async function settleRecoveredPreview(worktree: string) {
  const state = await readPreviewRuntimeFileState(worktree);
  if (state.desiredStatus !== "running") return;
  await writePreviewRuntimeState(worktree, {
    ...state,
    lifecycle: readyLocalPreviewLifecycle(),
  });
}

export async function shutdownWorkspaceProcesses() {
  abortSetupRuns();
  stopProjectLogStreams();
  await flushRunLogs();
}

const dependencyHashFiles = [
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
];

async function dependencyInputPaths(worktree: string) {
  const rootPaths = dependencyHashFiles.map((file) => ({
    file,
    path: joinWorkspacePath(worktree, file),
  }));
  const manifests = await findProjectFilesByName(worktree, "package.json");
  const manifestPaths = manifests.map((path) => ({
    file: relative(worktree, path).split(sep).join("/"),
    path,
  }));
  return uniqueDependencyInputPaths([...rootPaths, ...manifestPaths]);
}

function uniqueDependencyInputPaths(
  paths: Array<{ file: string; path: string }>,
) {
  return Array.from(
    new Map(paths.map((input) => [input.path, input])).values(),
  );
}

export async function projectRuntimeHealthy(worktreeInput: string) {
  return localPreviewHealthy(resolveRuntimePath(worktreeInput));
}

// Any answer, even a 500 from code the agent is changing, means the server
// is up: restarting it would not change the page.
async function previewAnswers(url: string) {
  try {
    const response = await fetch(url, {
      method: "GET",
      signal: AbortSignal.timeout(previewRequestTimeoutMs),
    });
    await response.body?.cancel().catch(() => undefined);
    return true;
  } catch {
    return false;
  }
}
