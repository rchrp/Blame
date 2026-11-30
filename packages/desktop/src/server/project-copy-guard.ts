// What protects a server's copy of a project from the pushes to it, and from
// what a killed Git leaves in it.
//
// A push replaces only what a push put there. Once something else moved a
// branch (an agent's commit), it only moves forward, whether a worktree is
// on it, left it (a detached HEAD, a rebase), or is gone. The branch's log
// says what moved it last. And Git itself refuses a push to a branch a
// worktree is on, rebases or bisects (`receive.denyCurrentBranch`).
// The app is told, so as not to try; the hook checks each push again: an
// older app's, or one that a commit came before. What installs a project's
// own hooks in a worktree (husky) sets `core.hooksPath` for the copy too,
// which keeps its own (`keepOwnHooks` in project-mirrors.ts).

import {
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, sep } from "node:path";

// What Blame writes in a project with no commit: an older server made one in
// a copy that had received nothing. It is nobody's work.
const firstCommit = "commit (initial): chore: initialize repository";

/** A story's branch, which its agent works on. */
export const ofStory = (branch: string) => branch.startsWith("blame/story-");

const updateHook = `#!/bin/sh
# Written by Blame (project-copy-guard.ts), at each sync. A push replaces only
# what a push put there: once something else moved a branch (an agent's
# commit), it only moves forward. A worktree may have come on it since Git
# looked: last, as close as can be to when Git moves it.
case "$1" in refs/heads/*) ;; *) exit 0 ;; esac
case "$2" in *[!0]*) ;; *) exit 0 ;; esac
case "$(git reflog -1 --format='> %gs' "$1" -- 2>/dev/null)" in
  "> push"* | "> ${firstCommit}") pushed=1 ;;
  "") case "$1" in refs/heads/blame/story-*) pushed= ;; *) pushed=1 ;; esac ;;
  *) pushed= ;;
esac
if [ -z "$pushed" ] && ! git merge-base --is-ancestor "$2" "$3" 2>/dev/null; then
  echo "This push would remove commits made on this server." >&2
  exit 1
fi
if grep -qxF -- "ref: $1" "$GIT_DIR"/worktrees/*/HEAD 2>/dev/null; then
  echo "A worktree on this server is on this branch." >&2
  exit 1
fi
exit 0
`;

export function writeUpdateHook(path: string) {
  const folder = join(path, ".git", "hooks");
  const file = join(folder, "update");
  mkdirSync(folder, { recursive: true });
  if (readText(file) !== updateHook) writeFileSync(file, updateHook);
  chmodSync(file, 0o755);
}

/** Whether something else than a push moved the branch last, as the hook sees it. */
export function movedThere(path: string, branch: string) {
  const log = readText(join(path, ".git", "logs", "refs", "heads", branch));
  const entry = log?.trimEnd().split("\n").at(-1);
  // No entry: a story's branch is its agent's.
  if (!entry) return ofStory(branch);
  // One with nothing said (`git update-ref`) is not a push's.
  const move = entry.split("\t")[1] ?? "";
  return !move.startsWith("push") && move !== firstCommit;
}

/**
 * The folders of the worktrees that rebase or bisect a branch, which Git
 * counts as being on it: taken from them, what they do could not end.
 */
