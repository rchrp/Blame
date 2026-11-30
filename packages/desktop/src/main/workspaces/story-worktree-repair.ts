// What a try does with a story's worktree that an earlier one left. Nothing
// here writes in a folder that is there, but a fast-forward of one that
// holds nothing, which Git refuses rather than replace a file. A worktree
// whose whole folder is gone gets one back: it is made apart, then put where
// there is none. So a check that was wrong, a command that the runtime VM
// runs late or twice, and what a killed one left running cost nothing.

import { posix } from "node:path";
import { runtimeEnvFile } from "../workspace-env.ts";
import { workspaceExecution, type WorkspaceMode } from "../workspace-mode.ts";
import { run } from "../workspace-runtime.ts";
import { runRuntimeGit } from "../workspace-runtime-git.ts";
import {
  assertNotBeingMade,
  clearAnswer,
  findWorktree,
  script,
  scriptError,
  storyWorktreeLock,
} from "./story-place.ts";

type StoryWorktree = {
  mode: WorkspaceMode;
  repositoryRoot: string;
  storyId: string;
  worktree: string;
};

// $0 is the story's lock: the next try waits while this one runs. What Git
// keeps of the worktree is only read: its index may be all that is left of
// some files, and its HEAD of some commits. The folder is put in place with
// `mv -T`, which never puts it in one made in the meantime. macOS has none:
// there, it is taken back out.
export const restoreScript = `set -e
unset GIT_INDEX_FILE
data=$1 folder=$2 files=$2.blame-restore.$$
test -s "$data/index"
test ! -e "$folder"
test ! -L "$folder"
mkdir "$files"
trap 'rm -rf "$files"' EXIT
git --git-dir="$data" --work-tree="$files" checkout-index --all --quiet
printf 'gitdir: %s\\n' "$data" > "$files/.git"
if mv -T "$files" "$folder" 2>/dev/null; then exit; fi
test ! -e "$folder"
test ! -L "$folder"
mv "$files" "$folder"
inside=$folder/\${files##*/}
if test -e "$inside"; then
  rm -rf "$inside"
  exit 1
fi`;

/** Gives a worktree whose whole folder is gone its files back, from its index. */
export async function restoreStoryWorktree(input: StoryWorktree, data: string) {
  const { mode, storyId, worktree } = input;
  const lock = storyWorktreeLock(storyId);
  const failure = `The story's worktree ${worktree} could not be restored.`;
  await run("sh", ["-c", restoreScript, lock, data, worktree], {
    execution: workspaceExecution(mode),
  }).catch((error: unknown) => {
    throw scriptError(failure, error);
  });
  if ((await findWorktree(input))?.state !== "ready") throw new Error(failure);
}

// What Git keeps in a worktree while it is in the middle of something.
const underWayScript = `for name in rebase-merge rebase-apply sequencer \\
  MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD BISECT_LOG; do
  if test -e "$1/$name"; then echo "$name"; fi
done`;

/**
 * Takes a worktree its story did not record, to start from that commit as a
 * new one does. It holds nothing: no change, and no commit that the project's
 * current code does not have. If not, it stays as it is, and is not taken.
 */
export async function takeUnrecordedWorktree(
  { mode, storyId, worktree }: StoryWorktree,
  commit: string,
) {
  const lock = storyWorktreeLock(storyId);
  const git = async (...args: string[]) => {
    const { stdout } = await runRuntimeGit(
      worktree,
      // Nothing reads it: it names the lock, for the next try to wait.
      ["-c", `blame.making=${lock}`, ...args],
      workspaceExecution(mode),
      50 * 1024 * 1024,
    );
    return stdout.trim();
  };
  const changes = await git(
    "--no-optional-locks",
    ...["-c", "core.quotePath=true"],
    ...["status", "--porcelain", "--no-renames", "--untracked-files=all"],
    // Whatever the project says to ignore of them.
    "--ignore-submodules=none",
  );
  if (!changes.split(/\r?\n/).filter(Boolean).every(madeWithWorktree))
    return false;
  // Files Git was told not to look at: their changes are not in its status.
  if (/^[a-zS] /mu.test(await git("ls-files", "-v"))) return false;
  const data = await git("rev-parse", "--absolute-git-dir");
  const failure = `What Git keeps of ${worktree} could not be read.`;
  if (await script(underWayScript, { failure, mode, paths: [data] }))
    return false;
  // Git refuses it rather than change a file that is not as in HEAD, or that
  // it does not have, an ignored one included. With a commit of its own, it
  // is not at that one in the end.
  const moved = await clearAnswer(
    () =>
      git(
        ...["-c", "core.hooksPath=/dev/null", "-c", "merge.autoStash=false"],
        ...["merge", "--ff-only", "--no-overwrite-ignore"],
        ...["--no-verify-signatures", "--quiet", commit],
      ),
    () => assertNotBeingMade(lock, mode),
  );
  return moved !== undefined && (await git("rev-parse", "HEAD")) === commit;
}

/**
 * A file Blame adds as it makes a worktree: the project's env files, where
 * the worktree comes from and what making it took. An agent may have written
 * the rest of `.blame`.
 */
function madeWithWorktree(change: string) {
  if (!change.startsWith("?? ")) return false;
  // Git quotes a path with a space or anything but ASCII.
  const path = change.slice("?? ".length).replace(/^"|"$/gu, "");
  return (
    path === ".blame/environment/source.json" ||
    path.startsWith(".blame/logs/") ||
    runtimeEnvFile(posix.basename(path))
  );
}
