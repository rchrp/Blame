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
// stopped is done again, and one that runs late finds nothing to do.
const repairScript = `set -e
unset GIT_INDEX_FILE
data=$1 folder=$2 linked=$3
there() { git --git-dir="$data" --work-tree="$files" "$@"; }
test -d "$data"
if test -e "$folder/.git"; then
  if test "$linked" != linked; then
    test "$(cat "$folder/.git")" = "gitdir: $data"
  fi
  if test -e "$data/index"; then exit 0; fi
  files=$folder
else
  test ! -e "$folder"
  rm -rf "$folder".blame-repair.*
  files=$folder.blame-repair.$$
  mkdir "$files"
fi
if test ! -e "$data/index"; then
  rm -f "$data/blame-index"
  export GIT_INDEX_FILE="$data/blame-index"
  there read-tree HEAD
fi
# It leaves a file that is already there as it is, and says so as a failure.
there checkout-index --all --quiet || true
missing=$(there ls-files --deleted)
test -z "$missing"
if test "$files" != "$folder"; then
  printf 'gitdir: %s\\n' "$data" > "$files/.git"
  test ! -e "$folder"
  mv "$files" "$folder"
fi
if test -n "\${GIT_INDEX_FILE:-}"; then
  rm -f "$data/index.lock"
  mv "$data/blame-index" "$data/index"
fi`;

/** Gives a worktree back its folder, its missing files or its index. */
export async function repairStoryWorktree(
  input: StoryWorktree,
  { data, linked }: Extract<FoundWorktree, { state: "broken" }>,
) {
  const { mode, storyId, worktree } = input;
  const lock = storyWorktreeLock(storyId);
  const locked = [{ lock, path: worktree }];
  await assertNotBeingMade(locked, mode, { filling: true });
  await run(
    "sh",
    ["-c", repairScript, lock, data, worktree, linked ? "linked" : ""],
    { execution: workspaceExecution(mode) },
  ).catch((error: unknown) => {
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
  if (await git("rev-list", "--max-count=1", "HEAD", "--not", commit))
    return false;
  const changes = await git(
    "--no-optional-locks",
    ...["-c", "core.quotePath=true"],
    ...["status", "--porcelain", "--no-renames", "--untracked-files=all"],
  );
  if (!changes.split(/\r?\n/).filter(Boolean).every(madeWithWorktree))
    return false;
  // Git refuses it rather than change a file that is not as in HEAD, or that
  // it does not have, an ignored one included.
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
