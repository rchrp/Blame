import type { CloudAuthRequestClient } from "./platform-cloud-auth"
import type {
  RuntimeOperationEvent,
  RuntimeOperationKind,
  RuntimeOperationState,
  RuntimePowerEvent,
  RuntimeProgress,
} from "./platform-runtime-power"
import * as React from "react"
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
  SecurityAudit,
  SecurityAuditWorkspaceMap,
} from "@blame/agent-runtime"
import type { NewProjectConfiguration } from "../components/new-project/new-project-options"
import type { UserStory } from "../components/backlog/data/backlog-data"
import type {
  LiveSyncStatus,
  PreviewLogEvent,
  PreviewSessionCommand,
  PreviewSessionEvent,
  PreviewSessionView,
  RuntimeProfileId,
} from "@blame/preview-runtime"
import type {
  DeploymentManifest,
  DeploymentSnapshot,
  ProjectDeployment,
} from "@blame/deploy-contract"

export type {
  CloudAuthRequestInput,
  CloudAuthRequestResponse,
  CloudAuthRequestClient,
} from "./platform-cloud-auth"
import type {
  GitBranchList,
  GitCommandResult,
  GitConflictFile,
  GitLogCommit,
  GitStatusResult,
} from "./platform-git"
export type {
  GitBranchList,
  GitBranchStatus,
  GitCommandResult,
  GitConflictFile,
  GitLogCommit,
  GitLogCommitRef,
  GitStatusFile,
  GitStatusResult,
} from "./platform-git"

type PickerPaths = string | string[] | null

export type OpenDirectoryPickerOptions = {
  title?: string
  multiple?: boolean
}

export type Platform = {
  billing?: {
    onRefreshLicense(callback: () => void): () => void
    ready(): void
  }
  auth?: {
    onCallback(
      callback: (result: { code?: string; error?: string }) => void
    ): () => void
    request: CloudAuthRequestClient["request"]
    ready(): void
  }
  agent?: AgentClient
  // The agent engine (docs/engine-in-the-app.md): quick chats run on it.
  engine?: import("@blame/agent-runtime/engine-protocol").EnginePlatformClient
  agentScreenshots?: AgentScreenshotsClient
  api?: ApiConnection
  localApi?: import("./platform-local-api").LocalApiClient
  previewServing?: import("./platform-preview-serving").PreviewServingSettingsClient
  agentGithubAccess?: import("./platform-agent-github-access").AgentGithubAccessClient
  // Desktop: bring the MCP servers and skills of other agent tools.
  agentImport?: import("./platform-agent-import").AgentImportClient
  // Desktop: Settings → Skills.
  skills?: import("./platform-skills").SkillsClient
  previewEnvironment?: import("./platform-preview-environment").PreviewEnvironmentClient
  appStatus?: AppStatusClient
  appearance?: AppearanceClient
  backlogStatusPip?: BacklogStatusPipClient
  deploy?: DeployClient
  platform?: string
  previewBrowser?: PreviewBrowserClient
  previewRuntime?: PreviewRuntimeClient
  securityAudits?: SecurityAuditClient
  systemNotifications?: SystemNotificationsClient
  terminal?: TerminalClient
  runLogs?: import("./platform-run-logs").RunLogsClient
  storyServers?: import("./platform-story-servers").StoryServersClient
  previewDevices?: import("./platform-preview-devices").PreviewDevicesClient
  previewTerminal?: import("./platform-preview-surfaces").PreviewTerminalClient
  previewSurfaces?: import("./platform-preview-surfaces").PreviewSurfacesClient
  privacy?: import("./platform-privacy").PrivacyClient
  whatsNew?: import("./platform-whats-new").WhatsNewClient
  updates?: DesktopUpdatesClient
  mcp?: McpServersClient
  workspace?: WorkspaceClient
  windowControls?: WindowControlsClient
  // Desktop: one window per open project.
  projectWindows?: ProjectWindowsClient
  // Desktop: the open project's app beyond Blame's own runner.
  projectApp?: ProjectAppClient
  gitIdentity?: import("./platform-git-identity").GitIdentityClient
  // Desktop: voice input with the person's own OpenRouter key.
  speechKey?: import("./platform-speech-key").SpeechOwnKeyClient
  openDirectoryPickerDialog?(
    options?: OpenDirectoryPickerOptions
  ): Promise<PickerPaths>
  requestMicrophoneAccess?(): Promise<boolean>
  // Opens the system's microphone privacy settings (desktop only).
  openMicrophoneSettings?(): Promise<void>
  openExternalLink?(url: string): void
  // Opens a pre-filled GitHub issue in the browser for the user to submit.
  reportIssue?(report: IssueReport): Promise<void>
  openPath?(path: string): Promise<string>
  openAttachment?(input: { name: string; content: Uint8Array }): Promise<void>
}