export function busyThere(path: string) {
  const folders = new Map<string, string>();
  const worktrees = join(path, ".git", "worktrees");
  for (const name of readNames(worktrees)) {
    const said = (file: string) =>
      readText(join(worktrees, name, file))?.trim();
    const branch =
      said("rebase-merge/head-name") ??
      said("rebase-apply/head-name") ??
      (said("BISECT_LOG") && said("BISECT_START"));
    if (branch)
      folders.set(
        branch.replace(/^refs\/heads\//, ""),
        dirname(said("gitdir") ?? ""),
      );
  }
  return folders;
}

// Git holds these for a moment; a push, for as long as it may take. HEAD's
// is only taken by Blame's own commands, which end within a minute.
const staleLockMs = (name: string) => (name === "HEAD.lock" ? 2 : 10) * 60_000;

/**
 * Removes what a killed Git left in a copy: locks that nothing releases any
 * more (not its worktrees': those are their agents'), and a HEAD that a
 * power cut damaged, which says nothing in a copy.
 */
export function clearLeftovers(path: string, emptyHead: string) {
  const folder = join(path, ".git");
  if (!/^(ref: |[0-9a-f]{40})/.test(readText(join(folder, "HEAD")) ?? ""))
    writeFileSync(join(folder, "HEAD"), emptyHead);
  for (const name of [...readdirSync(folder), ...refFiles(folder)]) {
    if (!name.endsWith(".lock") && name !== "packed-refs.new") continue;
    const lock = statSync(join(folder, name), { throwIfNoEntry: false });
    if (lock?.isFile() && Date.now() - lock.mtimeMs > staleLockMs(name))
      rmSync(join(folder, name), { force: true });
  }
}

/**
 * Fails, with what to do, on a branch whose file Git cannot read (a crash, a
 * full disk): Git then refuses the pushes of every branch.
 */
export function assertBranchesReadable(path: string) {
  const folder = join(path, ".git");
  // Only files in that folder: it is a file itself where Git keeps them all
  // in tables.
  const heads = join("refs", "heads") + sep;
  for (const name of refFiles(folder)) {
    const file = join(folder, name);
    if (!name.startsWith(heads) || name.endsWith(".lock")) continue;
    if (!statSync(file, { throwIfNoEntry: false })?.isFile()) continue;
    const text = readText(file);
    if (text === undefined || /^([0-9a-f]{40,64}|ref: .+)\s*$/.test(text))
      continue;
    throw new Error(
      `A branch of this project is damaged on the server, after a crash or a full disk, and Git takes no push until it is repaired. On the server, ${repair(path, name.slice(heads.length))}`,
    );
  }
}

/**
 * How to repair a branch whose file is damaged. Its log says where it was,
 * and so do those of the worktrees on it: a crash may have cut any of them.
 * An agent's commits are never put at stake: unless they all say the same,
 * the person chooses.
 */
function repair(path: string, branch: string) {
  const folder = join(path, ".git");
  const file = join(folder, "refs", "heads", branch);
  const logs = [join(folder, "logs", "refs", "heads", branch)];
  for (const name of readNames(join(folder, "worktrees"))) {
    const worktree = join(folder, "worktrees", name);
    const on = readText(join(worktree, "HEAD"))?.trim();
    if (on === `ref: refs/heads/${branch}`)
      logs.push(join(worktree, "logs", "HEAD"));
  }
  const commits = new Set(logs.map(lastLogged));
  const [commit] = commits;
  // One log alone may have lost its end. That only matters for an agent's.
  const agents = ofStory(branch) || movedThere(path, branch);
  if (commits.size === 1 && commit && (logs.length > 1 || !agents))
    return `put its last commit back with: echo ${commit} > ${quoted(file)}`;
  // Sent again by the next sync, as nobody else's.
  if (logs.length === 1 && !agents) return `delete it with: rm ${quoted(file)}`;
  return `write its last commit in ${file}. The last lines of these files say which it was: ${logs.join(" and ")}. Delete nothing: an agent's commits may be on that branch.`;
}

/** The commit a log ends with; none when its end was cut. */
function lastLogged(log: string) {
  const text = readText(log);
  const entry = text?.endsWith("\n") && text.trimEnd().split("\n").at(-1);
  return entry
    ? /^[0-9a-f]{40,64} ([0-9a-f]{40,64}) [^\0]+$/.exec(entry)?.[1]
    : undefined;
}

/** A path, as the person pastes it in a shell. */
export function quoted(path: string) {
  return `'${path.replaceAll("'", `'\\''`)}'`;
}

/** The files of Git's references, from its folder. */
function refFiles(folder: string) {
  return readdirSync(join(folder, "refs"), { recursive: true }).map((name) =>
    join("refs", String(name)),
  );
}

function readNames(folder: string) {
  try {
    return readdirSync(folder);
  } catch {
    return [];
  }
}

function readText(file: string) {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}
