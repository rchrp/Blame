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
// answer gives a story another worktree than the one it recorded. Without a
// record, one that still cannot be read when Git works is left alone too.

import { readFile, stat } from "node:fs/promises";
import { join, posix, resolve } from "node:path";
import { workspaceExecution, type WorkspaceMode } from "../workspace-mode.ts";
import {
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
   * index. `data` is where Git keeps what it has of it.
   */
  | { state: "broken"; data: string };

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
        (await linkOf(recorded.worktree, mode)) === "no-folder" &&
        recorded;
    if (first) return first;
  }

  for (const { branch, path } of locked) {
    const place = branch && placeOf(branch);
    // Made for another run mode, its folder is somewhere else.
    if (!place || !samePath(place.worktree, path)) continue;
    if (held.has(place.worktree)) continue;
    const found = await clearAnswer(
      () => ours(place),
      () => registeredWorktrees(repositoryRoot, mode),
    );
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
 * waiting for.
 */
export async function assertNotBeingMade(
  locked: Pick<RegisteredWorktree, "lock" | "path">[],
  mode: WorkspaceMode,
) {
  const commands = await processes(
    "ps",
    ["-A", "-ww", "-o", "args="],
    locked,
    mode,
  );
  if (locked.some(({ lock }) => lock && commands.includes(lock)))
    throw new Error(beingMade);
}

// Killed on its own, Git leaves the command that fills a new worktree. It
// names none: only its environment says which one, and others may run.
const fillingScript = `all=$(ps -A -ww -o pid=,args=) || exit
printf '%s\\n' "$all" | while read -r pid args; do
  case $args in
    *"reset --hard --no-recurse-submodules"*) ;;
    *) continue ;;
  esac
  if test -d /proc/self; then
    tr '\\0' '\\n' 2>/dev/null < "/proc/$pid/environ" | grep -qxF -- "GIT_WORK_TREE=$1"
  else
    ps -E -ww -o command= -p "$pid" | grep -qF -- "GIT_WORK_TREE=$1"
  fi && echo "$pid"
done
exit 0`;

/** Fails while what Git left of a killed command still fills this worktree. */
export async function assertNotBeingFilled(path: string, mode: WorkspaceMode) {
  const script = ["-c", fillingScript, "sh", path];
  if ((await processes("sh", script, [{ path }], mode)).trim())
    throw new Error(beingMade);
}

const beingMade = "Git is still making this story's worktree.";

async function processes(
  command: string,
  args: string[],
  worktrees: Pick<RegisteredWorktree, "path">[],
  mode: WorkspaceMode,
) {
  try {
    const { stdout } = await run(command, args, {
      execution: workspaceExecution(mode),
      maxBuffer: 50 * 1024 * 1024,
    });
    return stdout;
  } catch (error) {
    // Elsewhere Blame waits for Git to end, and not every system has `ps`.
    if (worktrees.some(({ path }) => runtimeManagedPath(path))) throw error;
    return "";
  }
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
 * can be in: it has no link to Git that leads somewhere, or has been another
 * project's since. Two projects whose folders have the same name keep their
 * worktrees in the same one: once one of them is moved, nothing says whose
 * a folder is. It throws when it cannot tell.
 */
export async function findWorktree(input: {
  mode: WorkspaceMode;
  repositoryRoot: string;
  worktree: string;
}): Promise<FoundWorktree | undefined> {
  const { mode, repositoryRoot, worktree } = input;
  const worktrees = await registeredWorktrees(repositoryRoot, mode);
  const link = await linkOf(worktree, mode);
  if (link === "no-link") return undefined;
  // Windows itself has no `sh`, which repairs it.
  const repairable = !onWindowsItself(mode);
  if (link === "no-folder") {
    const registered = worktrees.find(({ path }) => samePath(path, worktree));
    return registered && repairable
      ? { state: "broken", data: await worktreeData(input, registered.path) }
      : undefined;
  }
  const { stdout } = await runRuntimeGit(
    worktree,
    // Its path in its repository: none, unless it is in another one.
    ["rev-parse", "--show-prefix", "--absolute-git-dir"],
    workspaceExecution(mode),
  );
  const [prefix, data = ""] = stdout.split(/\r?\n/);
  const [main] = await registeredWorktrees(worktree, mode);
  if (prefix || !main || main.path !== worktrees[0]?.path) return undefined;
  // Git writes a new worktree's index last, and never an empty file. Stopped
  // before (Blame killed, the runtime VM lost), it leaves some of its files,
  // all deleted as Git sees it.
  if (await hasIndex(data, worktree, mode)) return { state: "ready" };
  return repairable ? { state: "broken", data } : undefined;
}

async function hasIndex(data: string, worktree: string, mode: WorkspaceMode) {
  if (onWindowsItself(mode))
    return Boolean((await statOf(join(data, "index")))?.size);
  const printed = await script(
    'if test -s "$1/index"; then echo yes; fi',
    data,
    { failure: `What Git keeps of ${worktree} could not be read.`, mode },
  );
  return Boolean(printed);
}

// `test -e` also says no where it may not look: then nothing is told.
export const linkScript = `gone() {
  test ! -e "$1" || return 1
  up=$1
  while test ! -e "$up"; do up=$(dirname "$up"); done
  test ! -d "$up" || test -x "$up" || exit 1
}
if gone "$1"; then echo no-folder
elif gone "$1/.git"; then echo no-link
elif test -d "$1/.git"; then echo linked
else
  # A power cut leaves it empty, or full of anything.
  link=$(sed -n 's/^gitdir: //p' "$1/.git") || exit
  case $link in "" | /*) ;; *) link=$1/$link ;; esac
  if test -z "$link" || gone "$link"; then echo no-link; else echo linked; fi
fi`;

const links = ["no-folder", "no-link", "linked"] as const;

/** Whether a worktree's folder is there, with a link to Git that leads somewhere. */
async function linkOf(worktree: string, mode: WorkspaceMode) {
  if (onWindowsItself(mode)) return linkFromFiles(worktree);
  const failure = `The folder ${worktree} could not be looked at.`;
  const printed = await script(linkScript, worktree, { failure, mode });
  const link = links.find((link) => link === printed);
  if (!link) throw new Error(failure);
  return link;
}

/** What `linkScript` prints, read from the files themselves. */
export async function linkFromFiles(
  worktree: string,
): Promise<(typeof links)[number]> {
  if (!(await statOf(worktree))) return "no-folder";
  const file = join(worktree, ".git");
  const found = await statOf(file);
  if (!found) return "no-link";
  if (found.isDirectory()) return "linked";
  const link = /^gitdir: (.+)$/mu.exec(await readFile(file, "utf8"))?.[1];
  return link && (await statOf(resolve(worktree, link.trim())))
    ? "linked"
    : "no-link";
}

/** A file's details; none when it is not there. It throws when it cannot tell. */
async function statOf(path: string) {
  return stat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined;
    throw error;
  });
}