export type DeployProgress = {
  phase: "preparing" | "uploading" | "submitting"
  percent: number
}

export type DeploySourceInput = {
  root: string
  previewManifest: PreviewManifest
  runConfigurations: ProjectRunConfiguration[]
}

export type DeployClient = {
  configure(connection: ApiConnection): Promise<boolean>
  disconnect(): Promise<boolean>
  preflight(input: DeploySourceInput): Promise<{
    manifest: DeploymentManifest
    snapshot: DeploymentSnapshot
    excludedFileCount: number
  }>
  start(
    input: DeploySourceInput & {
      projectId: string
      targetId: string
      operationId: string
      expectedWorkspaceHash: string
    },
    onProgress?: (progress: DeployProgress) => void
  ): Promise<ProjectDeployment>
}

export type IssueReport = {
  error: string
  title: string
}

export type {
  RuntimeOperationEvent,
  RuntimeOperationKind,
  RuntimeOperationState,
  RuntimePowerEvent,
  RuntimeProgress,
}

// The Blame Runtime (Lima on macOS, WSL on Windows, containerd on Linux)
// that runs local container previews.
export type RuntimeStatusReport = {
  // `check` names the runtime's own check that failed (`wsl`, `vm`...).
  issues: { action?: string; check?: string; name: string; status: string }[]
  platform: string
  runtime: string
  status: "ready" | "missing" | "repairable" | "unsupported" | "broken"
  // Installed, only out of date: a routine update.
  updateRequired?: boolean
  // Installed VM is stopped and only needs to be started.
  startRequired?: boolean
  // What installing downloads, in bytes, when the release says so.
  downloadBytes?: number
}

export type {
  AgentImportCategory,
  AgentImportChoice,
  AgentImportClient,
  AgentImportItem,
  AgentImportItemState,
  AgentImportOutcome,
  AgentImportResult,
  AgentImportScan,
  AgentImportSource,
  AgentImportSourceId,
  AgentImportUnsupported,
} from "./platform-agent-import"

export type McpTransport = "stdio" | "streamableHttp" | "sse"

/** Which of the person's MCP servers go to their account. */
export type McpSyncMode = "account" | "device"

/** What a synced server still needs on a device, by name, never by value. */
export type McpLocalParts = {
  args?: boolean
  cwd?: boolean
  env?: string[]
  headers?: string[]
}

/** What the person chose to keep with a synced server (encrypted there). */
export type McpSecretValues = {
  args?: string[]
  cwd?: string
  env?: Record<string, string>
  headers?: Record<string, string>
}

export type McpServerConfig = {
  args?: string[]
  command?: string
  cwd?: string
  disabled: boolean
  env?: Record<string, string>
  headers?: Record<string, string>
  name: string
  oauth: {
    configured: boolean
    lastAuthenticatedAt?: number
    lastError?: string
    supported: boolean
  }
  /** From the account and not completed on this device yet. */
  requiresLocalSetup: boolean
  /** What it still needs here, when the account said so. */
  missingLocal?: McpLocalParts
  /** "account" (default) syncs its shape; "device" never leaves this computer. */
  sync?: McpSyncMode
  /** The person also keeps its arguments and secrets in their account. */
  syncSecrets?: boolean
  timeout?: number
  transport: McpTransport
  url?: string
}

