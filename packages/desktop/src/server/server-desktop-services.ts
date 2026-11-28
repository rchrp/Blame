// The desktop services the engine host's tools and story service ask for
// (`DesktopServices` in @blame/agent-runtime), on a Blame server. What works
// on files, Git, worktrees, previews and the runtime VM runs here, so an
// agent goes on with no app attached. What only a screen has (a browser,
// the keychain, the GitHub token the app keeps) is asked of the latest
// attached app; with none, each says what it can: no GitHub tools, no
// device keys but the ones already used, a tool that needs the app fails.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type {
  EngineDesktopMethod,
  EngineDesktopMethods,
} from "@blame/agent-runtime/engine-protocol";
import {
  beginEngineGitFlow,
  endEngineGitFlow,
} from "../main/agent-workspaces.ts";
import { vmEngineBinaries } from "../main/engine/engine-binary.ts";
import {
  prepareVmEngine,
  takeVmFile,
  vmEngineTarget,
} from "../main/engine/vm-engine.ts";
import { readGitIdentity } from "../main/git-identity.ts";
import { agentPreviewEnvironment } from "../main/preview-environment/agent-environment.ts";
import { hostGitCommand } from "../main/host-git.ts";
import { requestDevelopmentServing } from "../main/preview-runtime/local/local-preview-serving.ts";
import {
  applyProjectPreviewInitialization,
  checkWorkspaceHostDependencies,
  createStoryWorktree,
  readStoryWorkspaceFile,
  refreshProjectPreviewDependencies,
  removeStoryWorktree,
  stopStoryProjectSetup,
  storyWorktreeHere,
} from "../main/workspace-server.ts";
import {
  ensureRuntimeGitUserIdentity,
  getRuntimeGitIdentity,
  run as runRuntime,
  runtimeManagedPath,
} from "../main/workspace-runtime.ts";
import { ServerCallError } from "./server-protocol.ts";
import type { ServerAgentPreview } from "./server-agent-preview.ts";
import { previewDevtoolsService } from "../main/preview-runtime/preview-devtools-service.ts";

const execFileAsync = promisify(execFile);

/** How the engine host asks for a service (`desktopServices` of @blame/agent-runtime/engine). */
export type DesktopRequest = (
  method: EngineDesktopMethod,
  input: unknown,
  signal?: AbortSignal,
) => Promise<unknown>;

type Input<M extends EngineDesktopMethod> = EngineDesktopMethods[M]["input"];
type Result<M extends EngineDesktopMethod> = EngineDesktopMethods[M]["result"];
type Served = {
  [M in EngineDesktopMethod]?: (
    input: Input<M>,
    signal?: AbortSignal,
  ) => Promise<Result<M>>;
};

export type AskApp = <Answer>(
  method: string,
  input: unknown,
  signal?: AbortSignal,
) => Promise<Answer>;

export type ServerDesktopOptions = {
  /** Asks the latest attached app (`desktop.<service>`, `app.<part>`). */
  ask: AskApp;
  /** The agent's preview tools for a local preview, on this server. */
  agentPreview: ServerAgentPreview;
  /** packages/desktop, where the Linux engine binaries for the VM are found. */
  applicationPath: string;
};

/** The services, as `desktopServices` of the engine host takes them. */
export function serverDesktopRequest(
  options: ServerDesktopOptions,
): DesktopRequest {
  const served = serverServices(options);
  const deviceKeys = new Map<string, unknown>();
  return async (method, input, signal) => {
    const here = served[method] as
      ((input: unknown, signal?: AbortSignal) => Promise<unknown>) | undefined;
    if (here) return here(input, signal);
    try {
      const answer = await options.ask(`desktop.${method}`, input, signal);
      // A key the app gave stays usable while it is away.
      if (method === "deviceCredentialResolve")
        deviceKeys.set(deviceKeyId(input), answer);
      return answer;
    } catch (error) {
      if (!appAway(error)) throw error;
      return withoutApp(method, input, deviceKeys, error);
    }
  };
}

