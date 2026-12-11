// The desktop services the client tools use: what only the main process has
// (the preview's browser and containers, the screenshot store, the component
// preview server, the session's GitHub token, the project runner). The
// engine host asks for them with `desktop-request` messages; the main
// process answers them in `packages/desktop/src/main/engine/engine-desktop-services.ts`.
// Each service takes one JSON input and the call's signal: an aborted call
// sends `desktop-cancel`, and the main process aborts its work.

import type { EngineCommand } from "@blame/engine-client";
import type {
  ApiConnection,
  ApplyPreviewInitializationInput,
  DeviceCredential,
  DeviceCredentialInput,
  ProviderCredentialSummary,
} from "../types.js";
import type { RenderWebPage } from "../web-research-types.js";
import type { StoryServerSummary } from "./story-protocol.js";
import type { BlameAppRequest } from "./tools/blame-types.js";
import type {
  ComponentPreviewHostInput,
  GithubMcpCallInput,
  GithubMcpToolDescriptor,
  PreviewContainerLogsInput,
  PreviewDependencyRefreshResult,
  PreviewDevtoolsCallInput,
  PreviewDevtoolsProviderInput,
  PreviewDevtoolsTarget,
  PreviewDevtoolsTargetInput,
  PreviewDevtoolsToolDescriptor,
  PreviewEnvironmentToolInput,
  PreviewEnvironmentToolResult,
  PreviewRuntimeContext,
  PreviewScreenshotKnownInput,
  PreviewSurfaceCallInput,
  PreviewSurfaceInfo,
  ProjectAppInput,
} from "./tools/preview-types.js";