export type McpServersClient = {
  authorize(name: string): Promise<McpServerConfig[]>
  disconnectOAuth(name: string): Promise<McpServerConfig[]>
  detachCloud(userId: string): Promise<McpServerConfig[]>
  list(): Promise<McpServerConfig[]>
  mergeCloud(
    userId: string,
    servers: CloudMcpServerConfig[]
  ): Promise<McpServerConfig[]>
  /** Set when the saved servers file could not be read and was set aside. */
  recovery(): Promise<McpSettingsRecovery | null | undefined>
  dismissRecovery(): Promise<void>
  save(
    server: McpServerConfig,
    previousName?: string
  ): Promise<McpServerConfig[]>
  remove(name: string): Promise<McpServerConfig[]>
  setEnabled(name: string, enabled: boolean): Promise<McpServerConfig[]>
}

export type McpSettingsRecovery = {
  at: string
  movedTo: string
  restoredFrom?: string
}

export type CloudMcpServerConfig = Pick<
  McpServerConfig,
  "command" | "disabled" | "name" | "timeout" | "transport" | "url"
> & {
  localParts?: McpLocalParts
  /** Sent only for a server the person chose to sync with its secrets. */
  secrets?: McpSecretValues
  /** false asks the account to forget the secrets it holds; absent keeps them. */
  secretsSynced?: boolean
}

export type BacklogStatusPipClient = {
  open(): Promise<boolean>
  onRequest(callback: (request: BacklogStatusPipRequest) => void): () => void
  onSnapshot(callback: (snapshot: BacklogStatusPipSnapshot) => void): () => void
  publish(snapshot: BacklogStatusPipSnapshot): void
  request(input: BacklogStatusPipRequest): Promise<boolean>
  // The window has no system title bar: the page closes and resizes it.
  close?(): void
  setMode?(input: {
    compact: boolean
    contentHeight?: number
  }): Promise<boolean>
}

export type BacklogStatusPipSnapshot = {
  authStatus: "loading" | "authenticated" | "unauthenticated"
  hasActiveProject: boolean
  loading: boolean
  // Where the status window checks that Open PR can run.
  projectPath?: string
  stories: UserStory[]
}

// Where a click on a notification takes the user.
export type NotificationTarget = {
  pathname: string
  storyId?: string
  chatId?: string
  tab?: string
}

export type SystemNotificationInput = {
  body?: string
  title: string
  target?: NotificationTarget
}

export type SystemNotificationsClient = {
  show(input: SystemNotificationInput): Promise<boolean>
  onClick?(callback: (target: NotificationTarget) => void): () => void
}

// The app's presence outside its window: title, dock/taskbar badge and
// attention requests.
export type AppStatusClient = {
  setActivity(input: { running: number; keepAwake?: boolean }): Promise<void>
  requestAttention(): Promise<void>
}

export type AppTheme = "light" | "dark" | "system"

export type AppearanceClient = {
  setTheme(theme: AppTheme): Promise<void>
}

export type BacklogStatusPipAction =
  | "Send to Dev Agent"
  | "Discard"
  | "Dequeue"
  | "Open Worktree"
  | "Open Preview"
  | "Stop Agent"
  | "Unpause Agent"
  | "View Diff"
  | "View Files"
  | "View Terminal"
  | "Request Changes"
  | "Reject"
  | "Approve & Merge"
  | "Approve, Merge & Push"
  | "Open PR"
  | "Use Context"
  | "Rework"
  | "Delete Permanently"

export type BacklogStatusPipRequest = {
  action?: BacklogStatusPipAction
  drawer?: {
    focusComment?: boolean
    initialDevelopmentTab?: "diff" | "files" | "terminal"
    initialTab?: "user-story" | "development" | "preview"
  }
  rejectChoice?: "request-changes" | "discard"
  stopChoice?: "pause" | "pause-feedback" | "backlog" | "discard-worktree"
  storyId: string
}

