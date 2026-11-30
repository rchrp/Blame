// What a try does with a story's worktree that an earlier one left. Nothing
// here deletes, resets or replaces a file that may hold work, or what Git
// keeps of a worktree (its index may hold files that are nowhere else): a
// check that was wrong, or a command that the runtime VM runs late, must
// cost nothing. It repairs a worktree by adding what it lacks, and brings
// it to the project's current code only by a fast-forward.

import { posix } from "node:path";
import { runtimeEnvFile } from "../workspace-env.ts";
import { workspaceExecution, type WorkspaceMode } from "../workspace-mode.ts";
import { run } from "../workspace-runtime.ts";
import { runRuntimeGit } from "../workspace-runtime-git.ts";
import {
  assertNotBeingFilled,
  assertNotBeingMade,
  clearAnswer,
  findWorktree,
  scriptError,
  storyWorktreeLock,
  type FoundWorktree,
} from "./story-place.ts";

type StoryWorktree = {
  mode: WorkspaceMode;
  repositoryRoot: string;
  storyId: string;
  worktree: string;
};

// $0 is the story's lock, so that `ps` says whose worktree it repairs.
// Each part is done before what shows that it is: a folder has its link to
// Git once it has its files, and the index comes last. So a repair that is
// stopped is done again, and one that runs late finds nothing to do. Two may
// run at once (a command that takes long is run again in the runtime VM):
// each works on its own, then puts in place only what is not there yet.
export const repairScript = `set -e
unset GIT_INDEX_FILE
data=$1 folder=$2 files=$2
index=$data/blame-index.$$
there() { git --git-dir="$data" --work-tree="$files" "$@"; }
test -d "$data"
trap 'rm -f "$index" "$index.lock"
  if test "$files" != "$folder"; then rm -rf "$files"; fi' EXIT
# What a killed one left.
for old in "$folder".blame-repair.* "$data"/blame-index.*; do
  pid=\${old##*.blame-repair.}
  pid=\${pid##*/blame-index.}
  pid=\${pid%.lock}
  case $pid in "" | *[!0-9]*) continue ;; esac
  if ! kill -0 "$pid" 2>/dev/null; then rm -rf "$old"; fi
done
if test -e "$folder/.git"; then
  link=$(sed -n 's/^gitdir: //p' "$folder/.git")
  case $link in /*) ;; *) link=$folder/$link ;; esac
  # Another project's since: nothing is added to it, nor its link changed.
  test "$(cd "$link" && pwd -P)" = "$(cd "$data" && pwd -P)"
  if test -s "$data/index"; then exit 0; fi
else
  test ! -e "$folder"
  files=$folder.blame-repair.$$
  mkdir "$files"
fi
if test ! -s "$data/index"; then
  export GIT_INDEX_FILE="$index"
  there read-tree HEAD
fi
# It leaves a file that is already there as it is, and says so as a failure.
there checkout-index --all --quiet || true
if test "$files" = "$folder"; then
  # Git makes each file before it writes it: killed in between, it leaves an
  # empty one, which holds nothing. Only one still empty is written again, as
  # a missing one is: what a killed repair left may still run, and must not
  # replace what is written since.
  (
    export GIT_DIR="$data" GIT_WORK_TREE="$folder"
    cd "$folder" || exit
    find . -type f -size 0 -exec git --literal-pathspecs ls-files -z -- {} + |
      xargs -0 sh -c 'for file do test -s "$file" || rm -f -- "$file"; done
        git checkout-index --quiet -- "$@"' sh
  ) || true
fi
# A conflict's files are not written: their index says what they are.
missing=$(there ls-files --deleted)
conflicts=$(there ls-files --unmerged | cut -f 2-)
missing=$(printf '%s\\n' "$missing" | grep -vxF -e "$conflicts" || test $? -eq 1)
test -z "$missing"
if test "$files" != "$folder"; then
  printf 'gitdir: %s\\n' "$data" > "$files/.git"
  test ! -e "$folder"
  mv "$files" "$folder"
  # Made in the meantime, it now has this one in it.
  inside=$folder/\${files##*/}
  if test -e "$inside"; then
    rm -rf "$inside"
    exit 1
  fi
fi
if test ! -s "$data/index"; then
  rm -f "$data/index.lock" "$data/index"
  mv -n "$index" "$data/index"
fi`;

/** Gives a worktree back its folder, its missing files or its index. */
export async function repairStoryWorktree(
  input: StoryWorktree,
  { data }: Extract<FoundWorktree, { state: "broken" }>,
) {
  const { mode, storyId, worktree } = input;
  const lock = storyWorktreeLock(storyId);
  const locked = [{ lock, path: worktree }];
  await assertNotBeingMade(locked, mode);
  await assertNotBeingFilled(worktree, mode);
  await run("sh", ["-c", repairScript, lock, data, worktree], {
    execution: workspaceExecution(mode),
  }).catch((error: unknown) => {
    throw scriptError(
      `The story's worktree ${worktree} could not be repaired.`,
      error,
    );
  });
  // A command that takes long is run a second time in the runtime VM.
  await assertNotBeingMade(locked, mode);
  if ((await findWorktree(input))?.state !== "ready")
    throw new Error(`The story's worktree ${worktree} is not complete yet.`);
}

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
      // Nothing reads it: it names the lock, for `ps`.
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
  );
  if (!changes.split(/\r?\n/).filter(Boolean).every(madeWithWorktree))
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
    () => assertNotBeingMade([{ lock, path: worktree }], mode),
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