/** The services, as the tools call them: the signal travels in the input. */
export type DesktopServices = {
  renderWebPage?: RenderWebPage;
  previewDevtools?(
    input: PreviewDevtoolsTargetInput,
  ): Promise<PreviewDevtoolsTarget | undefined>;
  previewDevtoolsTools?(
    input: PreviewDevtoolsProviderInput,
  ): Promise<readonly PreviewDevtoolsToolDescriptor[]>;
  previewDevtoolsCall?(input: PreviewDevtoolsCallInput): Promise<unknown>;
  previewContainerLogs?(input: PreviewContainerLogsInput): Promise<unknown>;
  previewEnvironment?(
    input: PreviewEnvironmentToolInput,
  ): Promise<PreviewEnvironmentToolResult>;
  previewSurfaceInfo?(
    input: PreviewRuntimeContext,
  ): Promise<PreviewSurfaceInfo | undefined>;
  previewSurfaceCall?(input: PreviewSurfaceCallInput): Promise<unknown>;
  // Whether a stored screenshot belongs to this conversation.
  previewScreenshotKnown?(input: PreviewScreenshotKnownInput): Promise<boolean>;
  // The project's own app, run by Blame's shared project runner.
  projectApp?(input: ProjectAppInput): Promise<unknown>;
  // Renders a component preview, or stops the worktree's preview server.
  componentPreview?(input: ComponentPreviewHostInput): Promise<unknown>;
  // Whether the workspace holds a project the component preview renders
  // (Vite, React, Vue 3, Nuxt 3+, Svelte 5, Angular); when it does, Git
  // ignores the temporary preview files from then on.
  prepareComponentPreview?(input: {
    worktree: string;
    signal?: AbortSignal;
  }): Promise<boolean>;
  // What only the app knows for the self-repair tools (`blame_inspect`,
  // `blame_repair`): its version and runtime VM, its own log, a preview's
  // restart, a stopped runtime's start. JSON in, JSON out.
  blameApp?(input: BlameAppRequest): Promise<unknown>;
  githubMcpTools?(input: {
    sessionId: string;
  }): Promise<readonly GithubMcpToolDescriptor[]>;
  githubMcpCall?(input: GithubMcpCallInput): Promise<unknown>;
  // Opens a sign-in page in the person's browser: ChatGPT's, or an MCP
  // server's (`mcpAuthorization`).
  openExternal?(input: {
    url: string;
    mcpAuthorization?: boolean;
    signal?: AbortSignal;
  }): Promise<null>;
  // Git on the computer that holds the worktree (the runtime VM's included).
  git?(input: { cwd: string; args: string[] }): Promise<string>;
  // Applies a repaired preview setup to a story's managed preview.
  applyPreviewInitialization?(
    input: ApplyPreviewInitializationInput & {
      workspaceMode?: PreviewRuntimeContext["workspaceMode"];
    },
  ): Promise<{ status: "applied" | "unavailable" }>;
  // The GitHub credentials of a session's next harness command: a cloud
  // session's token, or for a story in the runtime VM the token granted for
  // writing (empty, so no inherited token reaches it); `null` keeps the
  // harness's environment.
  commandCredentials?(input: {
    sessionId: string;
    location: "host" | "vm";
  }): Promise<{ githubToken?: string } | null>;
  // A dependency change reaches the session's preview: the preview runtime
  // installs it (a cloud preview syncs first), then its state.
  refreshPreviewDependencies?(
    input: PreviewRuntimeContext,
  ): Promise<PreviewDependencyRefreshResult>;
  // Starts the runtime VM if needed and installs the engine there when it
  // is missing or not this app's; gives the command that serves it over
  // stdio (`limactl shell`, `wsl.exe`).
  prepareVmEngine?(input: Record<string, never>): Promise<EngineCommand>;
  // Reads a file in the runtime VM and removes it (what the VM's harness
  // left for the host, such as a story's project memory); null when none.
  takeVmFile?(input: { path: string }): Promise<string | null>;
  // A story's worktree (or the project folder, in Direct mode), made or
  // reused for its run, on its branch.
  createStoryWorktree?(input: CreateStoryWorktreeInput): Promise<StoryWorktree>;
  // What this computer needs to run a story in that mode (`HostDependencyReport`).
  checkHostDependencies?(input: {
    includeRuntime?: boolean;
    runtimeProfile: "local-container" | "vercel-compose";
    workspaceMode: "local-container" | "cloud-mirror" | "direct" | "host";
  }): Promise<{ ok: boolean }>;
  // On the person's server, before a story starts: the branch it starts from
  // (its own, else the project folder's), sent to the server's copy by an
  // app that has the project open, and given back. With no such app, the
  // copy serves as it is; null with none to start from yet. It throws why
  // the branch may be older there, until a sync of it succeeds.
  syncProject?(input: {
    root: string;
    /** The story's own. */
    targetBranch?: string | null;
  }): Promise<{ targetBranch: string | null } | null>;
  // Whether Git has a name and an email to commit with here.
  gitIdentity?(input: {
    root: string;
  }): Promise<{ available: boolean; configured: boolean }>;
  // Before a story's turn: its development server back, its preview
  // synced, and (for a new session) its GitHub access.
  prepareStoryTurn?(input: {
    session: string;
    projectId: string;
    root: string;
    workspaceMode: "local-container" | "cloud-mirror" | "direct" | "host";
    created: boolean;
    apiConnection: ApiConnection | null;
  }): Promise<null>;
  // Stops what a story runs besides its agent: its project setup and local
  // preview, its devices and its cloud preview.
  stopStoryRuntime?(input: {
    storyId: string;
    worktree?: string | null;
    workspaceMode?: StoryWorktree["workspaceMode"] | null;
  }): Promise<{ projectSetupStopped: boolean }>;
  // Removes a story's worktree with its preview (never the project folder).
  removeStoryWorktree?(input: {
    repositoryRoot: string;
    worktree: string;
    workspaceMode?: StoryWorktree["workspaceMode"] | null;
    projectSetupStopped?: boolean;
  }): Promise<boolean>;
  // An epic's preview: a detached worktree of its branch in the runtime VM,
  // made when `create` asks, else only moved to the branch's commit when it
  // is there (null then).
  syncEpicPreview?(input: {
    repositoryRoot: string;
    branch: string;
    create: boolean;
  }): Promise<{ worktree: string; commit: string } | null>;
  // The epic's preview stopped and its worktree removed.
  removeEpicPreview?(input: {
    repositoryRoot: string;
    branch: string;
  }): Promise<boolean>;
  // Whether a story's own worktree (never the project folder) is on this
  // computer, the runtime VM's included; it throws when Git cannot tell
  // (the VM not running).
  storyWorktreeHere?(input: {
    repositoryRoot: string;
    worktree: string;
    workspaceMode?: StoryWorktree["workspaceMode"] | null;
  }): Promise<boolean>;
  // A file of a workspace (the runtime VM's included); null when there is none.
  readWorkspaceFile?(input: {
    root: string;
    path: string;
  }): Promise<string | null>;
  // A git flow the host runs on a story's worktree: what only the desktop
  // knows of it (in the VM, the worktrees agents write in), its preview
  // synced first, and the worktree counted as written until `endGitFlow`.
  beginGitFlow?(input: {
    method: "approveAndMerge";
    worktree: string;
  }): Promise<{ inVm: boolean; activeWorktrees: string[]; operation: string }>;
  endGitFlow?(input: { operation: string }): Promise<null>;
  // The credentials the person keeps on this computer only (the desktop's
  // keychain store): never sent to the API, answered without it.
  deviceCredentialStatus?(
    input: Record<string, never>,
  ): Promise<{ available: boolean }>;
  deviceCredentialList?(
    input: Record<string, never>,
  ): Promise<ProviderCredentialSummary[]>;
  deviceCredentialResolve?(input: {
    providerId: string;
    label?: string;
  }): Promise<DeviceCredential | null>;
  deviceCredentialSave?(
    input: DeviceCredentialInput,
  ): Promise<ProviderCredentialSummary>;
  deviceCredentialRemove?(input: { id: string }): Promise<null>;
  // The person's Blame servers, for an epic's story placed on one.
  storyServers?(input: Record<string, never>): Promise<StoryServerSummary[]>;
  // A call to the engine host of the server that runs a story: the app
  // reaches it, and merges its approval here as a window's is.
  storyServerCall?(input: {
    runnerId: string;
    method: string;
    input: unknown;
  }): Promise<unknown>;
};

