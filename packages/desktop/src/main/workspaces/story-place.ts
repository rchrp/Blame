// Where a try to start a story works. The first one names its branch and its
// worktree after the story's title; the next ones go on with them, whatever
// the title is by then. Two things say which they are:
// - what the story recorded, once a try got that far;
// - the lock Git keeps on each worktree of Blame from the moment it makes
//   it, which says whose it is: a try may stop before its story records it.
// The lock also keeps a story out of another one's worktree. Without a
// record, a worktree may be more than what a try left: its story may have
// been sent back from a computer that could not remove it. So it is taken
// only when it holds nothing, and starts again from the project's current
// code. One that cannot be used stays as it is, and the story gets another.

import { posix } from "node:path";
import { runtimeEnvFile } from "../workspace-env.ts";
import { workspaceExecution, type WorkspaceMode } from "../workspace-mode.ts";
import {
  pathExists,
  run,
  runtimeManagedPath,
  storyBranch,
  storyBranchStart,
  worktreePath,
} from "../workspace-runtime.ts";
import {
  branchExists,
  registeredWorktrees,
  runRuntimeGit,
  type RegisteredWorktree,
} from "../workspace-runtime-git.ts";
import { samePath } from "../worktree-safety.ts";
import { resolveStoryBranch } from "./story-branch-identity.ts";

export type StoryPlace = {
  branch: string;
  worktree: string;
  /**
   * What Git has there: a worktree that is ready, one whose folder is gone,
   * or one it did not finish filling. None when the worktree is to be made.
   */
  left?: "ready" | "no-folder" | "half-made";
  /** Nothing was done there: it starts from the project's current code. */
  unused?: boolean;
};

// The files of a whole project, listed.
const maxBuffer = 50 * 1024 * 1024;

/** Why Git keeps a story's worktree locked. Older ones do not say whose they are. */
export function storyWorktreeLock(storyId: string) {
  return `Managed by Blame for story ${storyId}`;
}

export async function storyPlace(input: {
  /** What the story recorded on an earlier try. */
  branch?: string | null;
  worktree?: string | null;
  mode: WorkspaceMode;
  repositoryRoot: string;
  storyId: string;
  storyReference: string;
  title: string;
}): Promise<StoryPlace> {
  const { mode, repositoryRoot, storyId } = input;
  const worktrees = await registeredWorktrees(repositoryRoot, mode);
  const lock = storyWorktreeLock(storyId);
  const locked = worktrees.filter((worktree) => worktree.lock === lock);
  if (locked.length && (await stillMaking(locked, mode)))
    throw new Error("Git is still making this story's worktree.");

  const git: PlaceGit = { mode, repositoryRoot, worktrees };
  const at = (path: string) =>
    worktrees.find((worktree) => samePath(worktree.path, path));
  const placeOf = (branch: string): StoryPlace => ({
    branch,
    worktree: worktreePath({ branch, mode, repositoryRoot }),
  });
  const ours = async (place: StoryPlace) => {
    const registered = at(place.worktree);
    return registered && !ofAnotherStory(registered, lock)
      ? registeredPlace(git, place, registered)
      : undefined;
  };

  const base = storyBranch(input.storyReference, input.title);
  const recorded = recordedPlace(input, base, placeOf);
  const taken = recorded && at(recorded.worktree);
  if (recorded) {
    const first = taken
      ? await ours(recorded)
      : (await onlyItsBranch(git, recorded)) && recorded;
    if (first) return first;
  }

  for (const { branch, path } of locked) {
    const place = branch && placeOf(branch);
    // Made for another run mode, its folder is somewhere else.
    if (!place || !samePath(place.worktree, path)) continue;
    // What cannot be read may hold something.
    const unused = await unusedPlace(git, place).catch(() => undefined);
    if (unused) return unused;
  }

  const place = placeOf(
    await resolveStoryBranch({
      base,
      // A worktree keeps its folder when its branch gets another name.
      exists: async (name) =>
        Boolean(at(placeOf(name).worktree)) ||
        branchExists(repositoryRoot, name, mode),
      recordedBranch: taken ? null : input.branch,
      storyId,
    }),
  );
  return (await ours(place)) ?? place;
}

/**
 * Whether Git is still making a worktree, whose lock its command names: in
 * the runtime VM, it goes on with a command Blame stopped waiting for.
 */
async function stillMaking(locked: RegisteredWorktree[], mode: WorkspaceMode) {
  const commands = await run("ps", ["-A", "-ww", "-o", "args="], {
    execution: workspaceExecution(mode),
    maxBuffer,
  }).then(
    ({ stdout }) => stdout,
    (error: unknown) => {
      // Elsewhere Blame waits for Git to end, and not every system has `ps`.
      if (locked.some(({ path }) => runtimeManagedPath(path))) throw error;
      return "";
    },
  );
  return locked.some(({ lock }) => lock && commands.includes(lock));
}

type PlaceGit = {
  mode: WorkspaceMode;
  repositoryRoot: string;
  worktrees: RegisteredWorktree[];
};

/**
 * The place the story recorded, when it can be one of this computer's: its
 * worktree is where the branch's is here, or the branch still has the
 * title's name. Direct records the project folder and its branch, and
 * another computer its own folders.
 */
