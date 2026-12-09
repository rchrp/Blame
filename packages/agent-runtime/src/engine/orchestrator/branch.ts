// The epic's branch (docs/orchestrator.md, "The epic"): `epic/<slug>`,
// created from the epic's target branch (the project folder's current
// branch when the epic names none) without checking anything out, so the
// person's folder and its branch never move. Stories target it; Approve &
// Merge moves it where it is checked out nowhere.

import { mkdir, realpath, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

export type GitRun = (cwd: string, args: string[]) => Promise<string>;

/** A branch name's part for a title: lowercase words joined by dashes. */
export function epicSlug(title: string, epicId: string) {
  const slug = title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return slug || `epic-${epicId.slice(0, 8).toLowerCase()}`;
}

/** The project folder's current branch; refused when it is on none. */
export async function currentBranch(git: GitRun, root: string) {
  const branch = (
    await git(root, ["rev-parse", "--abbrev-ref", "HEAD"])
  ).trim();
  if (!branch || branch === "HEAD")
    throw new Error(
      "The project folder is on no branch (a detached HEAD): check out the branch the epic merges into.",
    );
  return branch;
}

async function branchExists(git: GitRun, root: string, branch: string) {
  try {
    await git(root, [
      "rev-parse",
      "--verify",
      "--quiet",
      `refs/heads/${branch}`,
    ]);
    return true;
  } catch {
    return false;
  }
}

/** A name for a new epic's branch that no branch and no other epic uses, and that git can make next to them. */
export async function newEpicBranch(
  git: GitRun,
  root: string,
  input: { title: string; epicId: string; taken: readonly string[] },
) {
  const existing = (
    await git(root, ["for-each-ref", "--format=%(refname:short)", "refs/heads"])
  )
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const names = [...existing, ...input.taken];
  // A branch named `epic` leaves no room for `epic/…` (and `epic/x/y` none
  // for `epic/x`): such a name is never written, since it could never be made.
  const prefix = names.includes("epic") ? "epic-" : "epic/";
  const base = `${prefix}${epicSlug(input.title, input.epicId)}`;
  for (let index = 1; ; index += 1) {
    const name = index === 1 ? base : `${base}-${index}`;
    if (!names.some((other) => refsCollide(name, other))) return name;
  }
}

/** Two branch names git cannot hold together: the same, or one a folder of the other. */
function refsCollide(left: string, right: string) {
  return (
    left === right ||
    left.startsWith(`${right}/`) ||
    right.startsWith(`${left}/`)
  );
}

/** Why a name cannot be the epic's branch, if it cannot. */
export function epicBranchProblem(branch: string, targetBranch: string) {
  if (branch === targetBranch)
    return `The epic's branch cannot be its target branch (${targetBranch}).`;
  if (!/^epic[/-][a-z0-9]+(?:-[a-z0-9]+)*$/.test(branch))
    return `${branch} is not a branch this host makes for an epic.`;
  return undefined;
}

/** Creates the branch from the target when it is missing (a quit cut its creation). */
export async function ensureBranch(
  git: GitRun,
  root: string,
  branch: string,
  targetBranch: string,
) {
  if (await branchExists(git, root, branch)) return;
  if (!(await branchExists(git, root, targetBranch)))
    throw new Error(
      `The epic's target branch ${targetBranch} does not exist in the project.`,
    );
  await git(root, ["branch", branch, targetBranch]);
}

/**
 * Whether the epic holds for its branch: there, nothing to hold; gone with
 * nothing merged into it, made again from the target; gone after stories
 * were merged into it, never made again (later stories would build
 * without that work), so the epic holds.
 */
export async function branchHeld(
  git: GitRun,
  root: string,
  input: { branch: string; targetBranch: string; merged: boolean },
) {
  if (await branchExists(git, root, input.branch)) return false;
  if (input.merged) return true;
  await ensureBranch(git, root, input.branch, input.targetBranch);
  return false;
}

/**
 * Where the orchestrator reads the epic's branch: a detached checkout of it
 * next to the project, under `.blame-worktrees/<project>/.epic/`. Detached,
 * so the branch stays checked out nowhere and Approve & Merge can move it.
 */
export function epicReadingPath(root: string, branch: string) {
  return join(
    dirname(root),
    ".blame-worktrees",
    basename(root),
    ".epic",
    branch.replace(/[^A-Za-z0-9._-]+/g, "-"),
  );
}

/**
 * The epic's branch as it is now, checked out for reading (made the first
 * time, moved to the branch's commit after a merge). The orchestrator never
 * edits, so a forced checkout loses nothing; files Git does not track (the
 * harness's journal) stay.
 */
export async function syncEpicReading(
  git: GitRun,
  root: string,
  branch: string,
) {
  const path = epicReadingPath(root, branch);
  const head = (await git(root, ["rev-parse", `refs/heads/${branch}`])).trim();
  // Only a checkout whose own top is this folder: in a stray folder, Git
  // would answer for whatever repository holds it.
  let current: string | undefined;
  try {
    const top = (await git(path, ["rev-parse", "--show-toplevel"])).trim();
    if ((await realpath(top)) === (await realpath(path)))
      current = (await git(path, ["rev-parse", "HEAD"])).trim();
  } catch {
    current = undefined;
  }
  if (current === undefined) {
    // A folder left by a removed worktree goes, its registration with it:
    // only this one (a host `worktree prune` would drop the VM's).
    await git(root, ["worktree", "remove", "--force", path]).catch(
      () => undefined,
    );
    await rm(path, { recursive: true, force: true });
    await mkdir(dirname(path), { recursive: true });
    // Forced: a registration whose folder someone deleted is taken over.
    await git(root, ["worktree", "add", "--force", "--detach", path, head]);
  } else if (current !== head)
    await git(path, ["checkout", "--detach", "--force", head]);
  return path;
}

/** The reading checkout, or none (it reads the project folder) when Git cannot make it. */
export async function epicReadingOrNone(
  git: GitRun | undefined,
  root: string,
  branch: string | undefined,
) {
  if (!git || !branch) return undefined;
  return syncEpicReading(git, root, branch).catch(() => undefined);
}