// Who listens on a local port: the project's app already running outside
// Blame, another app, or one Blame cannot place.
export type LocalPortOwner =
  | { status: "free" }
  | {
      status: "busy"
      owner: "project" | "other" | "unknown"
      cwd?: string
      pid?: number
      processName?: string
    }

export type ProjectAppRequest = { action: "start" | "status"; id: string }

export type ProjectAppResult = {
  status:
    | "conflict"
    | "failed"
    | "running"
    | "starting"
    | "stopped"
    | "unavailable"
  message: string
  configuration?: string
  logs?: string
  owner?: { kind: "other" | "unknown"; folder?: string; process?: string }
  previewUrl?: string
  runningOutsideBlame?: boolean
}

export type ProjectAppClient = {
  inspectPort(input: {
    port: number
    projectPath: string
  }): Promise<LocalPortOwner>
  // An agent working in the project folder asks about its app.
  onRequest(callback: (request: ProjectAppRequest) => void): () => void
  respond(id: string, result: ProjectAppResult): Promise<boolean>
}

export type ProjectWindowsClient = {
  onMenuAction?(callback: (action: "new" | "open") => void): () => void
  // Brings forward another window that has this project open.
  focusProject(path: string): Promise<boolean>
  openProject(path: string): Promise<"focused" | "opened" | undefined>
  reportProject(path: string | null): void
}

export type WindowControlsClient = {
  close(): void
  isFocused?(): Promise<boolean>
  isMaximized(): Promise<boolean>
  minimize(): Promise<void>
  // The window's own focus, which a click into a native preview keeps.
  onFocused?(callback: (focused: boolean) => void): () => void
  onMaximized(callback: (maximized: boolean) => void): () => void
  // macOS: shows or hides the window's own buttons.
  setButtonsVisible?(visible: boolean): void
  // macOS: moves the window's buttons from where they sit by default.
  setButtonsOffset?(x: number, y: number): void
  setPresentation(input: WindowPresentationInput): Promise<boolean>
  toggleMaximize(): Promise<void>
}

export type WindowPresentationInput = {
  pathname: string
  role: "compact" | "workspace"
}

export type DesktopUpdatePhase =
  | "idle"
  | "checking"
  | "available"
  | "not-available"
  | "downloading"
  | "downloaded"
  | "error"
  | "unsupported"

export type DesktopUpdateChannel = "stable" | "beta"

export type DesktopUpdateStatus = {
  channel: DesktopUpdateChannel
  currentVersion: string
  error?: string
  latestVersion?: string
  phase: DesktopUpdatePhase
  progress?: number
  reason?: string
  releaseDate?: string
  releaseNotes?: string
}

export type DesktopUpdatesClient = {
  check(): Promise<DesktopUpdateStatus>
  download(): Promise<DesktopUpdateStatus>
  getStatus(): Promise<DesktopUpdateStatus>
  install(): Promise<DesktopUpdateStatus>
  onStatus(callback: (status: DesktopUpdateStatus) => void): () => void
  setChannel(channel: DesktopUpdateChannel): Promise<DesktopUpdateStatus>
}

// What the app asks besides agents (they are all on `engine`).
export type AgentClient = {
  pullRequestAvailability(
    input: PullRequestAvailabilityInput
  ): Promise<PullRequestAvailability>
  // What GitHub says about the story's pull request: gh pr view on the host.
  pullRequestState(input: PullRequestStateInput): Promise<PullRequestState>
  // The files a Direct story wrote in the project folder that can be committed.
  directStoryFiles(
    input: DirectStoryFilesInput
  ): Promise<DirectStoryFilesResult>
}

// What the desktop does for an audit besides its agents (engine tasks, through
// `engine`): the repository map, and the folder the agents work in.
export type SecurityAuditClient = {
  map(input: {
    root: string
    scope?: SecurityAudit["scope"]
  }): Promise<SecurityAuditWorkspaceMap>
}

