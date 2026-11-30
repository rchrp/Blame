// What protects a server's copy of a project from the pushes to it, and from
// what a killed Git leaves in it.
//
// A push replaces only what a push put there. Once something else moved a
// branch (an agent's commit), it only moves forward, whether a worktree is
// on it, left it (a detached HEAD, a rebase), or is gone. The branch's log
// says what moved it last. And Git itself refuses a push to a branch a
// worktree is on, rebases or bisects (`receive.denyCurrentBranch`).
// The app is told, so as not to try; the hook checks each push again: an
// older app's, or one that a commit came before.

import {
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, sep } from "node:path";

// What Blame writes in a project with no commit: an older server made one in
// a copy that had received nothing. It is nobody's work.
const firstCommit = "commit (initial): chore: initialize repository";

const updateHook = `#!/bin/sh
# Written by Blame (project-copy-guard.ts), at each sync. A push replaces only
# what a push put there: once something else moved a branch (an agent's
# commit), it only moves forward.
case "$1" in refs/heads/*) ;; *) exit 0 ;; esac
case "$2" in *[!0]*) ;; *) exit 0 ;; esac
case "$(git reflog -1 --format=%gs "$1" -- 2>/dev/null)" in
  push* | "${firstCommit}") exit 0 ;;
  "") case "$1" in refs/heads/blame/story-*) ;; *) exit 0 ;; esac ;;
esac
git merge-base --is-ancestor "$2" "$3" 2>/dev/null && exit 0
echo "This push would remove commits made on this server." >&2
exit 1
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
  const last = log?.trimEnd().split("\n").at(-1)?.split("\t")[1];
  // No log (Git drops old entries): a story's branch is its agent's.
  if (!last) return branch.startsWith("blame/story-");
  return !last.startsWith("push") && last !== firstCommit;
}

// Git holds these for a moment; Blame's own commands here end within minutes.
const staleLockMs = 10 * 60_000;

/**
 * Removes what a killed Git left in a copy: locks that nothing releases any
 * more (not its worktrees': those are their agents'), and a HEAD that a
 * power cut emptied, which says nothing in a copy.
 */
export function clearLeftovers(path: string, emptyHead: string) {
  const folder = join(path, ".git");
  if (!readText(join(folder, "HEAD"))?.trim())
    writeFileSync(join(folder, "HEAD"), emptyHead);
  for (const name of [...readdirSync(folder), ...refFiles(folder)]) {
    if (!name.endsWith(".lock")) continue;
    const lock = statSync(join(folder, name), { throwIfNoEntry: false });
    if (lock?.isFile() && Date.now() - lock.mtimeMs > staleLockMs)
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
    const log = readText(join(folder, "logs", name));
    const commit = log?.trimEnd().split("\n").at(-1)?.split(" ")[1];
    const fix = /^[0-9a-f]{40,64}$/.test(commit ?? "")
      ? `put its last commit back with: echo ${commit} > '${file}'`
      : `delete it with: rm '${file}'`;
    throw new Error(
      `A branch of this project is damaged on the server, after a crash or a full disk, and Git takes no push until it is repaired. On the server, ${fix}`,
    );
  }
}

/** The files of Git's references, from its folder. */
function refFiles(folder: string) {
  return readdirSync(join(folder, "refs"), { recursive: true }).map((name) =>
    join("refs", String(name)),
  );
}

function readText(file: string) {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}
