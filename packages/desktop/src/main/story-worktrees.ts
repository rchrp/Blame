// A story's worktree: made or reused where its first try put it
// (workspaces/story-place.ts), on its branch, from its target branch (the
// project folder itself in Direct mode), and Git's part of removing it.

import { mkdir, rmdir } from "node:fs/promises";
import { type RuntimeProfileId } from "@blame/preview-runtime";
import { isProjectFolder } from "./worktree-safety";
import { inspectWorktreeRemoval } from "./worktree-removal.ts";
import { excludeComponentPreviewFiles } from "./component-preview-exclude.ts";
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
  run,
  runtimeManagedPath,
} from "./workspace-runtime";
import {
  branchExists,
  ensureRuntimeGitSafeDirectory,
  runRuntimeGit,
  worktreeRegistered,
} from "./workspace-runtime-git.ts";
import { commandText } from "./workspaces/workspace-git-service";
import {
  assertNotBeingMade,
  clearAnswer,
  scriptError,
  storyPlace,
  storyWorktreeLock,
  type NotTaken,
  type StoryPlace,
} from "./workspaces/story-place.ts";
import {
  isAsNew,
  restoreStoryWorktree,
} from "./workspaces/story-worktree-repair.ts";
import {
  removingWorktrees,
  removedWorktrees,
  worktreeActivity,
  appendRunLogSection,
  appendTimingLog,
  commandErrorText,
} from "./worktree-work.ts";
import { serverLog as log } from "./server-log.ts";
import { invalidateSetupEnvironment } from "./setup-environment.ts";

export type CreateWorktreeInput = {
  // The branch the story recorded on an earlier run or try, if any.
  branch?: string | null;
  // Run in the project folder instead of a new worktree.
  direct?: boolean;
  // A worktree on this computer, never in the runtime VM (a host story).
  host?: boolean;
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
  const notTaken = new Map<string, NotTaken>();
  for (;;) {
    const context = await worktreeCreationContext(input, notTaken);
    if (removingWorktrees.has(context.worktree))
      throw new Error("The workspace is still being removed.");
    if (worktreeActivity.isClosed(context.worktree))
      worktreeActivity.open(context.worktree);
    const why = await worktreeActivity.run(context.worktree, async () => {
      await prepareWorktreeCreation(context);
      const why = await takeOrMakeWorktree(context);
      if (!why) await completeWorktreeCreation(context);
      return why;
    });
    if (!why) return worktreeResult(context);
    // It stays as it is, and the story gets another: never the same again.
    if (notTaken.get(context.worktree) === why)
      throw new Error(`The worktree ${context.worktree} cannot be used.`);
    notTaken.set(context.worktree, why);
  }
}

async function worktreeCreationContext(
  input: CreateWorktreeInput,
  notTaken: ReadonlyMap<string, NotTaken>,
): Promise<WorktreeCreationContext> {
  const mode: WorkspaceMode = input.host
    ? "host"
    : workspaceMode(input.runtimeProfile);
  const repositoryRoot = resolveRuntimePath(input.repositoryRoot);
  const { storyId } = input;
  const [place, targetBranch] = await Promise.all([
    storyPlace({ ...input, mode, repositoryRoot }, notTaken),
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

// Why the worktree found is not taken, when it is not: without a record, it
// is not as a new one; or it cannot be restored or read though Git works.
async function takeOrMakeWorktree(
  context: WorktreeCreationContext,
): Promise<NotTaken | undefined> {
  const { found, locked, mode, storyId, timings, unrecorded } = context;
  if (!found) {
    await addStoryWorktree(context);
    return;
  }
  const take = async () => {
    if (found.state === "no-folder")
      await timedWorktreeCreateStep(timings, "worktree restore", () =>
        restoreStoryWorktree(context, found.data),
      );
    if (!unrecorded) return true;
    return timedWorktreeCreateStep(timings, "unrecorded worktree", async () =>
      isAsNew(context, await startCommit(context)),
    );
  };
  const taken = await clearAnswer(take, async () => {
    await assertNotBeingMade(storyWorktreeLock(storyId), mode);
    await startCommit(context);
  });
  if (!taken) return taken === false ? "used" : "unreadable";
  if (!locked) await lockStoryWorktree(context);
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
  await runRuntimeGit(
    repositoryRoot,
    ["worktree", "lock", "--reason", storyWorktreeLock(storyId), worktree],
    workspaceExecution(mode),
  );
}

// Git fills a folder that is there when it is empty, but two of them may
// find it so at the same time, then mix their files, or remove the other's.
// Making it is what only one can do.
async function makeFolder({ mode, worktree }: WorktreeCreationContext) {
  if (runtimeManagedPath(worktree)) {
    const execution = workspaceExecution(mode);
    await run("mkdir", [worktree], { execution }).catch((error: unknown) => {
      throw scriptError(`The folder ${worktree} could not be made.`, error);
    });
    return;
  }
  await mkdir(worktree).catch((error: NodeJS.ErrnoException) => {
    throw error.code === "EEXIST"
      ? new Error(`There is already a folder in ${worktree}.`, { cause: error })
      : error;
  });
}

// Git may have removed it, or left it as it was. With anything in it, it stays.
async function removeEmptyFolder({ mode, worktree }: WorktreeCreationContext) {
  if (runtimeManagedPath(worktree))
    await run("rmdir", [worktree], { execution: workspaceExecution(mode) });
  else await rmdir(worktree);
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
    await makeFolder(context);
    await timedWorktreeCreateStep(timings, "git worktree add", () =>
      git(args).catch(async (error: unknown) => {
        await removeEmptyFolder(context).catch(() => undefined);
        throw error;
      }),
    );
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

// The target's last commit, when the story has none of its own: a
// checkout's uncommitted changes stay there.
function storyStartPoint({ from, targetBranch }: WorktreeCreationContext) {
  const branch = from ?? targetBranch;
  return branch ? `refs/heads/${branch}` : "HEAD";
}

async function completeWorktreeCreation(context: WorktreeCreationContext) {
  const { repositoryRoot, startedAt, timings, worktree } = context;
  // First: whatever fails next, the other ones are said.
  for (const other of context.others ?? [])
    await tellOtherWorktree(worktree, other);
  await timedWorktreeCreateStep(timings, "env sync", () =>
    prepareStoryEnvFiles(repositoryRoot, worktree),
  );
  // What runs leave (a preview's pnpm store) stays out of the story's diff.
  await excludeComponentPreviewFiles(worktree).catch((error: unknown) =>
    log.warn("Could not hide run leftovers from Git", {
      error: error instanceof Error ? error.message : String(error),
    }),
  );
  invalidateSetupEnvironment(worktree);
  removedWorktrees.delete(worktree);
  await appendWorktreeCreateTimings(worktree, timings, startedAt);
}

// In Blame's log, and first in the story's own.
async function tellOtherWorktree(worktree: string, other: string) {
  const text = `An earlier worktree of this story is not used. It stays as it was, in ${other}`;
  log.warn(`${text}. The story works in ${worktree}.`);
  await appendRunLogSection(worktree, text).catch(() => undefined);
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
