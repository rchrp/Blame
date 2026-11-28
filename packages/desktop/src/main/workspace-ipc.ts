// The windows' IPC for workspaces. Each handler calls the workspace server
// (workspace-server.ts), which runs without Electron. Only what needs a
// window stays here: where the server's events go, and whether the window
// reading a preview's state is on screen.

import { BrowserWindow, ipcMain } from "electron";
import {
  applyProjectPreviewInitialization,
  checkWorkspaceHostDependencies,
  collectProjectInitializationDiagnostics,
  createWorktree,
  ensureLocalPreviewAwake,
  ensureProjectPreviewUrl,
  ensureWorkspaceGitRepository,
  finishNewProject,
  gitAbortConflict,
  gitAcceptConflictFile,
  gitBranches,
  gitCommit,
  gitCommitCount,
  gitCommitDiff,
  gitConflictFile,
  gitContinueConflict,
  gitDeleteFiles,
  gitDiff,
  gitDiffBetween,
  gitDiffFrom,
  gitDiffStats,
  gitFileDiff,
  gitLog,
  gitPublishBranch,
  gitPush,
  gitRepositoryFingerprint,
  gitResolveConflictFile,
  gitRollbackFiles,
  gitSnapshot,
  gitStageFiles,
  gitStatus,
  gitTrackRemoteBranch,
  gitUnstageFiles,
  listDirectory,
  listGitDirectory,
  listLocalPreviewServices,
  localPreviewService,
  onLocalPreviewChange,
  pathExists,
  prepareNewProject,
  prepareProjectPreview,
  projectPreviewRuntimeState,
  projectRuntimeHealthy,
  readGitFile,
  readWorkspaceFile,
  removeWorktree,
  resolveProjectPreviewUrl,
  resolveRuntimePath,
  runProjectSetup,
  runtimeBackground,
  runtimeBackgroundWhen,
  searchWorkspaceFiles,
  sendToClients,
  setClientEventSink,
  setupEnvironment,
  startIdlePreviewSuspension,
  startProjectServiceLogs,
  stopProjectServiceLogs,
  stopProjectSetup,
  type ApplyProjectPreviewInitializationInput,
  type CheckHostDependenciesInput,
  type CollectProjectInitializationDiagnosticsInput,
  type ControlProjectPreviewInput,
  type CreateWorktreeInput,
  type EnsureProjectPreviewUrlInput,
  type FinishNewProjectInput,
  type GitAcceptConflictFileInput,
  type GitCommitDiffInput,
  type GitCommitInput,
  type GitConflictFileInput,
  type GitDiffFromInput,
  type GitDiffInput,
  type GitDirectoryInput,
  type GitFileInput,
  type GitFilesInput,
  type GitLogInput,
  type GitPathInput,
  type GitPublishBranchInput,
  type GitResolveConflictFileInput,
  type GitSnapshotInput,
  type GitTrackBranchInput,
  type PrepareNewProjectInput,
  type PrepareProjectPreviewInput,
  type ProjectServiceLogsInput,
  type RemoveWorktreeInput,
  type ResolveProjectPreviewUrlInput,
  type RunProjectSetupInput,
  type StopProjectSetupInput,
  type WorkspaceMode,
  type WorkspacePathInput,
  type WorkspaceSearchInput,
} from "./workspace-server.ts";

type GitRead<T> = T & { background?: boolean };

