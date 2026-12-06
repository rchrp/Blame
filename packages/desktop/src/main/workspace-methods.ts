// The workspace server's methods, by name: the windows' channels
// (`workspace:…`), and what the rest of the app asks (`workspace.…`). The
// app's windows call them through workspace-ipc.ts, the main process
// through workspace-client.ts; a Blame server serves the same table to the
// clients attached to it, so a method behaves the same in both.

import {
  applyProjectPreviewInitialization,
  sendToClients,
  ensureLocalPreviewAwake,
  listLocalPreviewServices,
  localPreviewHibernated,
  resolveRuntimePath,
  runtimeBackground,
  runtimeBackgroundWhen,
  setupEnvironment,
  checkWorkspaceHostDependencies,
  collectProjectInitializationDiagnostics,
  controlProjectPreview,
  createWorktree,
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
  gitRepositoryIdentity,
  gitResolveConflictFile,
  gitRollbackFiles,
  gitSnapshot,
  gitStageFiles,
  gitStatus,
  gitTrackRemoteBranch,
  gitUnstageFiles,
  listDirectory,
  listGitDirectory,
  localPreviewBridgeGrant,
  localPreviewService,
  pathExists,
  prepareNewProject,
  prepareProjectPreview,
  projectPreviewLifecycleState,
  projectPreviewRuntimeState,
  projectRuntimeHealthy,
  readGitFile,
  readProjectServiceLogs,
  readWorkspaceFile,
  refreshProjectPreviewDependencies,
  removeWorktree,
  resolveProjectPreviewUrl,
  runProjectSetup,
  schedulePreviewCleanup,
  searchWorkspaceFiles,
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
import {
  cancelRepositoryClone,
  cloneRepository,
  type CloneRepositoryInput,
} from "./repository-clone.ts";
import { readGitIdentity, saveGitIdentity } from "./git-identity.ts";
import { resetRuntimeGitIdentityConfigured } from "./workspace-runtime.ts";
import {
  runRuntimeOperation,
  runtimeStatus,
  uninstallRuntimeNow,
  type RuntimeOperationName,
} from "./runtime-power-setup.ts";
import type { SetPreviewVariableInput } from "@blame/agent-runtime";
import { agentPreviewEnvironment } from "./preview-environment/agent-environment.ts";
import { projectDatabaseEvidence } from "./preview-environment/database-evidence.ts";
import {
  describePreviewEnvironment,
  setPreviewVariable,
} from "./preview-environment/environment-view.ts";
import { previewVariablesStore } from "./preview-environment/variables-store.ts";

type GitRead<T> = T & { background?: boolean };

// The Variables tab of a story preview: the resolved environment, a story
// override or project variable set or removed, an agent's request dismissed.
type PreviewEnvironmentInput = {
  worktree: string;
  databaseMode?: "compose" | "existing";
};

export const workspaceMethods = {
  "workspace:path-exists": (input: { path: string }) => pathExists(input.path),
  "workspace:list-directory": (input: WorkspacePathInput) =>
    listDirectory(input),
  "workspace:read-file": (input: WorkspacePathInput) =>
    readWorkspaceFile(input),
  "workspace:search-files": (input: WorkspaceSearchInput) =>
    searchWorkspaceFiles(input),
  // The board's polls send `background`: they leave a stopped runtime stopped.
  "workspace:git-diff": (input: GitRead<{ root: string }>) =>
    runtimeBackgroundWhen(input, () => gitDiff(input.root)),
  "workspace:git-diff-stats": (input: {
    from?: string;
    root: string;
    to?: string;
  }) => gitDiffStats(input),
  "workspace:git-diff-between": (input: GitDiffInput) => gitDiffBetween(input),
  "workspace:git-diff-from": (input: GitRead<GitDiffFromInput>) =>
    runtimeBackgroundWhen(input, () => gitDiffFrom(input)),
  "workspace:git-snapshot": (input: GitSnapshotInput) => gitSnapshot(input),
  "workspace:git-status": (input: { root: string }) => gitStatus(input.root),
  "workspace:git-commit-count": (input: { root: string }) =>
    gitCommitCount(input.root),
  "workspace:git-log": (input: GitRead<GitLogInput>) =>
    runtimeBackgroundWhen(input, () => gitLog(input)),
  "workspace:git-file-diff": (input: GitPathInput) => gitFileDiff(input),
  "workspace:git-commit-diff": (input: GitCommitDiffInput) =>
    gitCommitDiff(input),
  "workspace:git-conflict-file": (input: GitConflictFileInput) =>
    gitConflictFile(input),
  "workspace:git-accept-conflict-file": (input: GitAcceptConflictFileInput) =>
    gitAcceptConflictFile(input),
  "workspace:git-resolve-conflict-file": (input: GitResolveConflictFileInput) =>
    gitResolveConflictFile(input),
  "workspace:git-abort-conflict": (input: { root: string }) =>
    gitAbortConflict(input.root),
  "workspace:git-continue-conflict": (input: { root: string }) =>
    gitContinueConflict(input.root),
  "workspace:git-stage-files": (input: GitFilesInput) => gitStageFiles(input),
  "workspace:git-unstage-files": (input: GitFilesInput) =>
    gitUnstageFiles(input),
  "workspace:git-rollback-files": (input: GitFilesInput) =>
    gitRollbackFiles(input),
  "workspace:git-delete-files": (input: GitFilesInput) => gitDeleteFiles(input),
  "workspace:git-commit": (input: GitCommitInput) => gitCommit(input),
  "workspace:git-push": (input: { root: string }) => gitPush(input.root),
  "workspace:git-branches": (input: { root: string }) =>
    gitBranches(input.root),
  "workspace:git-track-branch": (input: GitTrackBranchInput) =>
    gitTrackRemoteBranch(input),
  "workspace:git-publish-branch": (input: GitPublishBranchInput) =>
    gitPublishBranch(input),
  "workspace:list-git-directory": (input: GitDirectoryInput) =>
    listGitDirectory(input),
  "workspace:read-git-file": (input: GitFileInput) => readGitFile(input),
  "workspace:git-repository-fingerprint": (input: { root: string }) =>
    gitRepositoryFingerprint(input.root),
  "workspace:git-repository-identity": (input: { root: string }) =>
    gitRepositoryIdentity(input.root),
  "workspace:ensure-git-repository": (input: { root: string }) =>
    ensureWorkspaceGitRepository(input.root),
  "workspace:clone-repository": (input: CloneRepositoryInput) =>
    cloneRepository(input),
  "workspace:cancel-clone-repository": (input: { runId: string }) =>
    cancelRepositoryClone(input.runId),
  "workspace:prepare-new-project": (input: PrepareNewProjectInput) =>
    prepareNewProject(input),
  "workspace:finish-new-project": (input: FinishNewProjectInput) =>
    finishNewProject(input),
  "workspace:create-worktree": (input: CreateWorktreeInput) =>
    createWorktree(input),
  "workspace:prepare-project-preview": (input: PrepareProjectPreviewInput) =>
    prepareProjectPreview(input),
  "workspace:run-project-setup": (input: RunProjectSetupInput) =>
    runProjectSetup(input),
  "workspace:collect-project-initialization-diagnostics": async (
    input: CollectProjectInitializationDiagnosticsInput,
  ) =>
    collectProjectInitializationDiagnostics(
      input,
      await setupEnvironment(resolveRuntimePath(input.worktree)),
    ),
  "workspace:check-host-dependencies": (input: CheckHostDependenciesInput) =>
    checkWorkspaceHostDependencies(input),
  "workspace:stop-project-setup": (input: StopProjectSetupInput) =>
    stopProjectSetup(input),
  "workspace:remove-worktree": (input: RemoveWorktreeInput) =>
    removeWorktree(input),
  "workspace:resolve-project-preview-url": (
    input: ResolveProjectPreviewUrlInput,
  ) => resolveProjectPreviewUrl(input),
  "workspace:ensure-project-preview-url": (
    input: EnsureProjectPreviewUrlInput,
  ) => runtimeBackground(() => ensureProjectPreviewUrl(input)),
  "workspace:project-runtime-healthy": (input: ResolveProjectPreviewUrlInput) =>
    projectRuntimeHealthy(input.worktree),
  // The app reads the state while the preview is open and on screen: that
  // is use, and wakes it (and the runtime) if it sleeps.
  "workspace:project-preview-runtime-state": (input: {
    worktree: string;
    workspaceMode?: WorkspaceMode;
    visible?: boolean;
  }) => {
    const read = () =>
      projectPreviewRuntimeState(input.worktree, input.workspaceMode);
    if (!input.visible) return runtimeBackground(read);
    void ensureLocalPreviewAwake(input.worktree, "the app showing it").catch(
      () => undefined,
    );
    return read();
  },
  "workspace:control-project-preview": (input: ControlProjectPreviewInput) =>
    localPreviewService.control(input),
  "workspace:apply-project-preview-initialization": (
    input: ApplyProjectPreviewInitializationInput,
  ) => applyProjectPreviewInitialization(input),
  "workspace:list-project-services": (input: { worktree: string }) =>
    listLocalPreviewServices(resolveRuntimePath(input.worktree)),
  "workspace:start-project-service-logs": (input: ProjectServiceLogsInput) =>
    startProjectServiceLogs(input),
  "workspace:stop-project-service-logs": (input: { streamId: string }) =>
    stopProjectServiceLogs(input.streamId),
  // What the rest of the app asks: the agent's preview tools, the preview
  // browser's grant, the runtime settings, the self-repair tools.
  "workspace.controlProjectPreview": (input: ControlProjectPreviewInput) =>
    controlProjectPreview(input),
  "workspace.projectPreviewLifecycleState": (input: { worktree: string }) =>
    projectPreviewLifecycleState(input.worktree),
  "workspace.localPreviewBridgeGrant": (input: { worktree: string }) =>
    localPreviewBridgeGrant(input.worktree),
  "workspace.readProjectServiceLogs": (
    input: Parameters<typeof readProjectServiceLogs>[0],
  ) => readProjectServiceLogs(input),
  "workspace.schedulePreviewCleanup": () => schedulePreviewCleanup(),
  // An agent's tool or a screen action: use, and a wake if it sleeps.
  "workspace.ensureLocalPreviewAwake": (input: {
    worktree: string;
    reason: string;
  }) => ensureLocalPreviewAwake(input.worktree, input.reason),
  // A request from the page wakes a hibernated preview; it does not count
  // as use by itself, since a hidden page may keep polling.
  "workspace.wakeLocalPreviewOnRequest": async (input: {
    worktree: string;
  }) => {
    if (localPreviewHibernated(input.worktree))
      await ensureLocalPreviewAwake(input.worktree, "the in-app browser", {
        recordUse: false,
      });
  },
  "preview-environment:describe": (input: PreviewEnvironmentInput) =>
    describePreviewEnvironment({
      worktree: resolveRuntimePath(input.worktree),
      databaseMode: input.databaseMode,
    }),
  "preview-environment:set": async (input: SetPreviewVariableInput) => {
    await setPreviewVariable({
      ...input,
      worktree: resolveRuntimePath(input.worktree),
    });
    return true;
  },
  "preview-environment:database-evidence": (input: { root: string }) =>
    projectDatabaseEvidence(input.root),
  "preview-environment:dismiss-request": async (input: {
    worktree: string;
    key: string;
  }) => {
    await previewVariablesStore()?.dismissRequest(
      resolveRuntimePath(input.worktree),
      input.key,
    );
    return true;
  },
  // The development agent's preview_environment tool.
  "preview-environment.agent": (input: unknown) =>
    agentPreviewEnvironment(input),
  // Git's identity where the server runs: what its commits are signed with.
  "workspace.gitIdentity": (input: { root?: string }) =>
    readGitIdentity(input.root ? { root: input.root } : {}),
  "workspace.saveGitIdentity": async (input: {
    name: string;
    email: string;
  }) => {
    const identity = await saveGitIdentity(input);
    // BlameRuntime copies the identity once per session: copy it again.
    resetRuntimeGitIdentityConfigured();
    return identity;
  },
  // The runtime of the computer the server runs on.
  "runtime.status": () => runtimeStatus(),
  "runtime.operation": (input: {
    name: RuntimeOperationName;
    operationId?: string;
  }) =>
    runRuntimeOperation(input.name, (progress) => {
      if (input.operationId && /^[a-f0-9-]{36}$/.test(input.operationId))
        sendToClients(
          `workspace:runtime-progress:${input.operationId}`,
          progress,
        );
    }),
  "runtime.uninstall": () => uninstallRuntimeNow(),
  "workspace.refreshProjectPreviewDependencies": (input: {
    worktree: string;
  }) => refreshProjectPreviewDependencies(input.worktree),
};

export type WorkspaceMethods = typeof workspaceMethods;
export type WorkspaceMethod = keyof WorkspaceMethods;
export type WorkspaceInput<M extends WorkspaceMethod> = Parameters<
  WorkspaceMethods[M]
>[0];
export type WorkspaceResult<M extends WorkspaceMethod> = Awaited<
  ReturnType<WorkspaceMethods[M]>
>;

/** The methods a window may call: its channels, never the main process's own. */
export const workspaceChannels = Object.keys(workspaceMethods).filter(
  (method) => method.startsWith("workspace:"),
) as WorkspaceMethod[];

/** The channels whose call writes Git: the app syncs a cloud preview first. */
export const workspaceGitWrites: readonly WorkspaceMethod[] = [
  "workspace:git-commit",
  "workspace:git-push",
  "workspace:git-track-branch",
  "workspace:git-publish-branch",
];

export function isWorkspaceMethod(method: string): method is WorkspaceMethod {
  return Object.hasOwn(workspaceMethods, method);
}

/** Runs a method in this process. */
export async function callWorkspaceMethod<M extends WorkspaceMethod>(
  method: M,
  input: WorkspaceInput<M>,
): Promise<WorkspaceResult<M>> {
  const run = workspaceMethods[method] as (input: unknown) => unknown;
  return (await run(input)) as WorkspaceResult<M>;
}