function serverServices({
  ask,
  agentPreview,
  applicationPath,
}: ServerDesktopOptions): Served {
  // A local preview's tools run here; a Direct story's app and a cloud
  // preview are the app's.
  const here = (input: unknown) =>
    (input as { workspaceMode?: string } | undefined)?.workspaceMode ===
    "local-container";
  const previewTool =
    <
      M extends
        "previewDevtools" | "previewDevtoolsCall" | "previewContainerLogs",
    >(
      method: M,
    ) =>
    (input: Input<M>, signal?: AbortSignal) =>
      (here(input)
        ? agentPreview[method](input as never, signal)
        : ask(`desktop.${method}`, input, signal)) as Promise<Result<M>>;
  // The app's own part of a step (its cloud preview, its devices), when one
  // is attached: the rest of the step does not wait for it.
  const askApp = (method: string, input: unknown) =>
    ask(method, input).catch((error: unknown) => {
      if (!appAway(error)) throw error;
    });
  return {
    git: async ({ cwd, args }) => agentGit(cwd, args),
    previewDevtools: previewTool("previewDevtools"),
    previewDevtoolsCall: previewTool("previewDevtoolsCall"),
    previewContainerLogs: previewTool("previewContainerLogs"),
    previewDevtoolsTools: async () =>
      (await previewDevtoolsService.listTools()) as never,
    createStoryWorktree: (input) => createStoryWorktree(input),
    checkHostDependencies: async (input) =>
      (await checkWorkspaceHostDependencies(input)) as { ok: boolean },
    gitIdentity: async ({ root }) => {
      const identity = await readGitIdentity({ root });
      return { available: identity.available, configured: identity.configured };
    },
    prepareStoryTurn: async (input) => {
      void requestDevelopmentServing(input.root).catch(() => undefined);
      await askApp("app.prepareStoryTurn", input);
      return null;
    },
    stopStoryRuntime: async (input) => {
      const [projectSetupStopped] = await Promise.all([
        input.worktree
          ? stopStoryProjectSetup({
              workspaceMode: input.workspaceMode ?? undefined,
              worktree: input.worktree,
            }).catch(() => false)
          : false,
        askApp("app.stopStoryRuntime", {
          storyId: input.storyId,
          workspaceMode: input.workspaceMode,
        }),
      ]);
      return { projectSetupStopped };
    },
    removeStoryWorktree: async (input) => {
      const removed = await removeStoryWorktree({
        ...input,
        workspaceMode: input.workspaceMode ?? undefined,
      });
      if (!removed) throw new Error("Unable to remove worktree.");
      return true;
    },
    storyWorktreeHere: (input) =>
      storyWorktreeHere({
        ...input,
        workspaceMode: input.workspaceMode ?? undefined,
      }),
    readWorkspaceFile: (input) => readStoryWorkspaceFile(input),
    // The variables live on this server: key names and statuses only.
    previewEnvironment: (input) => agentPreviewEnvironment(input) as never,
    beginGitFlow: (input) =>
      beginEngineGitFlow(input.worktree, async (worktree) => {
        await askApp("app.syncBarrier", { worktree });
      }),
    endGitFlow: async ({ operation }) => {
      endEngineGitFlow(operation);
      return null;
    },
    // A repaired preview setup for a local preview (a cloud one is the app's).
    applyPreviewInitialization: async (input) => {
      if (input.workspaceMode === "cloud-mirror")
        return { status: "unavailable" as const };
      await applyProjectPreviewInitialization({
        ...input,
        storyId: input.storyId ?? "preview-repair",
      } as never);
      return { status: "applied" as const };
    },
    // With an app attached it also reloads the preview's browser and waits
    // for the page; without one, the restarted preview passed its checks.
    refreshPreviewDependencies: async (input, signal) => {
      try {
        return await ask("desktop.refreshPreviewDependencies", input, signal);
      } catch (error) {
        if (!appAway(error)) throw error;
      }
      if (input.workspaceMode === "cloud-mirror")
        return {
          diagnostic: "The cloud preview needs the Blame app.",
          status: "failed",
        };
      try {
        const local = await refreshProjectPreviewDependencies(input.worktree);
        return local.status === "not_running" ? local : { status: "ready" };
      } catch (error) {
        return {
          diagnostic: error instanceof Error ? error.message : String(error),
          status: "failed",
        };
      }
    },
    prepareVmEngine: async () => {
      const target = vmEngineTarget();
      if ("missing" in target) throw new Error(target.missing);
      const binaries = vmEngineBinaries({
        applicationPath,
        resourcesPath: applicationPath,
        packaged: false,
        // The VM has this computer's architecture (Lima vz, WSL).
        arch: process.arch === "arm64" ? "arm64" : "x64",
      });
      if ("missing" in binaries) throw new Error(binaries.missing);
      return prepareVmEngine({ ...binaries, target });
    },
    takeVmFile: async ({ path }) => {
      const target = vmEngineTarget();
      if ("missing" in target) return null;
      return (await takeVmFile(target, path)) ?? null;
    },
  } as Served;
}

/** What a service the app serves answers when no app is attached. */
function withoutApp(
  method: EngineDesktopMethod,
  input: unknown,
  deviceKeys: Map<string, unknown>,
  error: unknown,
) {
  switch (method) {
    case "githubMcpTools":
    case "previewDevtoolsTools":
    case "deviceCredentialList":
      return [];
    case "previewScreenshotKnown":
    case "prepareComponentPreview":
      return false;
    case "previewSurfaceInfo":
      return undefined;
    case "deviceCredentialStatus":
      return { available: deviceKeys.size > 0 };
    case "deviceCredentialResolve":
      return deviceKeys.get(deviceKeyId(input)) ?? null;
    // No token reaches the commands of a story while the app is away.
    case "commandCredentials":
      return { githubToken: "" };
    default:
      throw error;
  }
}

function deviceKeyId(input: unknown) {
  const { providerId, label } = (input ?? {}) as {
    providerId?: string;
    label?: string;
  };
  return `${providerId ?? ""}\u0000${label ?? ""}`;
}

function appAway(error: unknown) {
  return (
    error instanceof ServerCallError &&
    (error.code === "client_away" || error.code === "disconnected")
  );
}

// Git where the worktree is: in the runtime VM with its identity, or here.
async function agentGit(cwd: string, args: string[]) {
  if (runtimeManagedPath(cwd)) {
    await ensureRuntimeGitUserIdentity();
    const { name, email } = getRuntimeGitIdentity();
    const { stdout } = await runRuntime("git", args, {
      cwd,
      env: {
        ...process.env,
        ...(name ? { GIT_AUTHOR_NAME: name, GIT_COMMITTER_NAME: name } : {}),
        ...(email
          ? { GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_EMAIL: email }
          : {}),
        GIT_TERMINAL_PROMPT: "0",
        GIT_SSH_COMMAND:
          process.platform === "win32"
            ? "ssh.exe -o BatchMode=yes -o StrictHostKeyChecking=no"
            : "ssh -o BatchMode=yes -o StrictHostKeyChecking=no",
      },
    });
    return stdout;
  }
  const { stdout } = await execFileAsync(hostGitCommand(), args, {
    cwd,
    maxBuffer: 20 * 1024 * 1024,
  });
  return stdout;
}
