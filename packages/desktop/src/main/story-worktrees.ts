// A story's worktree: made or reused on its branch, from its target branch
// (the project folder itself in Direct mode), and Git's part of removing it.

import { type RuntimeProfileId } from "@blame/preview-runtime";
import { isProjectFolder } from "./worktree-safety";
import { inspectWorktreeRemoval } from "./worktree-removal.ts";
import { prepareStoryEnvFiles } from "./preview-environment/env-file-sources.ts";
import {
  ensureGitRepository,
  storyWorktreeAddArguments,
  storyWorktreeRemoveArguments,
} from "./workspace-git";
import {
  workspaceExecution,
  workspaceMode,
  type WorkspaceMode,
} from "./workspace-mode.ts";
import {
  dirnameWorkspacePath,
  mkdir as mkdirRuntime,
  resolveWorkspacePath as resolveRuntimePath,
  rm as rmRuntime,
  runtimeManagedPath,
  pathExists as runtimePathExists,
  storyBranch,
  worktreePath,
} from "./workspace-runtime";
import {
  branchExists,
  ensureRuntimeGitSafeDirectory,
  runRuntimeGit,
  worktreeRegistered,
} from "./workspace-runtime-git.ts";
import { commandText } from "./workspaces/workspace-git-service";
import { resolveStoryBranch } from "./workspaces/story-branch-identity.ts";
import {
  removingWorktrees,
  removedWorktrees,
  worktreeActivity,
  appendTimingLog,
  commandErrorText,
} from "./worktree-work.ts";
import { invalidateSetupEnvironment } from "./setup-environment.ts";

export type CreateWorktreeInput = {
  // The branch the story recorded on an earlier run, if any.
  branch?: string | null;
  // Run in the project folder instead of a new worktree.
  direct?: boolean;
  repositoryRoot: string;
  runtimeProfile: RuntimeProfileId;
  storyId: string;
  storyReference: string;
  // The branch the story starts from and merges into; without it, the
  // branch checked out in the project folder.
  targetBranch?: string | null;
  title: string;
};

type WorktreeCreationContext = {
  branch: string;
  mode: WorkspaceMode;
  repositoryRoot: string;
  startedAt: number;
  // Null when the project folder is on a detached HEAD and none was chosen.
  targetBranch: string | null;
  timings: Array<{ duration: number; label: string }>;
  worktree: string;
};

/** A story's worktree, for the story service in the engine host. */
export function createStoryWorktree(input: CreateWorktreeInput) {
  return createWorktree(input);
}

/**
 * Whether a story's own worktree (never the project folder) is on this
 * computer, in the runtime VM included; throws when Git cannot tell.
 */
export async function storyWorktreeHere(input: {
  repositoryRoot: string;
  worktree: string;
  workspaceMode?: WorkspaceMode;
}) {
  const { state } = await inspectWorktreeRemoval({
    repositoryRoot: resolveRuntimePath(input.repositoryRoot),
    worktree: resolveRuntimePath(input.worktree),
    workspaceMode: input.workspaceMode,
  });
  return state === "registered" || state === "unregistered";
}

export async function createWorktree(input: CreateWorktreeInput) {
  if (input.direct) return directWorkspace(input);
  const context = await worktreeCreationContext(input);
  if (removingWorktrees.has(context.worktree))
    throw new Error("The workspace is still being removed.");
  if (worktreeActivity.isClosed(context.worktree))
    worktreeActivity.open(context.worktree);
  return worktreeActivity.run(context.worktree, async () => {
    await prepareWorktreeCreation(context);
    if (await reuseRegisteredWorktree(context)) return worktreeResult(context);
    await assertWorktreePathAvailable(context);
    await addStoryWorktree(context);
    await completeWorktreeCreation(context);
    return worktreeResult(context);
  });
}