export type WorkspaceEntry = {
  name: string
  path: string
  type: "directory" | "file"
}

export type WorktreeResult = {
  worktree: string
  branch: string
  // The branch the story started from and merges into.
  targetBranch: string | null
  workspaceMode: "local-container" | "cloud-mirror" | "direct" | "host"
}

export type ProjectSetupEvent = {
  runId: string
  type: "stdout" | "stderr" | "exit"
  data: string
}

export type CloneRepositoryInput = {
  runId: string
  url: string
  parentPath: string
  folderName: string
  // A short GitHub installation token, for a private repository.
  token?: string
}

export type CloneProgressEvent = {
  // What Git is doing: Preparing, Downloading, Unpacking, Setting up files.
  label: string
  // Overall progress, 0 to 100.
  percent: number
}

export type ProjectCreationEvent = {
  type: "stdout" | "stderr" | "exit"
  data: string
}

export type ProjectServiceLogEvent = {
  streamId: string
  type: "stdout" | "stderr" | "exit"
  data: string
}

export type HostDependencyIssue = {
  action: string
  message: string
  name:
    | "git"
    | "blame-runtime"
    | "docker"
    | "docker-compose"
    | "node"
    | "corepack"
    | "npm"
    | "pnpm"
    | "yarn"
    | "bun"
    | "pip"
  status: "missing" | "unavailable" | "unsupported"
}

export type HostDependencyReport = {
  issues: HostDependencyIssue[]
  ok: boolean
}

export type PreviewBrowserBounds = {
  height: number
  width: number
  x: number
  y: number
}

export type PreviewBrowserState = {
  error?: string
  id: string
  loading: boolean
  url?: string
}

export type AgentScreenshotMetadata = {
  byteLength: number
  colorScheme: "dark" | "light"
  createdAt: string
  height: number
  id: string
  mimeType: string
  pageUrl: string
  runId?: string
  scope: string
  sessionId?: string
  toolCallId?: string
  viewport: { height: number; width: number }
  width: number
}

export type AgentScreenshotData = {
  dataUrl: string
  metadata: AgentScreenshotMetadata
}

// Screenshots the agent took, stored by the desktop app outside the
// worktree. Copies fetched from the account are cached with `cache`.
export type AgentScreenshotsClient = {
  read(input: {
    id: string
    scopes?: string[]
  }): Promise<AgentScreenshotData | null>
  list(input: {
    runId?: string
    scope?: string
    sessionId?: string
  }): Promise<AgentScreenshotMetadata[]>
  cache(input: {
    dataUrl: string
    id: string
    metadata: Partial<AgentScreenshotMetadata> & { scope: string }
  }): Promise<AgentScreenshotMetadata>
  delete(input: { scope?: string; sessionIds?: string[] }): Promise<boolean>
  // Copies the image to the clipboard, or saves it where the user picks.
  copy(input: { id: string }): Promise<boolean>
  saveAs(input: { id: string }): Promise<boolean>
}

export type PreviewBrowserClient = {
  capture(input: {
    id: string
    size?: "full" | "thumbnail"
  }): Promise<string | null>
  create(input: {
    storageKey: string
    device?: "phone" | "tablet"
    previewSessionId?: string
    previewWorktree?: string
  }): Promise<{ id: string }>
  destroy(input: { id: string }): Promise<boolean>
  load(input: { id: string; url: string }): Promise<boolean>
  onState(
    input: { id: string },
    callback: (state: PreviewBrowserState) => void
  ): () => void
  reload(input: { id: string }): Promise<boolean>
  setDevtoolsScope(input: {
    id: string
    scope?: string | null
  }): Promise<boolean>
  setBounds(input: {
    bounds: PreviewBrowserBounds
    id: string
    // Appearing out of a loading screen that ends on this color.
    reveal?: { color: string }
    visible: boolean
  }): Promise<boolean>
}

