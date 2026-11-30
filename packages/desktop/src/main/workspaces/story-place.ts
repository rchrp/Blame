// Where a try to start a story works. The first one names its branch and its
// worktree after the story's title; the next ones go on with them, whatever
// the title is by then. Two things say which they are:
// - what the story recorded, once a try got that far;
// - the lock Git keeps on each worktree of Blame from the moment it makes
//   it, which says whose it is: a try may stop before its story records it.
// The lock also keeps a story out of another one's worktree. Without a
// record, a worktree may be more than what a try left: its story may have
// been sent back from a computer that could not remove it. So it is taken
// only as a new one would be (story-worktree-repair.ts).
//
// A worktree is used when it is whole, or when its whole folder is gone. Git
// writes a new one's index last, and removes everything when it cannot fill
// it: one with no index may still be Git's. Whatever cannot be used stays as
// it is, and the story gets another.
//
// Nothing here changes anything. A command that could not run says nothing
// of a worktree: the try fails, and the next one looks again. Only a clear
// answer gives a story another worktree than the one it recorded: it then
// starts from the branch it recorded, which has its commits, and each try
// says where the other one is until the story records the new one. Without a
// record, one that still cannot be read when Git works is left alone too.

import { existsSync } from "node:fs";
import { posix } from "node:path";
import { workspaceExecution, type WorkspaceMode } from "../workspace-mode.ts";
import {
  dirnameWorkspacePath,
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
import { ownStoryBranch, resolveStoryBranch } from "./story-branch-identity.ts";
import { commandText } from "./workspace-git-service.ts";

export type StoryPlace = {
  branch: string;
  worktree: string;
  /** The worktree Git has there; none when it is to be made. */
  found?: FoundWorktree;
  /** Git keeps it locked already. */
  locked?: boolean;
  /** Its story recorded nothing of it: it is taken only as a new one would be. */
  unrecorded?: boolean;
  /** The branch with the story's commits, when it is another one's. */
  from?: string;
  /** The story's worktrees that are not used. */
  others?: string[];
};

export type FoundWorktree =
  | { state: "ready" }
  /** Its whole folder is gone; `data` is where Git keeps the rest of it. */
  | { state: "no-folder"; data: string };

/** Why a worktree was not taken: only one without a record may be used. */
export type NotTaken = "used" | "unreadable";

// Each leaves a worktree behind: past these, something else is wrong.
const copies = ["-2", "-3", "-4"];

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
  /** The worktrees that this try did not take. */
  notTaken: ReadonlyMap<string, NotTaken> = new Map(),
): Promise<StoryPlace> {
  const { mode, repositoryRoot, storyId } = input;
  const worktrees = await registeredWorktrees(repositoryRoot, mode);
  const lock = storyWorktreeLock(storyId);
  const locked = worktrees.filter((worktree) => worktree.lock === lock);
  if (locked.length) await assertNotBeingMade(lock, mode);

  const placeOf = (branch: string): StoryPlace => ({
    branch,
    worktree: worktreePath({ branch, mode, repositoryRoot }),
  });
  const base = storyBranch(input.storyReference, input.title);
  const folder = dirnameWorkspacePath(placeOf(base).worktree);
  // Git has their real paths, and their folder may be behind a link.
  const real = worktrees.length > 1 ? await realFolder(folder, mode) : folder;
  const at = (path: string) =>
    worktrees.find(
      (worktree) =>
        samePath(worktree.path, path) ||
        samePath(worktree.path, `${real}${path.slice(folder.length)}`),
    );
  /** The place with the story's worktree that Git has there, if it can be used. */
  const ours = async (place: StoryPlace) => {
    const registered = at(place.worktree);
    if (!registered || ofAnotherStory(registered, lock)) return undefined;
    const { path } = registered;
    // The project's folder may have another case since: that of its
    // worktrees has not, and a disk may tell them apart. macOS never does
    // for how their accents are written.
    const renamed =
      samePath(path, place.worktree) &&
      !onWindowsItself(mode) &&
      !(
        process.platform === "darwin" &&
        !runtimeManagedPath(path) &&
        path.normalize() === place.worktree.normalize()
      );
    const worktree = renamed ? path : place.worktree;
    const found = await findWorktree({ mode, path, repositoryRoot, worktree });
    return (
      found && {
        ...place,
        found,
        locked: registered.lock !== undefined,
        worktree,
      }
    );
  };
  const gitWorks = () => registeredWorktrees(repositoryRoot, mode);
  /** Whether a branch is still to be made, or was by a try that then stopped. */
  const isNewFrom = async (from: string, branch: string) => {
    if (!(await branchExists(repositoryRoot, branch, mode))) return true;
    const { stdout } = await runRuntimeGit(
      repositoryRoot,
      ["rev-parse", `refs/heads/${from}`, `refs/heads/${branch}`],
      workspaceExecution(mode),
    );
    const [start, tip] = stdout.trim().split(/\r?\n/);
    return start === tip;
  };

  const others = new Set(locked.map(({ path }) => path));
  /** Those of the story's that are not used when this one is. */
  const othersThan = (path: string) =>
    [...others].filter((other) => !samePath(other, path));
  const recorded = recordedPlace(input, base, placeOf);
  const taken = recorded && at(recorded.worktree);
  const user =
    recorded && worktrees.find(({ branch }) => branch === recorded.branch);
  if (recorded && taken) {
    const look = () =>
      ours(recorded).catch((error: unknown) => {
        throw unusableError(taken.path, error);
      });
    const theirs = ofAnotherStory(taken, lock);
    let found = await look();
    if (!found && !theirs) {
      // It is left only once a second look agrees, with Git at work between.
      await gitWorks();
      found = await look();
    }
    if (found && !notTaken.has(found.worktree)) return found;
    if (!theirs) others.add(taken.path);
  } else if (recorded) {
    // All that may be left of it is its branch, to make its worktree on.
    // Another branch would start without its commits. Only the story's own
    // worktree may have it all the same: the one of another run mode.
    if (user && user.lock !== lock)
      throw new Error(
        `This story's branch, ${recorded.branch}, is checked out in ${user.path}. To start the story, check out another branch there. If that folder is gone, run "git worktree unlock" with its path, then "git worktree prune", in the project.`,
      );
    const free = await isFree(recorded.worktree, mode);
    if (!free) others.add(`${recorded.worktree} (branch ${recorded.branch})`);
    else if (
      !user &&
      (await branchExists(repositoryRoot, recorded.branch, mode))
    )
      return recorded;
  }
  // Another branch starts from the one the story recorded, unless it is that
  // of another story, whose worktree is in its place.
  const from =
    recorded &&
    !(taken && ofAnotherStory(taken, lock)) &&
    (await branchExists(repositoryRoot, recorded.branch, mode))
      ? recorded.branch
      : undefined;

  for (const { branch, path } of onWindowsItself(mode) ? [] : locked) {
    const place = branch && placeOf(branch);
    // Made for another run mode, its folder is somewhere else.
    if (!place || at(place.worktree)?.path !== path) continue;
    const found = await clearAnswer(() => ours(place), gitWorks);
    if (found && !notTaken.has(found.worktree))
      return { ...found, from, others: othersThan(path), unrecorded: true };
  }

  const own = ownStoryBranch(base, storyId);
  const named = await resolveStoryBranch({
    base,
    // A worktree keeps its folder when its branch gets another name.
    exists: async (name) =>
      Boolean(at(placeOf(name).worktree)) ||
      branchExists(repositoryRoot, name, mode),
    recordedBranch: taken ? null : input.branch,
    storyId,
  });
  const inTheWay: string[] = [];
  for (const branch of new Set([named, own, ...copies.map((n) => own + n)])) {
    const place = placeOf(branch);
    const there = at(place.worktree);
    if (there) {
      // Nothing says that one of that name has the story's commits.
      const found = !from && (await clearAnswer(() => ours(place), gitWorks));
      if (found && notTaken.get(found.worktree) !== "unreadable")
        return { ...found, others: othersThan(there.path) };
    } else if (
      (await isFree(place.worktree, mode)) &&
      !worktrees.some((other) => other.branch === branch) &&
      (!from || (await isNewFrom(from, branch)))
    )
      return { ...place, from, others: [...others] };
    inTheWay.push(place.worktree);
  }
  throw new Error(
    `This story cannot start: no worktree can be made or used in ${inTheWay.join(", ")}. They stay as they are: rename the story to start it in another one.`,
  );
}