export function registerWorkspaceIpcHandlers(
  input: {
    beforeGitWrite?(worktree: string): Promise<void>;
  } = {},
) {
  // Every window is a client of the workspace and preview services.
  setClientEventSink((channel, payload) => {
    for (const window of BrowserWindow.getAllWindows())
      window.webContents.send(channel, payload);
  });
  startIdlePreviewSuspension();
  onLocalPreviewChange((worktree) =>
    sendToClients("workspace:project-preview-runtime-changed", { worktree }),
  );
  ipcMain.handle("workspace:path-exists", (_event, input: { path: string }) =>
    pathExists(input.path),
  );
  ipcMain.handle(
    "workspace:list-directory",
    (_event, input: WorkspacePathInput) => listDirectory(input),
  );
  ipcMain.handle("workspace:read-file", (_event, input: WorkspacePathInput) =>
    readWorkspaceFile(input),
  );
  ipcMain.handle(
    "workspace:search-files",
    (_event, input: WorkspaceSearchInput) => searchWorkspaceFiles(input),
  );
  // The board's polls send `background`: they leave a stopped runtime stopped.
  ipcMain.handle(
    "workspace:git-diff",
    (_event, input: GitRead<{ root: string }>) =>
      runtimeBackgroundWhen(input, () => gitDiff(input.root)),
  );
  ipcMain.handle(
    "workspace:git-diff-stats",
    (_event, input: { from?: string; root: string; to?: string }) =>
      gitDiffStats(input),
  );
  ipcMain.handle("workspace:git-diff-between", (_event, input: GitDiffInput) =>
    gitDiffBetween(input),
  );
  ipcMain.handle(
    "workspace:git-diff-from",
    (_event, input: GitRead<GitDiffFromInput>) =>
      runtimeBackgroundWhen(input, () => gitDiffFrom(input)),
  );
  ipcMain.handle("workspace:git-snapshot", (_event, input: GitSnapshotInput) =>
    gitSnapshot(input),
  );
  ipcMain.handle("workspace:git-status", (_event, input: { root: string }) =>
    gitStatus(input.root),
  );
  ipcMain.handle(
    "workspace:git-commit-count",
    (_event, input: { root: string }) => gitCommitCount(input.root),
  );
  ipcMain.handle("workspace:git-log", (_event, input: GitRead<GitLogInput>) =>
    runtimeBackgroundWhen(input, () => gitLog(input)),
  );
  ipcMain.handle("workspace:git-file-diff", (_event, input: GitPathInput) =>
    gitFileDiff(input),
  );
  ipcMain.handle(
    "workspace:git-commit-diff",
    (_event, input: GitCommitDiffInput) => gitCommitDiff(input),
  );
  ipcMain.handle(
    "workspace:git-conflict-file",
    (_event, input: GitConflictFileInput) => gitConflictFile(input),
  );
  ipcMain.handle(
    "workspace:git-accept-conflict-file",
    (_event, input: GitAcceptConflictFileInput) => gitAcceptConflictFile(input),
  );
  ipcMain.handle(
    "workspace:git-resolve-conflict-file",
    (_event, input: GitResolveConflictFileInput) =>
      gitResolveConflictFile(input),
  );
  ipcMain.handle(
    "workspace:git-abort-conflict",
    (_event, input: { root: string }) => gitAbortConflict(input.root),
  );
  ipcMain.handle(
    "workspace:git-continue-conflict",
    (_event, input: { root: string }) => gitContinueConflict(input.root),
  );
  ipcMain.handle("workspace:git-stage-files", (_event, input: GitFilesInput) =>
    gitStageFiles(input),
  );
  ipcMain.handle(
    "workspace:git-unstage-files",
    (_event, input: GitFilesInput) => gitUnstageFiles(input),
  );
  ipcMain.handle(
    "workspace:git-rollback-files",
    (_event, input: GitFilesInput) => gitRollbackFiles(input),
  );
  ipcMain.handle("workspace:git-delete-files", (_event, input: GitFilesInput) =>
    gitDeleteFiles(input),
  );
  ipcMain.handle("workspace:git-commit", (_event, value: GitCommitInput) =>
    Promise.resolve(input.beforeGitWrite?.(value.root)).then(() =>
      gitCommit(value),
    ),
  );
  ipcMain.handle("workspace:git-push", (_event, value: { root: string }) =>
    Promise.resolve(input.beforeGitWrite?.(value.root)).then(() =>
      gitPush(value.root),
    ),
  );
  ipcMain.handle("workspace:git-branches", (_event, value: { root: string }) =>
    gitBranches(value.root),
  );
  ipcMain.handle(
    "workspace:git-track-branch",
    (_event, value: GitTrackBranchInput) =>
      Promise.resolve(input.beforeGitWrite?.(value.root)).then(() =>
        gitTrackRemoteBranch(value),
      ),
  );
  ipcMain.handle(
    "workspace:git-publish-branch",
    (_event, value: GitPublishBranchInput) =>
      Promise.resolve(input.beforeGitWrite?.(value.root)).then(() =>
        gitPublishBranch(value),
      ),
  );
  ipcMain.handle(
    "workspace:list-git-directory",
    (_event, input: GitDirectoryInput) => listGitDirectory(input),
  );
  ipcMain.handle("workspace:read-git-file", (_event, input: GitFileInput) =>
    readGitFile(input),
  );
  ipcMain.handle(
    "workspace:git-repository-fingerprint",
    (_event, input: { root: string }) => gitRepositoryFingerprint(input.root),
  );
  ipcMain.handle(
    "workspace:ensure-git-repository",
    (_event, input: { root: string }) =>
      ensureWorkspaceGitRepository(input.root),
  );
  ipcMain.handle(
    "workspace:prepare-new-project",
    (_event, input: PrepareNewProjectInput) => prepareNewProject(input),
  );
  ipcMain.handle(
    "workspace:finish-new-project",
    (_event, input: FinishNewProjectInput) => finishNewProject(input),
  );
  ipcMain.handle(
    "workspace:create-worktree",
    (_event, input: CreateWorktreeInput) => createWorktree(input),
  );
  ipcMain.handle(
    "workspace:prepare-project-preview",
    (_event, input: PrepareProjectPreviewInput) => prepareProjectPreview(input),
  );
  ipcMain.handle(
    "workspace:run-project-setup",
    (_event, input: RunProjectSetupInput) => runProjectSetup(input),
  );
  ipcMain.handle(
    "workspace:collect-project-initialization-diagnostics",
    async (_event, input: CollectProjectInitializationDiagnosticsInput) =>
      collectProjectInitializationDiagnostics(
        input,
        await setupEnvironment(resolveRuntimePath(input.worktree)),
      ),
  );
  ipcMain.handle(
    "workspace:check-host-dependencies",
    (_event, input: CheckHostDependenciesInput) =>
      checkWorkspaceHostDependencies(input),
  );
  ipcMain.handle(
    "workspace:stop-project-setup",
    (_event, input: StopProjectSetupInput) => stopProjectSetup(input),
  );
  ipcMain.handle(
    "workspace:remove-worktree",
    (_event, input: RemoveWorktreeInput) => removeWorktree(input),
  );
  ipcMain.handle(
    "workspace:resolve-project-preview-url",
    (_event, input: ResolveProjectPreviewUrlInput) =>
      resolveProjectPreviewUrl(input),
  );
  ipcMain.handle(
    "workspace:ensure-project-preview-url",
    // A recovery poll for every story: it neither starts the runtime nor uses it.
    (_event, input: EnsureProjectPreviewUrlInput) =>
      runtimeBackground(() => ensureProjectPreviewUrl(input)),
  );
  ipcMain.handle(
    "workspace:project-runtime-healthy",
    (_event, input: ResolveProjectPreviewUrlInput) =>
      projectRuntimeHealthy(input.worktree),
  );
  ipcMain.handle(
    "workspace:project-preview-runtime-state",
    (event, input: { worktree: string; workspaceMode?: WorkspaceMode }) => {
      // The app reads the state while the preview is open and on screen:
      // that is use, and wakes it (and the runtime) if it sleeps.
      const window = BrowserWindow.fromWebContents(event.sender);
      const read = () =>
        projectPreviewRuntimeState(input.worktree, input.workspaceMode);
      if (!window?.isVisible() || window.isMinimized())
        return runtimeBackground(read);
      void ensureLocalPreviewAwake(input.worktree, "the app showing it").catch(
        () => undefined,
      );
      return read();
    },
  );
  ipcMain.handle(
    "workspace:control-project-preview",
    (_event, input: ControlProjectPreviewInput) =>
      localPreviewService.control(input),
  );
  ipcMain.handle(
    "workspace:apply-project-preview-initialization",
    (_event, input: ApplyProjectPreviewInitializationInput) =>
      applyProjectPreviewInitialization(input),
  );
  ipcMain.handle(
    "workspace:list-project-services",
    (_event, input: { worktree: string }) =>
      listLocalPreviewServices(resolveRuntimePath(input.worktree)),
  );
  ipcMain.handle(
    "workspace:start-project-service-logs",
    (_event, input: ProjectServiceLogsInput) => startProjectServiceLogs(input),
  );
  ipcMain.handle(
    "workspace:stop-project-service-logs",
    (_event, input: { streamId: string }) =>
      stopProjectServiceLogs(input.streamId),
  );
}
