import type { EnginePlatformClient } from "@blame/agent-runtime/engine-protocol";
import type {
  ApiConnection,
  DirectStoryFilesInput,
  DirectStoryFilesResult,
  ProjectInitializationDiagnostics,
  ApplyPreviewInitializationInput,
  PreviewManifest,
  ProjectPreviewRuntimeState,
  ProjectRunConfiguration,
  PullRequestAvailability,
  PullRequestAvailabilityInput,
  PullRequestState,
  PullRequestStateInput,
} from "@blame/agent-runtime";
import type {
  BacklogStatusPipRequest,
  BacklogStatusPipSnapshot,
  CloudAuthRequestClient,
  DeployClient,
  GitCommandResult,
  GitLogCommit,
  GitStatusResult,
  SecurityAuditClient,
} from "@blame/app";
import type {
  AgentScreenshotsClient,
  AgentGithubAccessClient,
  AgentImportClient,
  McpServersClient,
  PreviewEnvironmentClient,
  PreviewServingSettingsClient,
} from "@blame/app";
import type {
  IssueReport,
  RuntimeOperationEvent,
  RuntimeOperationKind,
  RuntimeOperationState,
  RuntimePowerEvent,
  RuntimeProgress,
} from "@blame/app";
import type { HostDependencyReport } from "../main/host-dependencies";
import type { RuntimeStatusReport } from "../main/runtime-manager";
import type {
  FinishNewProjectInput,
  PrepareNewProjectInput,
} from "../main/project-creation";
import type { ReleaseNotes } from "../main/whats-new";
import type {
  PreviewLogEvent,
  PreviewSessionCommand,
  PreviewSessionEvent,
  PreviewSessionView,
  LiveSyncStatus,
  RuntimeProfileId,
} from "@blame/preview-runtime";

export type OpenDirectoryPickerOptions = {
  title?: string;
  multiple?: boolean;
};

export type WorkspaceEntry = {
  name: string;
  path: string;
  type: "directory" | "file";
};

export type WorktreeResult = {
  worktree: string;
  branch: string;
  // The branch the story started from and merges into.
  targetBranch: string | null;
  workspaceMode: "local-container" | "cloud-mirror" | "direct" | "host";
};

export type GitBranchList = {
  // Null when the folder is on a detached HEAD.
  current: string | null;
  local: string[];
  // Remote branches with no local branch yet, such as "origin/feature".
  remote: string[];
};

export type ProjectSetupEvent = {
  runId: string;
  type: "stdout" | "stderr" | "exit";
  data: string;
};

export type GitConflictFile = {
  base: string;
  current: string;
  incoming: string;
  path: string;
  result: string;
};

export type CloneRepositoryInput = {
  runId: string;
  url: string;
  parentPath: string;
  folderName: string;
  // A short GitHub installation token, for a private repository.
  token?: string;
};

export type CloneProgressEvent = {
  label: string;
  percent: number;
};

export type ProjectCreationEvent = {
  type: "stdout" | "stderr" | "exit";
  data: string;
};

export type ProjectServiceLogEvent = {
  streamId: string;
  type: "stdout" | "stderr" | "exit";
  data: string;
};

export type TerminalEvent = {
  id: string;
  type: "stdout" | "stderr" | "exit";
  data: string;
};

export type PreviewBrowserBounds = {
  height: number;
  width: number;
  x: number;
  y: number;
};

export type PreviewBrowserState = {
  error?: string;
  id: string;
  loading: boolean;
  url?: string;
};

// One window per open project.
// The open project's app, for the app's shared runner: who holds its port,
// and the agent's requests about it (answered by this window).
export type ProjectApp = {
  inspectPort(input: {
    port: number;
    projectPath: string;
  }): Promise<import("../main/local-port-owner").LocalPortOwner>;
  onRequest(
    callback: (request: { action: "start" | "status"; id: string }) => void,
  ): () => void;
  respond(
    id: string,
    result: import("../main/ipc/project-app-ipc").ProjectAppResult,
  ): Promise<boolean>;
};

// What the app sends on its own; see main/privacy-preferences.ts.
export type PrivacyPreferences = { updateChecks: boolean };

export type PrivacyClient = {
  get(): Promise<PrivacyPreferences>;
  set(preferences: PrivacyPreferences): Promise<PrivacyPreferences>;
};

// The release notes shown once after an update; see main/whats-new.ts.
export type WhatsNewClient = {
  current(): Promise<ReleaseNotes | null>;
  dismiss(version: string): Promise<void>;
  onAvailable(callback: (notes: ReleaseNotes) => void): () => void;
  pending(): Promise<ReleaseNotes | null>;
};

