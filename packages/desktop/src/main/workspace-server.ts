// The workspace server: what a client asks of a computer's worktrees and
// local previews, with no Electron in it. The app's windows are its
// clients today (through workspace-ipc.ts and the engine host's desktop
// services); a headless Blame server will serve the same functions to a
// remote app. Its log and its clients' events go where the process says
// (`setServerLogger`, `setClientEventSink`). `scripts/check-server-imports.mjs`
// fails the build when anything this module loads imports Electron.

import {
  sendToClients,
  setClientEventSink,
  type ClientEventSink,
} from "./server-events.ts";
import { onLocalPreviewChange } from "./preview-runtime/local/local-preview-changes.ts";
import { startIdlePreviewSuspension } from "./workspace-service.ts";

// Where its log lines and its clients' events go.
export { setServerLogger, type ServerLogger } from "./server-log.ts";
export { sendToClients, setClientEventSink, type ClientEventSink };

/**
 * Starts what the server does on its own: its events go to `sink`, idle
 * previews hibernate and then stop, and every client hears when a
 * preview's state changes. Once per process.
 */
export function startWorkspaceServer(sink: ClientEventSink) {
  setClientEventSink(sink);
  startIdlePreviewSuspension();
  onLocalPreviewChange((worktree) =>
    sendToClients("workspace:project-preview-runtime-changed", { worktree }),
  );
}

// A workspace's files and its Git, in the runtime VM included.
export type { WorkspaceMode } from "./workspace-mode.ts";
export {
  listDirectory,
  pathExists,
  readStoryWorkspaceFile,
  readWorkspaceFile,
  type WorkspacePathInput,
} from "./workspace-files.ts";
export {
  searchWorkspaceFiles,
  type WorkspaceSearchInput,
} from "./workspace-file-search.ts";
export {
  gitDiffBetween,
  gitDiffFrom,
  gitSnapshot,
  listGitDirectory,
  readGitFile,
  type GitDiffFromInput,
  type GitDiffInput,
  type GitDirectoryInput,
  type GitFileInput,
  type GitSnapshotInput,
} from "./workspace-git.ts";
export {
  gitAbortConflict,
  gitAcceptConflictFile,
  gitCommit,
  gitCommitCount,
  gitCommitDiff,
  gitConflictFile,
  gitContinueConflict,
  gitDeleteFiles,
  gitDiff,
  gitDiffStats,
  gitFileDiff,
  gitLog,
  gitPush,
  gitRepositoryFingerprint,
  gitRepositoryIdentity,
  gitResolveConflictFile,
  gitRollbackFiles,
  gitStageFiles,
  gitStatus,
  gitUnstageFiles,
  type GitAcceptConflictFileInput,
  type GitCommitDiffInput,
  type GitCommitInput,
  type GitConflictFileInput,
  type GitFilesInput,
  type GitLogInput,
  type GitPathInput,
  type GitResolveConflictFileInput,
} from "./workspaces/workspace-git-service.ts";
export {
  gitBranches,
  gitPublishBranch,
  gitTrackRemoteBranch,
  type GitPublishBranchInput,
  type GitTrackBranchInput,
} from "./workspaces/workspace-git-branches.ts";
export { resolveWorkspacePath as resolveRuntimePath } from "./workspace-runtime.ts";
export { runtimeBackground, runtimeBackgroundWhen } from "./runtime-power.ts";

// New projects, and a story's worktree.
export {
  finishNewProject,
  prepareNewProject,
  type FinishNewProjectInput,
  type PrepareNewProjectInput,
} from "./project-creation.ts";
export {
  createStoryWorktree,
  createWorktree,
  ensureWorkspaceGitRepository,
  storyWorktreeHere,
  type CreateWorktreeInput,
} from "./story-worktrees.ts";

// A project's setup and its local preview's life.
export { setupEnvironment } from "./setup-environment.ts";
export {
  collectProjectInitializationDiagnostics,
  type CollectProjectInitializationDiagnosticsInput,
} from "./project-initialization-diagnostics.ts";
export {
  prepareProjectPreview,
  runProjectSetup,
  schedulePreviewCleanup,
  type PrepareProjectPreviewInput,
  type RunProjectSetupInput,
} from "./project-setup.ts";
export {
  applyProjectPreviewInitialization,
  checkWorkspaceHostDependencies,
  controlProjectPreview,
  ensureProjectPreviewUrl,
  localPreviewBridgeGrant,
  localPreviewService,
  projectPreviewLifecycleState,
  projectPreviewRuntimeState,
  projectRuntimeHealthy,
  refreshProjectPreviewDependencies,
  removeStoryWorktree,
  removeWorktree,
  resolveProjectPreviewUrl,
  shutdownWorkspaceProcesses,
  startIdlePreviewSuspension,
  stopProjectSetup,
  stopStoryProjectSetup,
  type ApplyProjectPreviewInitializationInput,
  type CheckHostDependenciesInput,
  type ControlProjectPreviewInput,
  type EnsureProjectPreviewUrlInput,
  type RemoveWorktreeInput,
  type ResolveProjectPreviewUrlInput,
  type StopProjectSetupInput,
} from "./workspace-service.ts";
export {
  ensureLocalPreviewAwake,
  localPreviewHibernated,
} from "./preview-runtime/local/local-preview-hibernation.ts";
export { onLocalPreviewChange } from "./preview-runtime/local/local-preview-changes.ts";
export { listLocalPreviewServices } from "./preview-runtime/local/local-preview-state.ts";
export {
  readProjectServiceLogs,
  startProjectServiceLogs,
  stopProjectServiceLogs,
  type ProjectServiceLogsInput,
} from "./project-service-logs.ts";