export type PreviewRuntimeClient = {
  configure(connection: ApiConnection): Promise<boolean>
  disconnect(): Promise<boolean>
  create(input: {
    userStoryId: string
    profile: "vercel-compose"
    previewManifest: PreviewManifest
    cloudUploadConsentAt: string
    operationId: string
    localPath: string
    sourceRevision?: string
    resourceSize?: { vcpus: number; memoryGb: number }
  }): Promise<PreviewSessionView>
  get(input: { sessionId: string }): Promise<PreviewSessionView>
  findForUserStory(input: {
    userStoryId: string
    profile: "vercel-compose"
  }): Promise<{ session: PreviewSessionView | null }>
  openExternal(input: { sessionId: string; routeId?: string }): Promise<boolean>
  command(input: {
    sessionId: string
    command: PreviewSessionCommand
    operationId: string
  }): Promise<PreviewSessionView>
  syncIn(input: { sessionId: string; localPath: string }): Promise<{
    session: PreviewSessionView
    sourceRevision: string
    workspaceHash: string
  }>
  syncOut(input: { sessionId: string; localPath?: string }): Promise<{
    session: PreviewSessionView
    revision: string
    finalHash: string
  }>
  syncStatus?(input: { sessionId: string }): Promise<LiveSyncStatus | null>
  onEvent(
    input: { sessionId: string; cursor?: string },
    callback: (event: PreviewSessionEvent) => void,
    onError?: (message: string) => void
  ): () => void
  onLog(
    input: { sessionId: string; cursor?: string },
    callback: (event: PreviewLogEvent) => void,
    onError?: (message: string) => void
  ): () => void
}