export type GitIdentityClient = {
  read(input?: {
    root?: string;
  }): Promise<import("../main/git-identity").GitIdentity>;
  save(
    input: import("../main/git-identity").GitIdentityInput,
  ): Promise<import("../main/git-identity").GitIdentityInput>;
};

export type ProjectWindows = {
  onMenuAction(callback: (action: "new" | "open") => void): () => void;
  focusProject(path: string): Promise<boolean>;
  openProject(path: string): Promise<"focused" | "opened" | undefined>;
  reportProject(path: string | null): void;
};

export type WindowControls = {
  close(): void;
  isFocused(): Promise<boolean>;
  isMaximized(): Promise<boolean>;
  minimize(): Promise<void>;
  onFocused(callback: (focused: boolean) => void): () => void;
  onMaximized(callback: (maximized: boolean) => void): () => void;
  // macOS: shows or hides the window's own buttons.
  setButtonsVisible(visible: boolean): void;
  // macOS: moves the window's buttons from where they sit by default.
  setButtonsOffset(x: number, y: number): void;
  setPresentation(input: WindowPresentationInput): Promise<boolean>;
  toggleMaximize(): Promise<void>;
};

export type WindowPresentationInput = {
  pathname: string;
  role: "compact" | "workspace";
};

export type DesktopUpdatePhase =
  | "idle"
  | "checking"
  | "available"
  | "not-available"
  | "downloading"
  | "downloaded"
  | "error"
  | "unsupported";

export type DesktopUpdateChannel = "stable" | "beta";

export type DesktopUpdateStatus = {
  channel: DesktopUpdateChannel;
  currentVersion: string;
  error?: string;
  latestVersion?: string;
  phase: DesktopUpdatePhase;
  progress?: number;
  reason?: string;
  releaseDate?: string;
  releaseNotes?: string;
};

export type DesktopUpdates = {
  check(): Promise<DesktopUpdateStatus>;
  download(): Promise<DesktopUpdateStatus>;
  getStatus(): Promise<DesktopUpdateStatus>;
  install(): Promise<DesktopUpdateStatus>;
  onStatus(callback: (status: DesktopUpdateStatus) => void): () => void;
  setChannel(channel: DesktopUpdateChannel): Promise<DesktopUpdateStatus>;
};

export type NotificationTarget = {
  pathname: string;
  storyId?: string;
  chatId?: string;
  tab?: string;
};

export type SystemNotificationInput = {
  body?: string;
  title: string;
  target?: NotificationTarget;
};

export type SystemNotifications = {
  show(input: SystemNotificationInput): Promise<boolean>;
  onClick(callback: (target: NotificationTarget) => void): () => void;
};

export type AppStatus = {
  setActivity(input: { running: number; keepAwake?: boolean }): Promise<void>;
  requestAttention(): Promise<void>;
};

export type BacklogStatusPip = {
  onRequest(callback: (request: BacklogStatusPipRequest) => void): () => void;
  onSnapshot(
    callback: (snapshot: BacklogStatusPipSnapshot) => void,
  ): () => void;
  open(): Promise<boolean>;
  publish(snapshot: BacklogStatusPipSnapshot): void;
  request(input: BacklogStatusPipRequest): Promise<boolean>;
  close(): void;
  setMode(input: {
    compact: boolean;
    contentHeight?: number;
  }): Promise<boolean>;
};