async function worktreeCreationContext(
  input: CreateWorktreeInput,
): Promise<WorktreeCreationContext> {
  const mode = workspaceMode(input.runtimeProfile);
  const repositoryRoot = resolveRuntimePath(input.repositoryRoot);
  const { branch, suffix } = await resolveStoryBranch({
    base: storyBranch(input.storyReference, input.title),
    exists: (name) => branchExists(repositoryRoot, name, mode),
    recordedBranch: input.branch,
    storyId: input.storyId,
  });
  return {
    branch,
    mode,
    repositoryRoot,
    startedAt: Date.now(),
    targetBranch: await storyTargetBranch(
      repositoryRoot,
      input.targetBranch,
      mode,
    ),
    timings: [],
    worktree: `${createWorktreePath(input)}${suffix}`,
  };
}

// A chosen branch must exist; otherwise the story follows the project folder.
async function storyTargetBranch(
  repositoryRoot: string,
  requested: string | null | undefined,
  mode: WorkspaceMode,
) {
  const chosen = requested?.trim();
  if (chosen) {
    if (!(await branchExists(repositoryRoot, chosen, mode)))
      throw new Error(`The story's branch ${chosen} does not exist.`);
    return chosen;
  }
  const { stdout } = await runRuntimeGit(
    repositoryRoot,
    ["branch", "--show-current"],
    workspaceExecution(mode),
  );
  return String(stdout).trim() || null;
}

async function prepareWorktreeCreation(context: WorktreeCreationContext) {
  const { mode, repositoryRoot, timings, worktree } = context;
  if (mode === "local-container") {
    await timedWorktreeCreateStep(timings, "git safe directory", () =>
      ensureRuntimeGitSafeDirectory(repositoryRoot),
    );
  }
  await timedWorktreeCreateStep(timings, "git repository ensure", () =>
    ensureWorkspaceGitRepository(repositoryRoot, mode),
  );
  await timedWorktreeCreateStep(timings, "worktree parent mkdir", () =>
    mkdirRuntime(dirnameWorkspacePath(worktree)),
  );
}

async function reuseRegisteredWorktree(context: WorktreeCreationContext) {
  const { mode, repositoryRoot, timings, worktree } = context;
  const registered = await timedWorktreeCreateStep(
    timings,
    "worktree registered check",
    () => worktreeRegistered(repositoryRoot, worktree, mode),
  );
  if (!registered) return false;
  try {
    await runRuntimeGit(
      repositoryRoot,
      ["worktree", "lock", "--reason", "Managed by Blame", worktree],
      workspaceExecution(mode),
    );
  } catch (error) {
    if (!commandErrorText(error).includes("already locked")) throw error;
  }
  await completeWorktreeCreation(context);
  return true;
}

async function assertWorktreePathAvailable(context: WorktreeCreationContext) {
  const exists = await timedWorktreeCreateStep(
    context.timings,
    "worktree path exists check",
    () => runtimePathExists(context.worktree),
  );
  if (exists)
    throw new Error("Worktree directory already exists but is not registered");
}

async function addStoryWorktree(context: WorktreeCreationContext) {
  const { branch, mode, repositoryRoot, targetBranch, timings, worktree } =
    context;
  const existing = await timedWorktreeCreateStep(
    timings,
    "branch exists check",
    () => branchExists(repositoryRoot, branch, mode),
  );
  const label = existing
    ? "git worktree add existing branch"
    : "git worktree add new branch";
  // The target's last commit: a checkout's uncommitted changes stay there.
  const args = storyWorktreeAddArguments({
    branch,
    existing,
    startPoint: targetBranch ? `refs/heads/${targetBranch}` : "HEAD",
    worktree,
  });
  await timedWorktreeCreateStep(timings, label, () =>
    runRuntimeGit(repositoryRoot, args, workspaceExecution(mode)),
  );
}

async function completeWorktreeCreation(context: WorktreeCreationContext) {
  const { repositoryRoot, startedAt, timings, worktree } = context;
  await timedWorktreeCreateStep(timings, "env sync", () =>
    prepareStoryEnvFiles(repositoryRoot, worktree),
  );
  invalidateSetupEnvironment(worktree);
  removedWorktrees.delete(worktree);
  await appendWorktreeCreateTimings(worktree, timings, startedAt);
}