function recordedPlace(
  input: {
    branch?: string | null;
    worktree?: string | null;
    storyReference: string;
  },
  base: string,
  placeOf: (branch: string) => StoryPlace,
) {
  const branch = input.branch ?? "";
  const start = storyBranchStart(input.storyReference);
  if (
    !branch.startsWith(start) ||
    !/^[\w-]+$/u.test(branch.slice(start.length))
  )
    return undefined;
  const place = placeOf(branch);
  return (input.worktree && samePath(input.worktree, place.worktree)) ||
    branch === base ||
    branch.startsWith(`${base}-`)
    ? place
    : undefined;
}

function ofAnotherStory({ lock }: RegisteredWorktree, own: string) {
  return Boolean(lock?.startsWith(storyWorktreeLock("")) && lock !== own);
}

/**
 * The place as Git has it; none when it cannot be worked in. Its story may
 * have worked there: nothing of it is removed.
 */
async function registeredPlace(
  git: PlaceGit,
  place: StoryPlace,
  registered: RegisteredWorktree,
): Promise<StoryPlace | undefined> {
  if (!(await pathExists(place.worktree)))
    // On no branch, the commit it was on may be nowhere else.
    return registered.branch === place.branch
      ? { ...place, left: "no-folder" }
      : undefined;
  return (await isWorktree(git, place)) &&
    !(await unfilled(filesOf(place.worktree, git.mode)))
    ? { ...place, left: "ready" }
    : undefined;
}

/**
 * Whether the place's folder is the worktree Git has there: it may have lost
 * its link to Git, or have been another project's since. Two projects whose
 * folders have the same name keep their worktrees in the same one.
 */
async function isWorktree(
  { mode, worktrees }: PlaceGit,
  { worktree }: StoryPlace,
) {
  const seen = await registeredWorktrees(worktree, mode).catch(() => []);
  return seen[0] !== undefined && seen[0].path === worktrees[0]?.path;
}

/** Whether all that is left of a place is its branch, to make its worktree on. */
async function onlyItsBranch(
  { mode, repositoryRoot, worktrees }: PlaceGit,
  { branch, worktree }: StoryPlace,
) {
  return (
    !worktrees.some((other) => other.branch === branch) &&
    (await branchExists(repositoryRoot, branch, mode)) &&
    !(await pathExists(worktree))
  );
}

/** A place whose worktree holds nothing, as a try that stopped early leaves it. */
async function unusedPlace(
  git: PlaceGit,
  place: StoryPlace,
): Promise<StoryPlace | undefined> {
  const { mode, repositoryRoot } = git;
  if (await hasOwnCommits(repositoryRoot, place.branch, mode)) return undefined;
  if (!(await pathExists(place.worktree)))
    return { ...place, left: "no-folder", unused: true };
  if (!(await isWorktree(git, place))) return undefined;
  const left = await emptyWorktree(place.worktree, mode);
  return left && { ...place, left, unused: true };
}

/** Whether a branch has commits that no other branch or tag has. */
export async function hasOwnCommits(
  repositoryRoot: string,
  branch: string,
  mode: WorkspaceMode,
) {
  const { stdout } = await runRuntimeGit(
    repositoryRoot,
    [
      "rev-list",
      "--max-count=1",
      `refs/heads/${branch}`,
      "--not",
      `--exclude=${branch}`,
      "--branches",
      "--tags",
      "--remotes",
    ],
    workspaceExecution(mode),
  );
  return Boolean(stdout.trim());
}

/** What a worktree that holds no one's changes is; none when it may hold some. */
async function emptyWorktree(
  worktree: string,
  mode: WorkspaceMode,
): Promise<"ready" | "half-made" | undefined> {
  const files = filesOf(worktree, mode);
  if (await unfilled(files)) {
    const [written, committed] = await Promise.all([
      files("ls-files", "-z", "--others"),
      files("ls-tree", "-r", "-z", "--name-only", "HEAD"),
    ]);
    const ofBranch = new Set(committed);
    return written.every((path) => ofBranch.has(path))
      ? "half-made"
      : undefined;
  }
  const changes = await files(
    "--no-optional-locks",
    "status",
    "--porcelain",
    "-z",
    "--no-renames",
    "--untracked-files=all",
  );
  return changes.every(madeWithWorktree) ? "ready" : undefined;
}

type Files = (...args: string[]) => Promise<string[]>;

/** What Git lists in a worktree, with `-z`. */
function filesOf(worktree: string, mode: WorkspaceMode): Files {
  return async (...args) => {
    const { stdout } = await runRuntimeGit(
      worktree,
      args,
      workspaceExecution(mode),
      maxBuffer,
    );
    return stdout.split("\0").filter(Boolean);
  };
}

/**
 * Whether Git did not finish filling a worktree. It writes the index last:
 * stopped before (Blame killed, the runtime VM lost), it leaves some of the
 * branch's files, all of them deleted as Git then sees it.
 */
async function unfilled(files: Files) {
  return (
    !(await files("ls-files", "-z")).length &&
    (await files("ls-tree", "-z", "--name-only", "HEAD")).length > 0
  );
}

/**
 * A file Blame adds as it makes a worktree: the project's env files, where
 * the worktree comes from and what making it took. An agent may have written
 * the rest of `.blame`.
 */
function madeWithWorktree(change: string) {
  if (!change.startsWith("?? ")) return false;
  const path = change.slice("?? ".length);
  return (
    path === ".blame/environment/source.json" ||
    path.startsWith(".blame/logs/") ||
    runtimeEnvFile(posix.basename(path))
  );
}
