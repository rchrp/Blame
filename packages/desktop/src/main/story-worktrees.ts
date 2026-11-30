// A story's worktree: made or reused where its first try put it
// (workspaces/story-place.ts), on its branch, from its target branch (the
// project folder itself in Direct mode), and Git's part of removing it.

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
} from "./workspace-runtime";
import {
  branchExists,
  ensureRuntimeGitSafeDirectory,
  runRuntimeGit,
  worktreeRegistered,
} from "./workspace-runtime-git.ts";
import { commandText } from "./workspaces/workspace-git-service";
import {
  assertNotBeingFilled,
  assertNotBeingMade,
  clearAnswer,
  storyPlace,
  storyWorktreeLock,
  type StoryPlace,
} from "./workspaces/story-place.ts";
import {
  repairStoryWorktree,
  takeUnrecordedWorktree,
} from "./workspaces/story-worktree-repair.ts";
import {
  removingWorktrees,
  removedWorktrees,
  worktreeActivity,
  appendTimingLog,
  commandErrorText,
} from "./worktree-work.ts";
import { invalidateSetupEnvironment } from "./setup-environment.ts";

export type CreateWorktreeInput = {
  // The branch the story recorded on an earlier run or try, if any.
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
  // The worktree the story recorded with that branch.
  worktree?: string | null;
};

type WorktreeCreationContext = StoryPlace & {
  mode: WorkspaceMode;
  repositoryRoot: string;
  startedAt: number;
  storyId: string;
  // Null when the project folder is on a detached HEAD and none was chosen.
  targetBranch: string | null;
  timings: Array<{ duration: number; label: string }>;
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
  const held = new Set<string>();
  for (;;) {
    const context = await worktreeCreationContext(input, held);
    if (removingWorktrees.has(context.worktree))
      throw new Error("The workspace is still being removed.");
    if (worktreeActivity.isClosed(context.worktree))
      worktreeActivity.open(context.worktree);
    const taken = await worktreeActivity.run(context.worktree, async () => {
      await prepareWorktreeCreation(context);
      if (!(await takeOrMakeWorktree(context))) return false;
      await completeWorktreeCreation(context);
      return true;
    });
    if (taken) return worktreeResult(context);
    // It holds something: it stays as it is, and the story gets another.
    held.add(context.worktree);
  }
}

async function worktreeCreationContext(
  input: CreateWorktreeInput,
  held: ReadonlySet<string>,
): Promise<WorktreeCreationContext> {
  const mode = workspaceMode(input.runtimeProfile);
  const repositoryRoot = resolveRuntimePath(input.repositoryRoot);
  const { storyId } = input;
  const [place, targetBranch] = await Promise.all([
    storyPlace({ ...input, mode, repositoryRoot }, held),
    storyTargetBranch(repositoryRoot, input.targetBranch, mode),
  ]);
  return {
    ...place,
    mode,
    repositoryRoot,
    startedAt: Date.now(),
    storyId,
    targetBranch,
    timings: [],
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

// False when the worktree found without a record is not to be taken: it
// holds something, or cannot be repaired or read though Git works.
async function takeOrMakeWorktree(context: WorktreeCreationContext) {
  const { found, mode, storyId, timings, unrecorded, worktree } = context;
  if (!found) {
    await assertWorktreePathAvailable(context);
    await addStoryWorktree(context);
    return true;
  }
  const take = async () => {
    if (found.state === "broken")
      await timedWorktreeCreateStep(timings, "worktree repair", () =>
        repairStoryWorktree(context, found),
      );
    if (!unrecorded) return true;
    return timedWorktreeCreateStep(timings, "unrecorded worktree", async () =>
      takeUnrecordedWorktree(context, await startCommit(context)),
    );
  };
  const lock = storyWorktreeLock(storyId);
  const taken = unrecorded
    ? await clearAnswer(take, async () => {
        await assertNotBeingMade([{ lock, path: worktree }], mode);
        await assertNotBeingFilled(worktree, mode);
        await startCommit(context);
      })
    : await take();
  if (!taken) return false;
  await lockStoryWorktree(context);
  return true;
}

async function startCommit(context: WorktreeCreationContext) {
  const { stdout } = await runRuntimeGit(
    context.repositoryRoot,
    ["rev-parse", "--verify", storyStartPoint(context)],
    workspaceExecution(context.mode),
  );
  return stdout.trim();
}

async function lockStoryWorktree(context: WorktreeCreationContext) {
  const { mode, repositoryRoot, storyId, worktree } = context;
  try {
    await runRuntimeGit(
      repositoryRoot,
      ["worktree", "lock", "--reason", storyWorktreeLock(storyId), worktree],
      workspaceExecution(mode),
    );
  } catch (error) {
    if (!commandErrorText(error).includes("already locked")) throw error;
  }
}

async function assertWorktreePathAvailable(context: WorktreeCreationContext) {
  const { mode, repositoryRoot, timings, worktree } = context;
  // Another story's, or one that cannot be worked in: never shared.
  if (
    await timedWorktreeCreateStep(timings, "worktree registered check", () =>
      worktreeRegistered(repositoryRoot, worktree, mode),
    )
  )
    throw new Error(
      `The worktree ${worktree} cannot be used for this story: it is another story's, or its files are no longer the project's.`,
    );
  const exists = await timedWorktreeCreateStep(
    timings,
    "worktree path exists check",
    () => runtimePathExists(worktree),
  );
  if (exists)
    throw new Error("Worktree directory already exists but is not registered");
}

async function addStoryWorktree(context: WorktreeCreationContext) {
  const { branch, mode, repositoryRoot, storyId, timings, worktree } = context;
  const git = (args: string[]) =>
    runRuntimeGit(repositoryRoot, args, workspaceExecution(mode));
  const existing = await timedWorktreeCreateStep(
    timings,
    "branch exists check",
    () => branchExists(repositoryRoot, branch, mode),
  );
  if (!existing)
    await timedWorktreeCreateStep(timings, "git branch", () =>
      git(["branch", branch, storyStartPoint(context)]),
    );
  const args = storyWorktreeAddArguments({
    branch,
    lock: storyWorktreeLock(storyId),
    worktree,
  });
  try {
    await timedWorktreeCreateStep(timings, "git worktree add", () => git(args));
  } catch (error) {
    // Git removes a worktree it could not fill, not the branch made for it,
    // which nothing would say is this story's. Git refuses it while a
    // worktree uses it.
    if (!existing) await deleteNewBranch(context).catch(() => undefined);
    throw error;
  }
}

// The branch just made, while it has nothing its start does not.
async function deleteNewBranch(context: WorktreeCreationContext) {
  const { branch, mode, repositoryRoot } = context;
  const git = (args: string[]) =>
    runRuntimeGit(repositoryRoot, args, workspaceExecution(mode));
  const { stdout } = await git([
    "rev-list",
    "--max-count=1",
    `refs/heads/${branch}`,
    "--not",
    storyStartPoint(context),
  ]);
  if (!stdout.trim()) await git(["branch", "-D", branch]);
}

// The target's last commit: a checkout's uncommitted changes stay there.
function storyStartPoint({ targetBranch }: WorktreeCreationContext) {
  return targetBranch ? `refs/heads/${targetBranch}` : "HEAD";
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
