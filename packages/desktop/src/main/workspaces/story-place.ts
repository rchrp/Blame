// Where a try to start a story works. The first one names its branch and its
// worktree after the story's title; the next ones go on with them, whatever
// the title is by then. Two things say which they are:
// - what the story recorded, once a try got that far;
// - the lock Git keeps on each worktree of Blame from the moment it makes
//   it, which says whose it is: a try may stop before its story records it.
// The lock also keeps a story out of another one's worktree. Without a
// record, a worktree may be more than what a try left: its story may have
// been sent back from a computer that could not remove it. So it is taken
// only when it holds nothing (story-worktree-repair.ts). One that cannot be
// used stays as it is, and the story gets another.
//
// Nothing here changes anything. A command that could not run says nothing
// of a worktree: the try fails, and the next one looks again. Only a clear
// answer gives a story another worktree than its own.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { workspaceExecution, type WorkspaceMode } from "../workspace-mode.ts";
import {
  joinWorkspacePath,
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
import { commandText } from "./workspace-git-service.ts";

export type StoryPlace = {
  branch: string;
  worktree: string;
  /** The worktree Git has there; none when it is to be made. */
  found?: FoundWorktree;
  /** Its story recorded nothing of it: it is taken only if it holds nothing. */
  unrecorded?: boolean;
};

export type FoundWorktree =
  | { state: "ready" }
  /**
   * Its folder is gone, or Git did not finish filling it and wrote no
   * index. `data` is what Git keeps of it; `linked`, whether its folder is
   * there and leads to it.
   */
  | { state: "broken"; data: string; linked: boolean };

/** Why Git keeps a story's worktree locked. Older ones do not say whose they are. */
export function storyWorktreeLock(storyId: string) {
  return `Managed by Blame for story ${storyId}`;
}

export async function storyPlace(
  input: {
    /** What the story recorded on an earlier try. */
    branch?: string | null;
    worktree?: string | null;
    mode: WorkspaceMode;
    repositoryRoot: string;
    storyId: string;
    storyReference: string;
    title: string;
  },
  /** Worktrees without a record that were found to hold something. */
  held: ReadonlySet<string> = new Set(),
): Promise<StoryPlace> {
  const { mode, repositoryRoot, storyId } = input;
  const worktrees = await registeredWorktrees(repositoryRoot, mode);
  const lock = storyWorktreeLock(storyId);
  const locked = worktrees.filter((worktree) => worktree.lock === lock);
  if (locked.length) await assertNotBeingMade(locked, mode);

  const at = (path: string) =>
    worktrees.find((worktree) => samePath(worktree.path, path));
  const placeOf = (branch: string): StoryPlace => ({
    branch,
    worktree: worktreePath({ branch, mode, repositoryRoot }),
  });
  /** The place with the story's worktree that Git has there, if it can be used. */
  const ours = async (place: StoryPlace) => {
    const registered = at(place.worktree);
    if (!registered || ofAnotherStory(registered, lock)) return undefined;
    const found = await findWorktree({ ...place, mode, repositoryRoot });
    return found && { ...place, found };
  };

  const base = storyBranch(input.storyReference, input.title);
  const recorded = recordedPlace(input, base, placeOf);
  const taken = recorded && at(recorded.worktree);
  if (recorded) {
    const first = taken
      ? await ours(recorded)
      : // All that is left of it is its branch, to make its worktree on.
        !worktrees.some(({ branch }) => branch === recorded.branch) &&
        (await branchExists(repositoryRoot, recorded.branch, mode)) &&
        !(await pathExists(recorded.worktree)) &&
        recorded;
    if (first) return first;
  }

  for (const { branch, path } of locked) {
    const place = branch && placeOf(branch);
    // Made for another run mode, its folder is somewhere else.
    if (!place || !samePath(place.worktree, path)) continue;
    const found = held.has(place.worktree) ? undefined : await ours(place);
    if (found) return { ...found, unrecorded: true };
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
 * Fails while Git still makes one of these worktrees: its command names
 * their lock. In the runtime VM, it goes on with a command Blame stopped
 * waiting for. Killed on its own, it leaves the command that fills a new
 * worktree, which names none: `filling` waits for any.
 */
export async function assertNotBeingMade(
  locked: Pick<RegisteredWorktree, "lock" | "path">[],
  mode: WorkspaceMode,
  { filling = false } = {},
) {
  const commands = await run("ps", ["-A", "-ww", "-o", "args="], {
    execution: workspaceExecution(mode),
    maxBuffer: 50 * 1024 * 1024,
  }).then(
    ({ stdout }) => stdout,
    (error: unknown) => {
      // Elsewhere Blame waits for Git to end, and not every system has `ps`.
      if (locked.some(({ path }) => runtimeManagedPath(path))) throw error;
      return "";
    },
  );
  if (
    locked.some(({ lock }) => lock && commands.includes(lock)) ||
    (filling && commands.includes("reset --hard --no-recurse-submodules"))
  )
    throw new Error("Git is still making this story's worktree.");
}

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
 * What Git has of a registered worktree; none when its folder is not one it
 * can be in: its link to Git is gone or leads nowhere, or it has been
 * another project's since. Two projects whose folders have the same name
 * keep their worktrees in the same one.
 */
export async function findWorktree(input: {
  mode: WorkspaceMode;
  repositoryRoot: string;
  worktree: string;
}): Promise<FoundWorktree | undefined> {
  const { mode, repositoryRoot, worktree } = input;
  const worktrees = await registeredWorktrees(repositoryRoot, mode);
  // Not there, or not looked at: a repair looks again before it does anything.
  if (!(await pathExists(worktree))) {
    const registered = worktrees.find(({ path }) => samePath(path, worktree));
    const data = registered && (await worktreeData(input, registered.path));
    return data ? { state: "broken", data, linked: false } : undefined;
  }
  if (!(await pathExists(joinWorkspacePath(worktree, ".git"))))
    return undefined;
  const seen = await clearAnswer(
    async () => {
      const { stdout } = await runRuntimeGit(
        worktree,
        // Its path in its repository: none, unless it is in another one.
        ["rev-parse", "--show-prefix", "--absolute-git-dir"],
        workspaceExecution(mode),
      );
      const [prefix = "", data = ""] = stdout.split(/\r?\n/);
      const [main] = await registeredWorktrees(worktree, mode);
      return { data, main: main?.path, prefix };
    },
    () => registeredWorktrees(repositoryRoot, mode),
  );
  if (!seen?.data || seen.prefix || seen.main !== worktrees[0]?.path)
    return undefined;
  return (await hasIndex(seen.data, mode))
    ? { state: "ready" }
    : { state: "broken", data: seen.data, linked: true };
}

/**
 * What a command answers; nothing when it says no. It may also fail because
 * it could not run: it says no when it fails twice, and what always works
 * (it throws otherwise) works in between.
 */
export async function clearAnswer<T>(
  ask: () => Promise<T>,
  works: () => Promise<unknown>,
): Promise<T | undefined> {
  try {
    return await ask();
  } catch {
    await works();
    return ask().catch(() => undefined);
  }
}

// What it prints is found by its path, as Git wrote it.
const dataScript = `set -e
common=$(git rev-parse --git-common-dir)
common=$(cd "$common" && pwd -P)
find "$common/worktrees" -maxdepth 2 -name gitdir -exec grep -lxF -- "$1/.git" {} ';'`;

/** Where Git keeps what it has of a worktree whose folder is gone. */
async function worktreeData(
  { mode, repositoryRoot }: { mode: WorkspaceMode; repositoryRoot: string },
  path: string,
) {
  const { stdout } = await run("sh", ["-c", dataScript, "sh", path], {
    cwd: repositoryRoot,
    execution: workspaceExecution(mode),
  }).catch((error: unknown) => {
    throw scriptError(`What Git keeps of ${path} could not be read.`, error);
  });
  return stdout
    .trim()
    .split("\n")[0]
    ?.replace(/\/gitdir$/u, "");
}

/** Says what failed, and what the script said, in place of the script. */
export function scriptError(message: string, error: unknown) {
  const why = commandText(error, "stderr").trim();
  return new Error(why ? `${message} ${why}` : message, { cause: error });
}

// Git writes a new worktree's index last. Stopped before (Blame killed, the
// runtime VM lost), it leaves some of its files, all deleted as Git sees it.
async function hasIndex(data: string, mode: WorkspaceMode) {
  if (mode !== "local-container") return existsSync(join(data, "index"));
  const { stdout } = await run("ls", ["-A", data], {
    execution: workspaceExecution(mode),
  });
  return stdout.split(/\r?\n/).includes("index");
}