export type BlameDesktopApi = {
  previewDevices: import("@blame/app").PreviewDevicesClient;
  previewTerminal: import("@blame/app").PreviewTerminalClient;
  runLogs: import("@blame/app").RunLogsClient;
  storyServers: import("@blame/app").StoryServersClient;
  previewSurfaces: import("@blame/app").PreviewSurfacesClient;
  auth: {
    onCallback(
      callback: (result: { code?: string; error?: string }) => void,
    ): () => void;
    request: CloudAuthRequestClient["request"];
    ready(): void;
  };
  billing: {
    onRefreshLicense(callback: () => void): () => void;
    ready(): void;
  };
  localApi: import("@blame/app").LocalApiClient;
  deploy: DeployClient;
  openDirectoryPicker(
    options?: OpenDirectoryPickerOptions,
  ): Promise<string | string[] | null>;
  requestMicrophoneAccess(): Promise<boolean>;
  openMicrophoneSettings(): Promise<void>;
  openExternalLink(url: string): void;
  reportIssue(report: IssueReport): Promise<void>;
  openPath(path: string): Promise<string>;
  openAttachment(input: { name: string; content: Uint8Array }): Promise<void>;
  backlogStatusPip: BacklogStatusPip;
  platform: NodeJS.Platform;
  // Nothing blurs the desktop behind this window, so it paints opaque.
  opaqueWindow: boolean;
  systemNotifications: SystemNotifications;
  appStatus: AppStatus;
  appearance: import("@blame/app").AppearanceClient;
  updates: DesktopUpdates;
  mcp: McpServersClient;
  windowControls: WindowControls;
  projectApp: ProjectApp;
  gitIdentity: GitIdentityClient;
  speechKey: import("@blame/app").SpeechOwnKeyClient;
  privacy: PrivacyClient;
  whatsNew: WhatsNewClient;
  projectWindows: ProjectWindows;
  agentScreenshots: AgentScreenshotsClient;
  previewServing: PreviewServingSettingsClient;
  agentGithubAccess: AgentGithubAccessClient;
  agentImport: AgentImportClient;
  skills: import("@blame/app").SkillsClient;
  previewEnvironment: PreviewEnvironmentClient;
  previewBrowser: {
    capture(input: {
      id: string;
      size?: "full" | "thumbnail";
    }): Promise<string | null>;
    create(input: {
      storageKey: string;
      device?: "phone" | "tablet";
      previewSessionId?: string;
      previewWorktree?: string;
    }): Promise<{ id: string }>;
    destroy(input: { id: string }): Promise<boolean>;
    load(input: { id: string; url: string }): Promise<boolean>;
    onState(
      input: { id: string },
      callback: (state: PreviewBrowserState) => void,
    ): () => void;
    reload(input: { id: string }): Promise<boolean>;
    setDevtoolsScope(input: {
      id: string;
      scope?: string | null;
    }): Promise<boolean>;
    setBounds(input: {
      bounds: PreviewBrowserBounds;
      id: string;
      reveal?: { color: string };
      visible: boolean;
    }): Promise<boolean>;
  };
  previewRuntime: {
    configure(connection: ApiConnection): Promise<boolean>;
    disconnect(): Promise<boolean>;
    create(input: {
      userStoryId: string;
      profile: "vercel-compose";
      previewManifest: PreviewManifest;
      cloudUploadConsentAt: string;
      operationId: string;
      localPath: string;
      sourceRevision?: string;
      resourceSize?: { vcpus: number; memoryGb: number };
    }): Promise<PreviewSessionView>;
    get(input: { sessionId: string }): Promise<PreviewSessionView>;
    findForUserStory(input: {
      userStoryId: string;
      profile: "vercel-compose";
    }): Promise<{ session: PreviewSessionView | null }>;
    openExternal(input: {
      sessionId: string;
      routeId?: string;
    }): Promise<boolean>;
    command(input: {
      sessionId: string;
      command: PreviewSessionCommand;
      operationId: string;
    }): Promise<PreviewSessionView>;
    syncIn(input: { sessionId: string; localPath: string }): Promise<{
      session: PreviewSessionView;
      sourceRevision: string;
      workspaceHash: string;
    }>;
    syncOut(input: { sessionId: string; localPath?: string }): Promise<{
      session: PreviewSessionView;
      revision: string;
      finalHash: string;
    }>;
    syncStatus(input: { sessionId: string }): Promise<LiveSyncStatus | null>;
    onEvent(
      input: { sessionId: string; cursor?: string },
      callback: (event: PreviewSessionEvent) => void,
      onError?: (message: string) => void,
    ): () => void;
    onLog(
      input: { sessionId: string; cursor?: string },
      callback: (event: PreviewLogEvent) => void,
      onError?: (message: string) => void,
    ): () => void;
  };
  securityAudits: SecurityAuditClient;
  workspace: {
    pathExists(input: { path: string }): Promise<boolean>;
    listDirectory(input: {
      root: string;
      path?: string;
    }): Promise<WorkspaceEntry[]>;
    // `background`, here and below: a read nobody asked for, which leaves the
    // cloud sandbox of a story asleep (it is refused then).
    readFile(input: {
      background?: boolean;
      root: string;
      path: string;
    }): Promise<string>;
    searchFiles(input: {
      root: string;
      query: string;
      limit?: number;
    }): Promise<WorkspaceEntry[]>;
    // `background`: a poll that neither starts the runtime nor counts as its use.
    gitDiff(input: { background?: boolean; root: string }): Promise<string>;
    gitDiffStats(input: {
      from?: string;
      root: string;
      to?: string;
    }): Promise<{ additions: number; deletions: number; files: number }>;
    gitDiffBetween(input: {
      from: string;
      root: string;
      to: string;
    }): Promise<string>;
    gitDiffFrom(input: {
      background?: boolean;
      from: string;
      root: string;
    }): Promise<string>;
    gitSnapshot(input: { id: string; root: string }): Promise<string>;
    gitStatus(input: { root: string }): Promise<GitStatusResult>;
    gitCommitCount(input: { root: string }): Promise<number>;
    gitLog(input: {
      background?: boolean;
      currentBranchOnly?: boolean;
      root: string;
      limit?: number;
      skip?: number;
    }): Promise<GitLogCommit[]>;
    gitFileDiff(input: {
      root: string;
      path: string;
      staged?: boolean;
    }): Promise<string>;
    gitCommitDiff(input: { root: string; hash: string }): Promise<string>;
    gitConflictFile(input: {
      root: string;
      path: string;
    }): Promise<GitConflictFile>;
    gitAcceptConflictFile(input: {
      root: string;
      path: string;
      side: "current" | "incoming";
    }): Promise<boolean>;
    gitResolveConflictFile(input: {
      root: string;
      path: string;
      content?: string;
    }): Promise<boolean>;
    gitAbortConflict(input: { root: string }): Promise<GitCommandResult>;
    gitContinueConflict(input: { root: string }): Promise<GitCommandResult>;
    gitStageFiles(input: { root: string; paths: string[] }): Promise<boolean>;
    gitUnstageFiles(input: { root: string; paths: string[] }): Promise<boolean>;
    gitRollbackFiles(input: {
      root: string;
      paths: string[];
    }): Promise<boolean>;
    gitDeleteFiles(input: { root: string; paths: string[] }): Promise<boolean>;
    gitCommit(input: {
      root: string;
      message: string;
      // Commits only these files and leaves the rest of the index alone.
      paths?: string[];
    }): Promise<GitCommandResult>;
    gitPush(input: { root: string }): Promise<GitCommandResult>;
    gitBranches(input: { root: string }): Promise<GitBranchList>;
    // Creates the local branch following a remote-only one.
    gitTrackBranch(input: {
      remoteBranch: string;
      root: string;
    }): Promise<{ branch: string }>;
    gitPublishBranch(input: {
      branch: string;
      remote: string;
      root: string;
    }): Promise<GitCommandResult>;
    listGitDirectory(input: {
      path?: string;
      refs: string[];
      root: string;
    }): Promise<WorkspaceEntry[]>;
    readGitFile(input: {
      path: string;
      refs: string[];
      root: string;
    }): Promise<string>;
    gitRepositoryFingerprint(input: { root: string }): Promise<string | null>;
    gitRepositoryIdentity(input: { root: string }): Promise<{
      fingerprint: string | null;
      keys: string[];
      github: { owner: string; name: string }[];
    }>;
    ensureGitRepository(input: { root: string }): Promise<boolean>;
    cloneRepository(input: CloneRepositoryInput): Promise<{ path: string }>;
    cancelRepositoryClone(input: { runId: string }): Promise<boolean>;
    prepareNewProject(
      input: PrepareNewProjectInput,
    ): Promise<{ path: string; projectName: string }>;
    finishNewProject(input: FinishNewProjectInput): Promise<{ path: string }>;
    createWorktree(input: {
      // The branch the story recorded on an earlier run, if any.
      branch?: string | null;
      // Run in the project folder instead of a new worktree.
      direct?: boolean;
      repositoryRoot: string;
      runtimeProfile: RuntimeProfileId;
      storyId: string;
      storyReference: string;
      targetBranch?: string | null;
      title: string;
    }): Promise<WorktreeResult>;
    checkHostDependencies(input: {
      includeRuntime?: boolean;
      runtimeProfile?: RuntimeProfileId;
      workspaceMode?: "local-container" | "cloud-mirror" | "direct" | "host";
      setupScript?: string;
      worktree?: string;
    }): Promise<HostDependencyReport>;
    databaseEvidence(input: { root: string }): Promise<{ evidence: string[] }>;
    prepareProjectPreview(input: {
      background?: boolean;
      worktree: string;
      previewManifest: PreviewManifest;
      runConfigurations: ProjectRunConfiguration[];
      runConfigurationId?: string | null;
      hostDependenciesChecked?: boolean;
      runtimeProfile: RuntimeProfileId;
      databaseMode?: "compose" | "existing" | null;
      startsNext?: boolean;
    }): Promise<{ prepared: true }>;
    runProjectSetup(input: {
      worktree: string;
      previewManifest: PreviewManifest;
      runConfigurations: ProjectRunConfiguration[];
      runConfigurationId?: string | null;
      hostDependenciesChecked?: boolean;
      runtimeProfile: RuntimeProfileId;
    }): Promise<{ runId: string }>;
    collectProjectInitializationDiagnostics(input: {
      worktree: string;
      launchError: string;
    }): Promise<ProjectInitializationDiagnostics>;
    stopProjectSetup(input: {
      workspaceMode?: "local-container" | "cloud-mirror" | "direct" | "host";
      worktree: string;
    }): Promise<boolean>;
    removeWorktree(input: {
      projectSetupStopped?: boolean;
      repositoryRoot: string;
      workspaceMode?: "local-container" | "cloud-mirror" | "direct" | "host";
      worktree: string;
    }): Promise<boolean>;
    resolveProjectPreviewUrl(input: {
      worktree: string;
    }): Promise<string | null>;
    ensureProjectPreviewUrl(input: {
      worktree: string;
    }): Promise<string | null>;
    runtimeStatus(): Promise<RuntimeStatusReport>;
    ensureRuntimeReady(
      onProgress?: (progress: RuntimeProgress) => void,
      kind?: RuntimeOperationKind,
    ): Promise<HostDependencyReport>;
    onRuntimePowerChange(
      callback: (event: RuntimePowerEvent) => void,
    ): () => void;
    runtimeOperationState(): Promise<RuntimeOperationState>;
    onRuntimeOperation(
      callback: (event: RuntimeOperationEvent) => void,
    ): () => void;
    cancelRuntimeInstall(): Promise<boolean>;
    repairRuntime(
      onProgress?: (progress: RuntimeProgress) => void,
    ): Promise<HostDependencyReport>;
    resetRuntime(
      onProgress?: (progress: RuntimeProgress) => void,
    ): Promise<HostDependencyReport>;
    projectRuntimeHealthy(input: { worktree: string }): Promise<boolean>;
    projectPreviewRuntimeState(input: {
      background?: boolean;
      workspaceMode?: "local-container" | "cloud-mirror" | "direct" | "host";
      worktree: string;
    }): Promise<ProjectPreviewRuntimeState>;
    /** The desktop changed a local preview's state: read it again. */
    onProjectPreviewRuntimeChanged(
      callback: (change: { worktree: string }) => void,
    ): () => void;
    controlProjectPreview(input: {
      action: "start" | "stop" | "restart";
      configurationId?: string;
      worktree: string;
    }): Promise<ProjectPreviewRuntimeState>;
    applyProjectPreviewInitialization(
      input: ApplyPreviewInitializationInput,
    ): Promise<void>;
    listProjectServices(input: { worktree: string }): Promise<string[]>;
    startProjectServiceLogs(input: {
      service: string;
      worktree: string;
    }): Promise<{ streamId: string }>;
    stopProjectServiceLogs(input: { streamId: string }): Promise<boolean>;
    onProjectServiceLog(
      streamId: string,
      callback: (event: ProjectServiceLogEvent) => void,
    ): () => void;
    onSetupEvent(
      runId: string,
      callback: (event: ProjectSetupEvent) => void,
    ): () => void;
    onCloneEvent(
      runId: string,
      callback: (event: CloneProgressEvent) => void,
    ): () => void;
    onProjectCreationEvent(
      runId: string,
      callback: (event: ProjectCreationEvent) => void,
    ): () => void;
  };
  terminal: {
    start(input: { cwd: string }): Promise<{ id: string; cwd: string }>;
    write(input: { id: string; data: string }): Promise<boolean>;
    resize(input: { cols: number; id: string; rows: number }): Promise<boolean>;
    stop(id: string): Promise<boolean>;
    onEvent(id: string, callback: (event: TerminalEvent) => void): () => void;
  };
  engine: EnginePlatformClient;
  // What the app asks besides agents (they are all on `engine`).
  agent: {
    pullRequestAvailability(
      input: PullRequestAvailabilityInput,
    ): Promise<PullRequestAvailability>;
    pullRequestState(input: PullRequestStateInput): Promise<PullRequestState>;
    directStoryFiles(
      input: DirectStoryFilesInput,
    ): Promise<DirectStoryFilesResult>;
  };
};
