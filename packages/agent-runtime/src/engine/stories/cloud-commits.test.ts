import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { commitTurn, inCloudSandbox, turnMessage } from "./cloud-commits.js";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

test("each turn of a Cloud Sandbox story ends in a commit of what it changed", async () => {
  const worktree = await mkdtemp(join(tmpdir(), "blame-cloud-commit-"));
  try {
    git(worktree, "init", "--quiet", "--initial-branch=blame/story-US-001");
    git(worktree, "config", "user.email", "demo@example.com");
    git(worktree, "config", "user.name", "Demo");
    await writeFile(join(worktree, "index.ts"), "export const a = 1\n");
    git(worktree, "add", ".");
    git(worktree, "commit", "--quiet", "-m", "first");

    // Nothing changed: no commit.
    assert.deepEqual(await commitTurn(worktree, { turn: "t1" }), {
      committed: false,
    });
    await writeFile(join(worktree, "index.ts"), "export const a = 2\n");
    await writeFile(join(worktree, "added.ts"), "export {}\n");
    const done = await commitTurn(worktree, {
      turn: "t2",
      lastReply: "## Greeting\nThe page greets people by name.",
      story: { title: "Casual greeting" },
    });
    assert.deepEqual(done, { committed: true });
    assert.equal(git(worktree, "status", "--porcelain"), "");
    assert.equal(
      git(worktree, "log", "-1", "--format=%B"),
      "Greeting\n\nStory: Casual greeting",
    );
    assert.equal(git(worktree, "rev-list", "--count", "HEAD"), "2");
  } finally {
    await rm(worktree, { recursive: true, force: true });
  }
});

test("a turn's commit that cannot be made is told, never thrown", async () => {
  const lines: string[] = [];
  const done = await commitTurn(
    "/nonexistent/worktree",
    { turn: "t" },
    (line) => lines.push(line),
  );
  assert.deepEqual(done, { committed: false });
  assert.equal(lines.length, 1);
});

test("a turn's message is the agent's first line, else the story's", () => {
  assert.equal(turnMessage({}), "Agent turn");
  assert.equal(
    turnMessage({ story: { title: "Casual greeting" } }),
    "Work on Casual greeting",
  );
  assert.equal(turnMessage({ lastReply: `- ${"x".repeat(100)}` }).length, 72);
  assert.ok(inCloudSandbox("cloud:s1"));
  assert.ok(!inCloudSandbox("server:vps"));
  assert.ok(!inCloudSandbox(undefined));
});