export type WorkspaceClient = {
  pathExists(input: { path: string }): Promise<boolean>
  listDirectory(input: {
    root: string
    path?: string
  }): Promise<WorkspaceEntry[]>
  // `background`, here and below: a read nobody asked for, which leaves the
  // cloud sandbox of a story asleep (it is refused then).
  readFile(input: {
    background?: boolean
    root: string
    path: string
  }): Promise<string>
  searchFiles(input: {
    root: string
    query: string
    limit?: number
  }): Promise<WorkspaceEntry[]>
  // `background`: a poll that neither starts the Blame Runtime nor counts as
  // its use; it fails while the runtime is stopped.
  gitDiff(input: { background?: boolean; root: string }): Promise<string>
  gitDiffStats?(input: {
    from?: string
    root: string
    to?: string
  }): Promise<{ additions: number; deletions: number; files: number }>
  gitDiffBetween(input: {
    from: string
    root: string
    to: string
  }): Promise<string>
  gitDiffFrom(input: {
    background?: boolean
    from: string
    root: string
  }): Promise<string>
  gitSnapshot(input: { id: string; root: string }): Promise<string>
  gitStatus(input: { root: string }): Promise<GitStatusResult>
  gitCommitCount?(input: { root: string }): Promise<number>
  gitLog(input: {
    background?: boolean
    currentBranchOnly?: boolean
    root: string
    limit?: number
    skip?: number
  }): Promise<GitLogCommit[]>
  gitFileDiff(input: {
    root: string
    path: string
    staged?: boolean
  }): Promise<string>
  gitCommitDiff(input: { root: string; hash: string }): Promise<string>
  gitConflictFile(input: {
    root: string
    path: string
  }): Promise<GitConflictFile>
  gitAcceptConflictFile(input: {
    root: string
    path: string
    side: "current" | "incoming"
  }): Promise<boolean>
  gitResolveConflictFile(input: {
    root: string
    path: string
    content?: string
  }): Promise<boolean>
  gitAbortConflict(input: { root: string }): Promise<GitCommandResult>
  gitContinueConflict(input: { root: string }): Promise<GitCommandResult>
  gitStageFiles(input: { root: string; paths: string[] }): Promise<boolean>
  gitUnstageFiles(input: { root: string; paths: string[] }): Promise<boolean>
  gitRollbackFiles(input: { root: string; paths: string[] }): Promise<boolean>
  gitDeleteFiles(input: { root: string; paths: string[] }): Promise<boolean>
  // With `paths`, commits only those files and leaves the rest of the index alone.
  gitCommit(input: {
    root: string
    message: string
    paths?: string[]
  }): Promise<GitCommandResult>
  gitPush(input: { root: string }): Promise<GitCommandResult>
  gitBranches?(input: { root: string }): Promise<GitBranchList>
  // Creates the local branch following a remote-only one.
  gitTrackBranch?(input: {
    remoteBranch: string
    root: string
  }): Promise<{ branch: string }>
  gitPublishBranch?(input: {
    branch: string
    remote: string
    root: string
  }): Promise<GitCommandResult>
  listGitDirectory(input: {
    path?: string
    refs: string[]
    root: string
  }): Promise<WorkspaceEntry[]>
  readGitFile(input: {
    path: string
    refs: string[]
    root: string
  }): Promise<string>
  gitRepositoryFingerprint(input: { root: string }): Promise<string | null>
  /** Absent from workspaces older than 2026-12, which give the fingerprint only. */
  gitRepositoryIdentity?(input: {
    root: string
  }): Promise<{
    fingerprint: string | null
    keys: string[]
    /** The remotes' GitHub repositories, `origin` first; missing before 2026-12. */
    github?: { owner: string; name: string }[]
  }>
  ensureGitRepository(input: { root: string }): Promise<boolean>
  /** Clones a repository into a new folder; progress arrives on onCloneEvent. */
  cloneRepository(input: CloneRepositoryInput): Promise<{ path: string }>
  /** Stops a running clone and removes what it downloaded. */
  cancelRepositoryClone(input: { runId: string }): Promise<boolean>
  /** The new project's empty folder, before the agent generates it. */
  prepareNewProject(input: {
    parentPath: string
    projectName: string
    runId: string
  }): Promise<{ path: string; projectName: string }>
  /** Installs the generated project and makes it a Git repository. */
  finishNewProject(input: {
    path: string
    configuration: NewProjectConfiguration
    runId: string
  }): Promise<{ path: string }>
  createWorktree(input: {
    branch?: string | null // recorded by the story on an earlier run
    // Run in the project folder instead of a new worktree.
    direct?: boolean
    repositoryRoot: string
    runtimeProfile: RuntimeProfileId
    storyId: string
    storyReference: string
    // The branch to start from; without it, the project folder's branch.
    targetBranch?: string | null
    title: string
  }): Promise<WorktreeResult>
  checkHostDependencies(input: {
    // Skip runtime checks when already handled by the runtime gate.
    includeRuntime?: boolean
    runtimeProfile?: RuntimeProfileId
    workspaceMode?: "local-container" | "cloud-mirror" | "direct" | "host"
    setupScript?: string
    worktree?: string
  }): Promise<HostDependencyReport>
  /** What in a project shows it uses a database, for the database choice. */
  databaseEvidence?(input: { root: string }): Promise<{ evidence: string[] }>
  prepareProjectPreview(input: {
    background?: boolean
    worktree: string
    previewManifest: PreviewManifest
    runConfigurations: ProjectRunConfiguration[]
    runConfigurationId?: string | null
    hostDependenciesChecked?: boolean
    runtimeProfile: RuntimeProfileId
    databaseMode?: "compose" | "existing" | null
    /** A start follows at once: it prepares images and dependencies itself. */
    startsNext?: boolean
  }): Promise<{ prepared: true }>
  runProjectSetup(input: {
    worktree: string
    previewManifest: PreviewManifest
    runConfigurations: ProjectRunConfiguration[]
    runConfigurationId?: string | null
    hostDependenciesChecked?: boolean
    runtimeProfile: RuntimeProfileId
  }): Promise<{ runId: string }>
  collectProjectInitializationDiagnostics(input: {
    worktree: string
    launchError: string
  }): Promise<ProjectInitializationDiagnostics>
  stopProjectSetup(input: {
    workspaceMode?: "local-container" | "cloud-mirror" | "direct" | "host"
    worktree: string
  }): Promise<boolean>
  removeWorktree(input: {
    projectSetupStopped?: boolean
    repositoryRoot: string
    workspaceMode?: "local-container" | "cloud-mirror" | "direct" | "host"
    worktree: string
  }): Promise<boolean>
  resolveProjectPreviewUrl(input: { worktree: string }): Promise<string | null>
  ensureProjectPreviewUrl(input: {
    workspaceMode?: "local-container" | "cloud-mirror" | "direct" | "host"
    worktree: string
  }): Promise<string | null>
  projectRuntimeHealthy?(input: { worktree: string }): Promise<boolean>
  projectPreviewRuntimeState?(input: {
    background?: boolean
    workspaceMode?: "local-container" | "cloud-mirror" | "direct" | "host"
    worktree: string
  }): Promise<ProjectPreviewRuntimeState>
  /** The desktop changed a local preview's state: read it again. */
  onProjectPreviewRuntimeChanged?(
    callback: (change: { worktree: string }) => void
  ): () => void
  controlProjectPreview?(input: {
    action: "start" | "stop" | "restart"
    configurationId?: string
    worktree: string
  }): Promise<ProjectPreviewRuntimeState>
  applyProjectPreviewInitialization?(
    input: ApplyPreviewInitializationInput
  ): Promise<void>
  runtimeStatus?(): Promise<RuntimeStatusReport>
  // `kind` names the operation for every window (install, update, start);
  // the work is the same: bring the runtime up, installing what is missing.
  ensureRuntimeReady?(
    onProgress?: (progress: RuntimeProgress) => void,
    kind?: RuntimeOperationKind
  ): Promise<unknown>
  onRuntimePowerChange?(callback: (event: RuntimePowerEvent) => void): () => void
  // The operation the desktop runs now (whichever window asked), and how the
  // last one ended when it did not succeed.
  runtimeOperationState?(): Promise<RuntimeOperationState>
  onRuntimeOperation?(callback: (event: RuntimeOperationEvent) => void): () => void
  // Stops a first install under way; false when nothing could be cancelled.
  cancelRuntimeInstall?(): Promise<boolean>
  repairRuntime?(
    onProgress?: (progress: RuntimeProgress) => void
  ): Promise<unknown>
  resetRuntime?(
    onProgress?: (progress: RuntimeProgress) => void
  ): Promise<unknown>
  listProjectServices?(input: { worktree: string }): Promise<string[]>
  startProjectServiceLogs?(input: {
    service: string
    worktree: string
  }): Promise<{ streamId: string }>
  stopProjectServiceLogs?(input: { streamId: string }): Promise<boolean>
  onProjectServiceLog?(
    streamId: string,
    callback: (event: ProjectServiceLogEvent) => void
  ): () => void
  onSetupEvent(
    runId: string,
    callback: (event: ProjectSetupEvent) => void
  ): () => void
  onCloneEvent?(
    runId: string,
    callback: (event: CloneProgressEvent) => void
  ): () => void
  onProjectCreationEvent?(
    runId: string,
    callback: (event: ProjectCreationEvent) => void
  ): () => void
}

export type TerminalEvent = {
  id: string
  type: "stdout" | "stderr" | "exit"
  data: string
}

export type TerminalClient = {
  start(input: { cwd: string }): Promise<{ id: string; cwd: string }>
  write(input: { id: string; data: string }): Promise<boolean>
  resize(input: { cols: number; id: string; rows: number }): Promise<boolean>
  stop(id: string): Promise<boolean>
  onEvent(id: string, callback: (event: TerminalEvent) => void): () => void
}

export const PlatformContext = React.createContext<Platform>({})

export function usePlatform() {
  return React.useContext(PlatformContext)
}

export function createWebPlatform(): Platform {
  return {
    async openDirectoryPickerDialog(options) {
      const value = window.prompt(options?.title ?? "Open Project")
      return value?.trim() || null
    },
    openExternalLink(url) {
      window.open(url, "_blank", "noopener,noreferrer")
    },
  }
}