// Its runtime VM has the worktrees of every other mode.
function onWindowsItself(mode: WorkspaceMode) {
  return process.platform === "win32" && mode !== "local-container";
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

// Where Git keeps what it has of each worktree, and the path of each, which
// may be relative to it.
const dataScript = `set -e
common=$(git rev-parse --git-common-dir)
common=$(cd "$common" && pwd -P)
for file in "$common"/worktrees/*/gitdir; do
  if test -e "$file"; then
    printf '%s\\t%s\\n' "\${file%/gitdir}" "$(cat "$file")"
  fi
done`;

/** Where Git keeps what it has of a worktree whose folder may be gone. */
async function worktreeData(
  { mode, repositoryRoot }: { mode: WorkspaceMode; repositoryRoot: string },
  path: string,
) {
  const failure = `What Git keeps of ${path} could not be read.`;
  const listed = await script(dataScript, path, {
    cwd: repositoryRoot,
    failure,
    mode,
  });
  for (const line of listed.split("\n")) {
    const [data, link] = line.split("\t");
    if (data && link && samePath(posix.resolve(data, link), `${path}/.git`))
      return data;
  }
  throw new Error(failure);
}

/** What a script prints for a path; it throws when it could not run. */
async function script(
  text: string,
  path: string,
  {
    cwd,
    failure,
    mode,
  }: { cwd?: string; failure: string; mode: WorkspaceMode },
) {
  const { stdout } = await run("sh", ["-c", text, "sh", path], {
    cwd,
    execution: workspaceExecution(mode),
  }).catch((error: unknown) => {
    throw scriptError(failure, error);
  });
  return stdout.trim();
}

/** Says what failed, and what the script said, in place of the script. */
export function scriptError(message: string, error: unknown) {
  const why = commandText(error, "stderr").trim();
  return new Error(why ? `${message} ${why}` : message, { cause: error });
}
