// What a try does with a story's worktree that an earlier one left. Nothing
// here writes in a folder that is there, nor in what Git keeps of it. A
// worktree whose whole folder is gone gets one back: it is made apart, then
// put where there is none. So a check that was wrong, a command that the
// runtime VM runs late or twice, and what a killed one left running cost
// nothing.

import { posix } from "node:path";
import { runtimeEnvFile } from "../workspace-env.ts";
import { workspaceExecution, type WorkspaceMode } from "../workspace-mode.ts";
import { run } from "../workspace-runtime.ts";
import { runRuntimeGit } from "../workspace-runtime-git.ts";
import {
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
// some files, and its HEAD of some commits. GNU's `mv -nT` puts the folder
// in place only where there is none, all at once, but may not say that it
// did not. macOS has none: there, one put inside another is taken back out.
export const restoreScript = `set -e
unset GIT_INDEX_FILE
data=$1 folder=$2 files=$2.blame-restore.$$
test -s "$data/index"
mkdir "$files"
trap 'rm -rf "$files"' EXIT
git --git-dir="$data" --work-tree="$files" checkout-index --all --quiet
printf 'gitdir: %s\\n' "$data" > "$files/.git"
if mv -nT "$files" "$folder" 2>/dev/null; then
  test ! -e "$files"
  exit
fi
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
  const failed = await run("sh", ["-c", restoreScript, lock, data, worktree], {
    execution: workspaceExecution(mode),
  }).then(
    () => undefined,
    (error: unknown) => error,
  );
  // It also fails when another one that Blame stopped waiting for did it.
  const found = await findWorktree(input).catch(() => undefined);
  if (found?.state !== "ready")
    throw scriptError(
      `The story's worktree ${worktree} could not be restored.`,
      failed,
    );
}

// What Git keeps in a worktree while it is in the middle of something.
const underWayScript = `for name in rebase-merge rebase-apply sequencer \\
  MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD BISECT_LOG; do
  if test -e "$1/$name"; then echo "$name"; fi
done`;

/**
 * Whether a worktree its story did not record is as a new one would be: at
 * that commit, the project's current code, with no change and nothing under
 * way. If not, it stays as it is. Nothing brings it to that commit: Git's
 * fast-forward deletes a submodule's folder, with the work in it, when the
 * current code has something else there.
 */
export async function isAsNew(
  { mode, worktree }: StoryWorktree,
  commit: string,
) {
  const git = async (...args: string[]) => {
    const { stdout } = await runRuntimeGit(
      worktree,
      ["--no-optional-locks", "-c", "core.quotePath=true", ...args],
      workspaceExecution(mode),
      50 * 1024 * 1024,
    );
    return stdout.trim();
  };
  if ((await git("rev-parse", "HEAD")) !== commit) return false;
  const changes = await git(
    ...["status", "--porcelain", "--no-renames", "--untracked-files=all"],
    // Whatever the project says to ignore of them.
    "--ignore-submodules=none",
  );
  if (!changes.split(/\r?\n/).filter(Boolean).every(madeWithWorktree))
    return false;
  // Files Git was told not to look at: their changes are not in its status.
  // It skips those a sparse checkout leaves out, which are not there.
  const sparse = await git(
    ...["config", "--type=bool", "--default=false"],
    ...["--get", "core.sparseCheckout"],
  );
  const hidden = sparse === "true" ? /^[a-z] /mu : /^[a-zS] /mu;
  if (hidden.test(await git("ls-files", "-v"))) return false;
  const data = await git("rev-parse", "--absolute-git-dir");
  const failure = `What Git keeps of ${worktree} could not be read.`;
  return !(await script(underWayScript, { failure, mode, paths: [data] }));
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
