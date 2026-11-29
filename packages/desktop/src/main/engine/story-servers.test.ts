import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { StoryServers } from "./story-servers.ts";

// Which machine a call is about, with one server the person added: a story,
// its session, its worktree, a log stream it opened; the rest stays here.
test("each call goes to the machine that has its story, session or worktree", async () => {
  const directory = await mkdtemp(join(tmpdir(), "blame-story-servers-"));
  // No real SSH: the link fails and tries again, which routing never waits for.
  const bin = join(directory, "bin");
  await writeFile(
    join(directory, "servers.json"),
    JSON.stringify({ servers: [{ host: "vps", id: "abcdefghijkl" }] }),
  );
  await import("node:fs/promises").then(({ mkdir }) => mkdir(bin));
  await writeFile(join(bin, "ssh"), "#!/bin/sh\nexit 255\n");
  await chmod(join(bin, "ssh"), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  const servers = new StoryServers({
    file: join(directory, "servers.json"),
    clientVersion: "test",
    desktop: {},
    windowsConnection: () => undefined,
    localApi: () => undefined,
    localWorkspace: async () => undefined,
    localCall: async () => undefined,
    windowSyncs: () => [],
    route: () => undefined,
    changed: () => undefined,
    log: () => undefined,
  }).start();
  try {
    const runner = "server:abcdefghijkl";
    assert.deepEqual(
      servers.list().map(({ runnerId, host }) => ({ runnerId, host })),
      [{ runnerId: runner, host: "vps" }],
    );
    servers.place(
      [
        {
          storyId: "there",
          projectId: "p",
          runnerId: runner,
          session: "s-there",
          worktree: "/home/me/worktrees/story-there",
        },
      ],
      "p",
    );
    const at = (method: string, input: unknown) => {
      const target = servers.engineTarget(method as never, input);
      return typeof target === "object" ? target.entry.host : target;
    };
    assert.equal(at("storyEnqueue", { storyId: "there" }), "vps");
    assert.equal(at("storyEnqueue", { storyId: "here" }), undefined);
    assert.equal(
      at("follow", { session: "s-there", subscription: "x" }),
      "vps",
    );
    assert.equal(
      at("follow", { session: "s-here", subscription: "y" }),
      undefined,
    );
    assert.equal(at("status", { sessions: ["s-there"] }), "vps");
    assert.equal(at("status", { sessions: ["s-there", "s-here"] }), "split");
    assert.equal(at("storySync", { window: "w", projects: [] }), "all");
    assert.equal(at("connect", { api: null }), undefined);
    // A git flow in the story's worktree, or a folder in it.
    assert.equal(
      at("gitFlow", { worktree: "/home/me/worktrees/story-there/src" }),
      "vps",
    );
    assert.equal(
      at("gitFlow", { worktree: "/home/me/worktrees/story-thereafter" }),
      undefined,
    );
    assert.equal(
      servers.workspaceTarget({ root: "/home/me/worktrees/story-there" })?.entry
        .host,
      "vps",
    );
    assert.equal(
      servers.workspaceTarget({ root: "/Users/me/project" }),
      undefined,
    );

    // Its terminal: ssh with a terminal, in the worktree, through its link.
    const terminal = servers.terminalCommand(
      "/home/me/worktrees/story-there/src",
    );
    assert.equal(terminal?.command, "ssh");
    assert.deepEqual(terminal?.args.slice(-3), [
      "-t",
      "vps",
      `cd '/home/me/worktrees/story-there/src' && exec "\${SHELL:-/bin/bash}" -l`,
    ]);
    assert.equal(servers.terminalCommand("/Users/me/project"), undefined);

    // Every machine's queue, together.
    servers.mergeQueue(runner, {
      waiting: [],
      starting: ["there"],
      localRunning: 0,
    });
    assert.deepEqual(
      servers.mergeQueue("local", {
        waiting: [],
        starting: ["here"],
        localRunning: 2,
      }),
      { waiting: [], starting: ["here", "there"], localRunning: 2 },
    );

    // The window no longer names it: it runs on this computer again.
    servers.place([], "p");
    assert.equal(at("storyEnqueue", { storyId: "there" }), undefined);
    assert.throws(
      () => servers.addServer({ host: "-oProxyCommand=x" }),
      /SSH config/,
    );
  } finally {
    servers.close();
    process.env.PATH = path;
    await rm(directory, { recursive: true, force: true });
  }
});
