// The checkout of the epic's branch the orchestrator reads, against a real
// Git repository: made once, moved after a merge, never in another repo.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, it } from "node:test";
import { epicReadingPath, syncEpicReading } from "./branch.js";

const run = promisify(execFile);
const git = async (cwd: string, args: string[]) =>
  (
    await run("git", args, {
      cwd,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "t",
        GIT_AUTHOR_EMAIL: "t@t",
        GIT_COMMITTER_NAME: "t",
        GIT_COMMITTER_EMAIL: "t@t",
      },
    })
  ).stdout;

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function project() {
  const parent = await mkdtemp(join(tmpdir(), "epic-reading-"));
  cleanups.push(() => rm(parent, { recursive: true, force: true }));
  const root = join(parent, "shop");
  await mkdir(root);
  await git(root, ["init", "-q", "-b", "main"]);
  await writeFile(join(root, "README.md"), "starter\n");
  await git(root, ["add", "."]);
  await git(root, ["commit", "-qm", "start"]);
  await git(root, ["branch", "epic/pay"]);
  return { parent, root };
}

describe("the epic's checkout for reading", () => {
  it("is made beside the project, detached, and follows the branch after a merge", async () => {
    const { parent, root } = await project();
    const path = await syncEpicReading(git, root, "epic/pay");
    assert.equal(
      path,
      join(parent, ".blame-worktrees", "shop", ".epic", "epic-pay"),
    );
    assert.equal(await readFile(join(path, "README.md"), "utf8"), "starter\n");
    // Detached: the branch stays checked out nowhere, so it can still move.
    assert.equal(
      (await git(path, ["rev-parse", "--abbrev-ref", "HEAD"])).trim(),
      "HEAD",
    );

    // A story merged: the branch moves where nothing has it checked out.
    const story = join(parent, "story");
    await git(root, ["worktree", "add", "-q", story, "epic/pay"]);
    await writeFile(join(story, "pay.rs"), "fn pay() {}\n");
    await git(story, ["add", "."]);
    await git(story, ["commit", "-qm", "pay"]);
    await git(root, ["worktree", "remove", story]);

    // The harness's journal is no part of the branch and stays.
    await mkdir(join(path, ".blame"), { recursive: true });
    await writeFile(join(path, ".blame", "journal"), "kept\n");
    assert.equal(await syncEpicReading(git, root, "epic/pay"), path);
    assert.equal(await readFile(join(path, "pay.rs"), "utf8"), "fn pay() {}\n");
    assert.equal(
      await readFile(join(path, ".blame", "journal"), "utf8"),
      "kept\n",
    );
  });

  it("makes the checkout again when its folder was deleted by hand", async () => {
    const { root } = await project();
    const path = await syncEpicReading(git, root, "epic/pay");
    await rm(path, { recursive: true, force: true });
    assert.equal(await syncEpicReading(git, root, "epic/pay"), path);
    assert.equal(await readFile(join(path, "README.md"), "utf8"), "starter\n");
  });

  it("makes the checkout again over a stray folder, never acting on the repository around it", async () => {
    const { root } = await project();
    const path = epicReadingPath(root, "epic/pay");
    // A folder that is no checkout: Git would answer for a repository above.
    await mkdir(path, { recursive: true });
    await writeFile(join(path, "stray.txt"), "x\n");
    await syncEpicReading(git, root, "epic/pay");
    assert.equal(await readFile(join(path, "README.md"), "utf8"), "starter\n");
    assert.equal((await git(root, ["status", "--porcelain"])).trim(), "");
    assert.equal(
      (await git(root, ["rev-parse", "--abbrev-ref", "HEAD"])).trim(),
      "main",
    );
  });
});