export type CreateStoryWorktreeInput = {
  /** The branch the story recorded on an earlier run or try, if any. */
  branch?: string | null;
  /** Run in the project folder instead of a new worktree. */
  direct?: boolean;
  /** A worktree on this computer itself, never in the runtime VM (a host story). */
  host?: boolean;
  repositoryRoot: string;
  runtimeProfile: "local-container" | "vercel-compose";
  storyId: string;
  storyReference: string;
  /** The branch the story starts from and merges into; else the project folder's. */
  targetBranch?: string | null;
  title: string;
  /** The worktree recorded with that branch: both are kept, whatever the title. */
  worktree?: string | null;
};

export type StoryWorktree = {
  branch: string;
  targetBranch: string | null;
  workspaceMode: "local-container" | "cloud-mirror" | "direct" | "host";
  worktree: string;
};

export type DesktopServiceName = keyof DesktopServices;

type Service<M extends DesktopServiceName> = NonNullable<DesktopServices[M]>;

/** Each service's JSON input and result on the port, for the main process. */
export type DesktopServiceMethods = {
  [M in DesktopServiceName]: {
    input: Omit<Parameters<Service<M>>[0], "signal">;
    result: Awaited<ReturnType<Service<M>>>;
  };
};

export const desktopServiceNames = [
  "renderWebPage",
  "previewDevtools",
  "previewDevtoolsTools",
  "previewDevtoolsCall",
  "previewContainerLogs",
  "previewEnvironment",
  "previewSurfaceInfo",
  "previewSurfaceCall",
  "previewScreenshotKnown",
  "projectApp",
  "componentPreview",
  "prepareComponentPreview",
  "blameApp",
  "githubMcpTools",
  "githubMcpCall",
  "git",
  "openExternal",
  "applyPreviewInitialization",
  "prepareVmEngine",
  "takeVmFile",
  "commandCredentials",
  "refreshPreviewDependencies",
  "createStoryWorktree",
  "checkHostDependencies",
  "syncProject",
  "gitIdentity",
  "prepareStoryTurn",
  "stopStoryRuntime",
  "removeStoryWorktree",
  "storyWorktreeHere",
  "syncEpicPreview",
  "removeEpicPreview",
  "readWorkspaceFile",
  "beginGitFlow",
  "endGitFlow",
  "deviceCredentialStatus",
  "deviceCredentialList",
  "deviceCredentialResolve",
  "deviceCredentialSave",
  "deviceCredentialRemove",
  "storyServers",
  "storyServerCall",
] as const satisfies readonly DesktopServiceName[];

export type DesktopRequest = (
  method: DesktopServiceName,
  input: unknown,
  signal?: AbortSignal,
) => Promise<unknown>;

/** Every service, each one a request to the main process. */
export function desktopServices(request: DesktopRequest): DesktopServices {
  return Object.fromEntries(
    desktopServiceNames.map((method) => [
      method,
      (input: { signal?: AbortSignal }) => {
        const { signal, ...rest } = input ?? {};
        return request(method, rest, signal);
      },
    ]),
  ) as DesktopServices;
}