// Without `ps`, Linux says it all the same. A system with neither says
// nothing: a worktree Git still fills has no index, and is never used. The
// runtime VM's agent only gives text: any process may have bytes that are
// not, in what it was run with.
export const commandsScript = `if test -d /proc/self; then
  commands=$(cat /proc/[0-9]*/cmdline 2>/dev/null |
    LC_ALL=C tr '\\000\\200-\\377' ' ') || exit
  # This one runs, at least.
  test -n "$commands" || exit
  printf '%s\\n' "$commands"
elif command -v ps > /dev/null; then ps -A -ww -o args=
fi`;

/**
 * Fails while Git still makes a worktree of the story, or a command of a try
 * still runs: they name its lock. In the runtime VM, they go on once Blame
 * stopped waiting for them.
 */
export async function assertNotBeingMade(lock: string, mode: WorkspaceMode) {
  if (onWindowsItself(mode)) return;
  const commands = await script(commandsScript, {
    failure: "What runs on this computer could not be listed.",
    mode,
  });
  if (commands.includes(lock))
    throw new Error(
      "Git is still making this story's worktree. If it never ends, stop it, or the Git hook it runs, to start the story.",
    );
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
 * What Git has of a registered worktree; none when it cannot be used: its
 * folder has no link to what Git needs, or has been another project's since,
 * or Git has no index of it. Two projects whose folders have the same name
 * keep their worktrees in the same one: once one of them is moved, nothing
 * says whose a folder is. It throws when it cannot tell.
 */
export async function findWorktree(input: {
  mode: WorkspaceMode;
  /** Its path as Git has it, when it is another one. */
  path?: string;
  repositoryRoot: string;
  worktree: string;
}): Promise<FoundWorktree | undefined> {
  const { mode, repositoryRoot, worktree, path = worktree } = input;
  // It has no `sh` to look with: as before, what Git has is used.
  if (onWindowsItself(mode)) return { state: "ready" };
  const link = await linkOf(worktree, mode);
  if (link === "no-link") return undefined;
  if (link === "no-folder") {
    const data = await worktreeData(repositoryRoot, path, mode);
    if (!(await isWhole(data, mode))) return undefined;
    // Its files come back from its index, which Git has to read.
    const read = await clearAnswer(
      async () => {
        const args = [`--git-dir=${data}`, "ls-files", "--", ".git"];
        await runRuntimeGit(repositoryRoot, args, workspaceExecution(mode));
        return true;
      },
      () => registeredWorktrees(repositoryRoot, mode),
    );
    return read ? { state: "no-folder", data } : undefined;
  }
  const { stdout } = await runRuntimeGit(
    worktree,
    // Its path in its repository: none, unless it is in another one.
    ["rev-parse", "--show-prefix", "--absolute-git-dir"],
    workspaceExecution(mode),
  );
  const [prefix, data = ""] = stdout.split(/\r?\n/);
  const [main] = await registeredWorktrees(repositoryRoot, mode);
  const [seen] = await registeredWorktrees(worktree, mode);
  if (prefix || !main || !seen) return undefined;
  if (
    seen.path !== main.path &&
    !(await sameFolder(seen.path, main.path, mode))
  )
    return undefined;
  return (await isWhole(data, mode)) ? { state: "ready" } : undefined;
}

// A project renamed by case only is the same on a disk that has none.
async function sameFolder(left: string, right: string, mode: WorkspaceMode) {
  const printed = await script('if test "$1" -ef "$2"; then echo same; fi', {
    failure: `The folders ${left} and ${right} could not be compared.`,
    mode,
    paths: [left, right],
  });
  return printed === "same";
}

// `test` also says no when it cannot look: a file is gone only when its
// folder, listed, has none of that name, and empty only once read. What Git
// needs, whatever else is there: the branch or commit it is on, and where
// its objects are. A power cut may leave a file empty, or of anything.
const lookingScript = `export LC_ALL=C
gone() {
  if test -e "$1" || test -L "$1"; then return 1; fi
  # Nothing is in a file.
  if test -f "\${1%/*}"; then return 0; fi
  if test ! -d "\${1%/*}/"; then
    gone "\${1%/*}"
    return
  fi
  # One that may only be gone through cannot be listed.
  if test ! -r "\${1%/*}/" && test -x "\${1%/*}/"; then return 0; fi
  names=$(ls -a "\${1%/*}/") || exit
  case "
$names
" in *"
\${1##*/}
"*) exit 1 ;; esac
}
empty() {
  size=$(wc -c < "$1") || exit
  test "$size" -eq 0
}
useless() {
  if gone "$1/HEAD"; then return 0; fi
  # Git may also make it a link to its branch.
  if test ! -L "$1/HEAD"; then
    head=$(sed -n -e '/^ref: refs\\//p' -e '/^[0-9a-f]\\{40\\}/p' "$1/HEAD") || exit
    if test -z "$head"; then return 0; fi
  fi
  common=.
  if ! gone "$1/commondir"; then common=$(cat "$1/commondir") || exit; fi
  case $common in /*) ;; *) common=$1/$common ;; esac
  gone "$common/objects"
}
`;

// A disk that is not there may come back, with the work that is on it.
export const linkScript = `${lookingScript}if test -L "$1" && test ! -e "$1"; then
  echo "It is a link to a place that is not there." >&2
  exit 1
elif gone "$1"; then echo no-folder
elif gone "$1/.git"; then echo no-link
else
  link=$1/.git
  if test ! -d "$link"; then
    link=$(sed -n 's/^gitdir: //p' "$link") || exit
    case $link in "" | /*) ;; *) link=$1/$link ;; esac
  fi
  if test -z "$link" || useless "$link"; then echo no-link
  else echo linked
  fi
fi`;

const links = ["no-folder", "no-link", "linked"] as const;

/** Whether a worktree's folder is there, with a link to what Git needs. */
async function linkOf(worktree: string, mode: WorkspaceMode) {
  const failure = `The folder ${worktree} could not be looked at.`;
  const printed = await script(linkScript, {
    failure,
    mode,
    paths: [worktree],
  });
  const link = links.find((link) => link === printed);
  if (!link) throw new Error(failure);
  return link;
}

async function isFree(path: string, mode: WorkspaceMode) {
  return onWindowsItself(mode)
    ? !existsSync(path)
    : (await linkOf(path, mode)) === "no-folder";
}

/** Whether what Git keeps of a worktree has all it needs, and an index. */
async function isWhole(data: string, mode: WorkspaceMode) {
  const text = `${lookingScript}if gone "$1/index" || empty "$1/index" || useless "$1"; then :
else echo whole
fi`;
  const failure = `What Git keeps in ${data} could not be read.`;
  return (await script(text, { failure, mode, paths: [data] })) === "whole";
}

/** A folder's real path; its own when it is not there. */
async function realFolder(folder: string, mode: WorkspaceMode) {
  if (onWindowsItself(mode)) return folder;
  const text = `${lookingScript}if gone "$1"; then :; else cd "$1" && pwd -P; fi`;
  const failure = `The folder ${folder} could not be looked at.`;
  return (await script(text, { failure, mode, paths: [folder] })) || folder;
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
    printf '%s\\n%s\\n' "\${file%/gitdir}" "$(cat "$file")"
  fi
done`;

/** Where Git keeps what it has of a worktree whose folder is gone. */
async function worktreeData(
  repositoryRoot: string,
  path: string,
  mode: WorkspaceMode,
) {
  const failure = `What Git keeps of ${path} could not be read.`;
  const listed = await script(dataScript, {
    cwd: repositoryRoot,
    failure,
    mode,
  });
  const lines = listed.split("\n");
  for (let index = 0; index < lines.length; index += 2) {
    const [data, link] = lines.slice(index, index + 2);
    if (data && link && samePath(posix.resolve(data, link), `${path}/.git`))
      return data;
  }
  throw new Error(failure);
}

/** What a script prints for some paths; it throws when it could not run. */
export async function script(
  text: string,
  {
    cwd,
    failure,
    mode,
    paths = [],
  }: { cwd?: string; failure: string; mode: WorkspaceMode; paths?: string[] },
) {
  const { stdout } = await run("sh", ["-c", text, "sh", ...paths], {
    cwd,
    execution: workspaceExecution(mode),
    maxBuffer: 50 * 1024 * 1024,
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

// It may hold work, and this may not last: only the person can leave it.
function unusableError(worktree: string, error: unknown) {
  const why = error instanceof Error ? error.message.trim() : "";
  return new Error(
    `This story's worktree, ${worktree}, cannot be used for now. ${why}\nIf this goes on, move that folder elsewhere: the story then starts from its commits, and its other changes stay in the folder you moved.`,
    { cause: error },
  );
}

// Its runtime VM has the worktrees of every other mode.
function onWindowsItself(mode: WorkspaceMode) {
  return process.platform === "win32" && mode !== "local-container";
}
