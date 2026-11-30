import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { commitTurn, inCloudSandbox, turnMessage } from "./cloud-commits.js";
import { StoryService } from "./service.js";
import {
  endedStatus,
  fakeApi,
  fakeHost,
  row,
  settle,
  sync,
} from "./stories-fakes.test.js";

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

// The server of a story's sandbox starts its story service before it knows
// which story it is for: both its turn's commit and where it merges back
// depend on that.
test("a story started by its own sandbox's server commits its turn, and never merges into its own branch", async () => {
  const root = await mkdtemp(join(tmpdir(), "blame-cloud-story-"));
  const worktree = join(root, "workspace");
  execFileSync("git", [
    "init",
    "--quiet",
    "--initial-branch=blame/story-s1",
    worktree,
  ]);
  git(worktree, "config", "user.email", "demo@example.com");
  git(worktree, "config", "user.name", "Demo");
  git(worktree, "commit", "--quiet", "--allow-empty", "-m", "first");
  const api = fakeApi([
    row("s1", "a", {
      title: "Greeting",
      runMode: "vercel-compose",
      targetBranch: "develop",
    }),
    row("s2", "a", { runMode: "vercel-compose" }),
  ]);
  const fake = fakeHost();
  const branch = git(worktree, "branch", "--show-current");
  let runner: string | undefined;
  const host = {
    ...fake.host,
    get runner() {
      return runner;
    },
    desktop: {
      ...fake.host.desktop,
      createStoryWorktree: async () => ({
        branch,
        // The branch checked out there: the story's own.
        targetBranch: branch,
        workspaceMode: "direct" as const,
        worktree,
      }),
    },
  };
  const stories = new StoryService(host as never, {
    ledgerFile: join(root, "stories.json"),
  });
  try {
    for (const [id, target] of [
      ["s1", "develop"],
      ["s2", null],
    ] as const) {
      runner = `cloud:${id}`;
      await sync(stories, [{ id: "a", path: worktree }]);
      await settle(() => api.stories.get(id)!.agentStatus === "Running");
      const started = api.stories.get(id)!;
      assert.equal(started.branch, branch);
      assert.equal(started.targetBranch ?? null, target);
      assert.equal(started.workspaceMode, "cloud-mirror");
      await writeFile(join(worktree, `${id}.ts`), "export {}\n");
      const session = started.engineSessionId as string;
      fake.live.delete(session);
      fake.statuses.set(
        session,
        endedStatus(session, [["t1", "completed", `Did ${id}.`]]),
      );
      stories.onActivity({ session, running: false });
      await settle(
        () => git(worktree, "log", "-1", "--format=%s") === `Did ${id}.`,
      );
    }
    assert.equal(git(worktree, "status", "--porcelain"), "");
  } finally {
    stories.stop();
    api.restore();
    await rm(root, { recursive: true, force: true });
  }
});