// Direct mode: the project folder on its current branch, untouched.
async function directWorkspace(input: CreateWorktreeInput) {
  const repositoryRoot = resolveRuntimePath(input.repositoryRoot);
  await ensureWorkspaceGitRepository(repositoryRoot, "direct");
  const { stdout } = await runRuntimeGit(
    repositoryRoot,
    ["rev-parse", "--abbrev-ref", "HEAD"],
    "native",
  );
  const branch = String(stdout).trim();
  return {
    branch: branch && branch !== "HEAD" ? branch : "",
    targetBranch: branch && branch !== "HEAD" ? branch : null,
    workspaceMode: "direct" as const,
    worktree: repositoryRoot,
  };
}

function worktreeResult(context: WorktreeCreationContext) {
  return {
    branch: context.branch,
    targetBranch: context.targetBranch,
    workspaceMode: context.mode,
    worktree: context.worktree,
  };
}

function createWorktreePath(input: CreateWorktreeInput) {
  return worktreePath({
    mode: workspaceMode(input.runtimeProfile),
    repositoryRoot: input.repositoryRoot,
    storyId: input.storyReference,
    title: input.title,
  });
}

async function timedWorktreeCreateStep<T>(
  timings: Array<{ duration: number; label: string }>,
  label: string,
  action: () => Promise<T> | T,
) {
  const start = Date.now();
  try {
    return await action();
  } finally {
    timings.push({ duration: Date.now() - start, label });
  }
}

async function appendWorktreeCreateTimings(
  worktree: string,
  timings: Array<{ duration: number; label: string }>,
  startedAt: number,
) {
  for (const timing of timings)
    await appendTimingLog(
      worktree,
      `create worktree ${timing.label}`,
      timing.duration,
    );
  await appendTimingLog(
    worktree,
    "create worktree total",
    Date.now() - startedAt,
  );
}

export async function ensureWorkspaceGitRepository(
  root: string,
  mode?: WorkspaceMode,
) {
  return ensureGitRepository(
    root,
    mode
      ? workspaceExecution(mode)
      : runtimeManagedPath(root)
        ? "virtualized"
        : undefined,
  );
}

export async function removeGitWorktree(
  repositoryRoot: string,
  worktree: string,
  mode: WorkspaceMode,
) {
  await assertRemovableWorktree(repositoryRoot, worktree);
  if (mode === "local-container")
    await ensureRuntimeGitSafeDirectory(repositoryRoot);
  try {
    await runRuntimeGit(
      repositoryRoot,
      storyWorktreeRemoveArguments(worktree),
      workspaceExecution(mode),
    );
  } catch (error) {
    if (isPermissionDeniedError(error)) {
      await removeStaleGitWorktree(repositoryRoot, worktree, mode);
      return;
    }
    if (!isDirectoryNotEmptyError(error)) throw error;
    if (await worktreeRegistered(repositoryRoot, worktree, mode)) throw error;
  }

  await rmRuntime(worktree);
}

async function assertRemovableWorktree(
  repositoryRoot: string,
  worktree: string,
) {
  if (await isProjectFolder(repositoryRoot, worktree))
    throw new Error(`Refusing to delete the project folder ${worktree}.`);
}

async function removeStaleGitWorktree(
  repositoryRoot: string,
  worktree: string,
  mode: WorkspaceMode,
) {
  await assertRemovableWorktree(repositoryRoot, worktree);
  await rmRuntime(worktree);
  if (await worktreeRegistered(repositoryRoot, worktree, mode)) {
    await runRuntimeGit(
      repositoryRoot,
      storyWorktreeRemoveArguments(worktree),
      workspaceExecution(mode),
    );
  }
  if (await worktreeRegistered(repositoryRoot, worktree, mode))
    throw new Error("Unable to unregister worktree.");
}

function isDirectoryNotEmptyError(error: unknown) {
  return commandText(error, "stderr").includes("Directory not empty");
}

function isPermissionDeniedError(error: unknown) {
  return commandErrorText(error).includes("Permission denied");
}
