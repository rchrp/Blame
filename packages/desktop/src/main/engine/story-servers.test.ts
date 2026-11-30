import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { StoryStartStep } from "@blame/agent-runtime/engine-protocol";
import { listenForApps } from "../../server/server-cloud.ts";
import { ServerGateway } from "../../server/server-gateway.ts";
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

// Offline when Blame opens, a server is said to be away, with why, and not
// "connecting" for as long as it stays so; its next tries change nothing
// until one gets there.
test("a server that cannot be reached is away from its first try, until it answers", async () => {
  const directory = await mkdtemp(join(tmpdir(), "blame-story-servers-"));
  const socket = join(directory, "s");
  await writeFile(
    join(directory, "servers.json"),
    JSON.stringify({ servers: [{ host: "vps", id: "abcdefghijkl" }] }),
  );
  // The server's SSH: refused, or a pipe to its gateway, which stays a
  // while after its link closed (a forward it carries is still open).
  const pipe = join(directory, "pipe.cjs");
  await writeFile(
    pipe,
    `const link = require("node:net").connect(process.argv[2]);
process.stdin.pipe(link);
link.pipe(process.stdout);
link.on("close", () => {
  require("node:fs").closeSync(1);
  setTimeout(() => process.exit(0), 1200);
});
setInterval(() => undefined, 1000);
`,
  );
  const bin = join(directory, "bin");
  await mkdir(bin);
  const refused = "ssh: connect to host vps port 22: Connection refused";
  await writeFile(
    join(bin, "ssh"),
    `#!/bin/sh
if [ -S "${socket}" ]; then exec "${process.execPath}" "${pipe}" "${socket}"; fi
echo "${refused}" >&2
exit 255
`,
  );
  await chmod(join(bin, "ssh"), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  const gateway = new ServerGateway({
    info: { version: "test", startedAt: new Date().toISOString() },
    log: () => undefined,
  });
  gateway.serve("server.status", () => ({
    id: "abcdefghijkl",
    version: "test",
    projectsDirectory: "/none",
  }));
  gateway.serve("engine.call", (value) =>
    (value as { method: string }).method === "storyQueueState"
      ? { waiting: [], starting: [], localRunning: 0 }
      : null,
  );
  const links = new Set<Socket>();
  const listener = createServer((link) => {
    links.add(link);
    gateway.accept(link);
  });
  const told: string[] = [];
  const servers = new StoryServers({
    file: join(directory, "servers.json"),
    clientVersion: "test",
    desktop: {},
    windowsConnection: () => undefined,
    localWorkspace: async () => undefined,
    localCall: async () => undefined,
    windowSyncs: () => [],
    route: () => undefined,
    changed: ([view]) =>
      void told.push([view!.state, view!.reason ?? ""].join(" ").trim()),
    log: () => undefined,
  });
  const says = async (last: string) => {
    for (let i = 0; i < 400 && told.at(-1) !== last; i += 1)
      await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(told.at(-1), last, told.join(", "));
  };
  try {
    servers.start();
    assert.equal(servers.list()[0]?.state, "connecting");
    await says(`unreachable ${refused}`);
    // The next tries fail for the same reason: there is nothing new to say.
    await new Promise((resolve) => setTimeout(resolve, 800));
    assert.deepEqual(told, [`unreachable ${refused}`]);

    await new Promise<void>((resolve) => listener.listen(socket, resolve));
    await says("connected");
    assert.equal(servers.list()[0]?.reason, undefined);

    // Dropped, then back before the first link has said why it ended: what
    // it says then is not about the one that works.
    told.length = 0;
    for (const link of links) link.destroy();
    await says("connected");
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    assert.equal(
      told[0],
      "unreachable The SSH connection to the server is closed.",
    );
    assert.deepEqual([...new Set(told.slice(1))], ["connected"]);
    assert.equal(servers.list()[0]?.state, "connected");
  } finally {
    servers.close();
    for (const link of links) link.destroy();
    listener.close();
    process.env.PATH = path;
    await rm(directory, { recursive: true, force: true });
  }
});

// The last window's projects are still sent once it closed, but only for the
// account that window was of.
test("signed out, or with another API, an app with no window sends none of its projects", async () => {
  const directory = await mkdtemp(join(tmpdir(), "blame-story-servers-"));
  const project = join(directory, "project");
  execFileSync("git", ["init", "-q", project]);
  const here = { api: { url: "https://api.blame.test/api/v1", token: "t" } };
  for (const [what, then, sent] of [
    ["the same", { api: { ...here.api, token: "refreshed" } }, true],
    ["signed out", { api: null }, false],
    ["another API", { api: { ...here.api, url: "https://other.test" } }, false],
  ] as const) {
    let connection: unknown = here;
    let syncs: unknown[] = [
      { window: "w", projects: [{ id: "p1", path: project }] },
    ];
    const servers = new StoryServers({
      file: join(directory, "servers.json"),
      clientVersion: "test",
      desktop: {},
      windowsConnection: () => connection as never,
      localWorkspace: async () => undefined,
      localCall: async () => undefined,
      windowSyncs: () => syncs as never,
      route: () => undefined,
      changed: () => undefined,
      log: () => undefined,
    });
    // What the server asks, up to the first thing it is then asked itself.
    const asked: string[] = [];
    const server = {
      entry: { host: `vps-${what}` },
      target: { host: "vps" },
      request: async (method: string) => {
        asked.push(method);
        throw new Error("asked");
      },
    };
    const sync = (signal = new AbortController().signal) =>
      (
        servers as unknown as {
          serve(...input: unknown[]): Promise<unknown>;
        }
      ).serve(server, "app.syncProject", { projectId: "p1" }, signal);
    // One its server gave up on is not made.
    await assert.rejects(sync(AbortSignal.abort(new Error("gave up"))), {
      message: "gave up",
    });
    assert.deepEqual(asked, []);
    servers.windowClosed(1);
    syncs = [];
    await assert.rejects(sync(), /asked/, what);
    // A window opened again, where this happened, and closed.
    connection = then;
    servers.windowsConnected();
    servers.windowClosed(2);
    asked.length = 0;
    await assert.rejects(
      sync(),
      sent ? /asked/ : { code: "unknown_method" },
      what,
    );
    assert.equal(asked.length > 0, sent, what);
    // Signed in again: what was told before is still not sent.
    connection = here;
    servers.windowsConnected();
    await assert.rejects(
      sync(),
      sent ? /asked/ : { code: "unknown_method" },
      what,
    );
  }
  await rm(directory, { recursive: true, force: true });
});

// A Cloud Sandbox story is its own sandbox's: never listed with the person's
// servers, routed by its story, and woken only while it runs or on use.
test("a Cloud Sandbox story's calls go to its own sandbox, woken while it runs or when used", async () => {
  const directory = await mkdtemp(join(tmpdir(), "blame-story-servers-"));
  const woken: string[] = [];
  const servers = new StoryServers({
    file: join(directory, "servers.json"),
    clientVersion: "test",
    desktop: {},
    windowsConnection: () =>
      ({
        api: { url: "https://api.blame.test/api/v1", token: "t" },
      }) as never,
    localWorkspace: async () => undefined,
    localCall: async () => undefined,
    windowSyncs: () => [],
    route: () => undefined,
    changed: () => undefined,
    log: () => undefined,
    cloud: {
      previews: {
        find: async (storyId) => {
          woken.push(storyId);
          throw new Error("no sandbox in this test");
        },
        create: async () => {
          throw new Error("unused");
        },
        command: async () => {
          throw new Error("unused");
        },
        get: async () => {
          throw new Error("unused");
        },
      },
      git: async () => "",
      githubAccess: async () => "off",
    },
  }).start();
  try {
    servers.place(
      [
        {
          storyId: "queued",
          projectId: "p",
          runnerId: "cloud:queued",
          title: "Queued",
          targetBranch: "main",
          status: "ready",
        },
        {
          storyId: "reviewed",
          projectId: "p",
          runnerId: "cloud:reviewed",
          title: "Reviewed",
          targetBranch: "main",
          status: "in-review",
          session: "s-reviewed",
        },
      ],
      "p",
    );
    assert.deepEqual(servers.list(), []);
    const at = (method: string, input: unknown) => {
      const target = servers.engineTarget(method as never, input);
      return typeof target === "object" ? target.runnerId : target;
    };
    assert.equal(at("storySend", { storyId: "reviewed" }), "cloud:reviewed");
    assert.equal(at("follow", { session: "s-reviewed" }), "cloud:reviewed");
    assert.equal(at("storyEnqueue", { storyId: "here" }), undefined);
    // The queued one is woken at once; the reviewed one is not until used.
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.deepEqual(woken, ["queued"]);
  } finally {
    servers.close();
    await rm(directory, { recursive: true, force: true });
  }
});

// The sandbox refuses to start the story's agent, as one did: its card says
// why, the story still leaves the queue, and nothing wakes its sandbox again.
test("a Cloud Sandbox story whose agent cannot start says why, and leaves the queue without its sandbox", async () => {
  const directory = await mkdtemp(join(tmpdir(), "blame-story-servers-"));
  const woken: string[] = [];
  const stopped: string[] = [];
  const waits: unknown[][] = [];
  const steps: unknown[] = [];
  const servers = new StoryServers({
    file: join(directory, "servers.json"),
    clientVersion: "test",
    desktop: {},
    windowsConnection: () =>
      ({ api: { url: "https://api.blame.test/api/v1", token: "t" } }) as never,
    localWorkspace: async () => undefined,
    localCall: async () => undefined,
    windowSyncs: () => [],
    route: (event) => {
      if (event.type !== "story-queue") return;
      steps.push(event.queue.steps);
      waits.push(
        event.queue.waiting.map(({ storyId, reason }) => [storyId, reason]),
      );
    },
    changed: () => undefined,
    log: () => undefined,
    cloud: {
      previews: {
        find: async (storyId) => {
          woken.push(storyId);
          if (stopped.length) return null;
          throw new Error("Preview engine is not prepared.");
        },
        create: async () => {
          throw new Error("unused");
        },
        command: async () => {
          throw new Error("unused");
        },
        get: async () => {
          throw new Error("unused");
        },
      },
      git: async () => "",
      githubAccess: async () => "off",
    },
  }).start();
  const placement = (state: Record<string, unknown>) =>
    servers.place(
      [
        {
          storyId: "story",
          projectId: "p",
          runnerId: "cloud:story",
          title: "Greeting",
          worktree: "/var/lib/blame-agent/stories/story",
          session: "s",
          ...state,
        } as never,
      ],
      "p",
    );
  const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
  const at = (method: string, input: unknown) => {
    const target = servers.engineTarget(method as never, input);
    return typeof target === "object" ? target.runnerId : target;
  };
  try {
    // It starts after another story: no sandbox yet.
    const other = { id: "other", status: "in-progress", title: "Other" };
    placement({ status: "ready", waitsFor: [other] });
    await settle();
    assert.deepEqual(woken, []);
    assert.equal(
      (waits.at(-1) as [string, { kind: string }][])[0]![1].kind,
      "dependencies",
    );
    // Now it may start: its card says its sandbox starts, then why it did not.
    placement({ status: "ready", waitsFor: [] });
    assert.deepEqual(waits.at(-1), []);
    assert.deepEqual(steps.at(-1), { story: "machine" });
    await settle();
    const failed = [
      ["story", { kind: "error", message: "Preview engine is not prepared." }],
    ];
    assert.deepEqual(waits.at(-1), failed);
    assert.deepEqual(steps.at(-1), {});
    // Tried again by itself: why it failed stays while its sandbox is woken.
    const said = waits.length;
    await new Promise((resolve) => setTimeout(resolve, 700));
    assert.equal(woken.length, 2);
    assert.deepEqual(waits.slice(said), [failed, failed]);
    assert.deepEqual(steps.slice(said), [{ story: "machine" }, {}]);
    // Dequeue, Discard and Delete are this computer's, with the account.
    for (const move of ["storyToBacklog", "storyDiscard", "storyDelete"])
      assert.equal(at(move, { storyId: "story" }), undefined);
    assert.equal(at("storySend", { storyId: "story" }), "cloud:story");
    stopped.push("story");
    placement({ status: "backlog" });
    assert.deepEqual(waits.at(-1), []);
    await settle();
    const tries = woken.length;
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    assert.equal(woken.length, tries, "nothing wakes it any more");

    // Reviewed or paused, it sleeps: what a card reads does not wake it.
    for (const state of [
      { status: "in-review" },
      { status: "in-progress", agentStatus: "Paused" },
    ]) {
      placement(state);
      const server = servers.forSession("s")!;
      assert.deepEqual(
        await servers.callServer(server, { id: 1 } as never, "status", {
          sessions: ["s"],
        }),
        [],
      );
      const background = { root: "/var/lib/blame-agent/stories/story" };
      await assert.rejects(
        servers.workspaceCall(
          servers.workspaceTarget(background)!,
          "workspace:git-diff",
          { ...background, background: true },
        ),
        /asleep/,
      );
      servers.windowClosed(1);
      assert.equal(at("storyDiscard", { storyId: "story" }), undefined);
    }
    await settle();
    assert.equal(woken.length, tries, "a card's reads wake nothing");
  } finally {
    servers.close();
    await rm(directory, { recursive: true, force: true });
  }
});

// A try that failed for want of something is made again as soon as that
// comes, and never because something else, or nothing, changed.
test("a Cloud Sandbox that failed is tried again as soon as what it needs changes, once", async () => {
  const directory = await mkdtemp(join(tmpdir(), "blame-story-servers-"));
  let tries = 0;
  let token = "t";
  let path: string | undefined;
  const servers = new StoryServers({
    file: join(directory, "servers.json"),
    clientVersion: "test",
    desktop: {},
    windowsConnection: () =>
      ({ api: { url: "https://api.blame.test/api/v1", token } }) as never,
    localWorkspace: async () => undefined,
    localCall: async () => undefined,
    windowSyncs: () => [
      {
        window: "w",
        projects: path ? [{ id: "p", path }] : [],
        preferences: { premium: true },
      } as never,
    ],
    route: () => undefined,
    changed: () => undefined,
    log: () => undefined,
    cloud: {
      previews: {
        find: async () => {
          tries += 1;
          throw new Error("not now");
        },
      } as never,
      git: async () => "",
      githubAccess: async () => "off",
    },
  }).start();
  const placement = (state: Record<string, unknown> = {}) =>
    servers.place(
      [
        {
          storyId: "story",
          projectId: "p",
          runnerId: "cloud:story",
          title: "Greeting",
          status: "ready",
          session: "s",
          ...state,
        } as never,
      ],
      "p",
    );
  const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
  try {
    placement();
    // Its own tries wait longer each time: 0.5 s, 1 s, then 2 s.
    await new Promise((resolve) => setTimeout(resolve, 1_700));
    const before = tries;
    assert.equal(before, 3);
    // The same again, and what it does not need, change nothing.
    for (let i = 0; i < 20; i += 1) placement({ title: `Greeting ${i}` });
    servers.windowsConnected();
    servers.retrySooner();
    await settle();
    assert.equal(tries, before);
    const changes = [
      () => placement({ consentAt: "2026-11-30T00:00:00.000Z" }),
      () => {
        token = "another";
        servers.windowsConnected();
      },
      () => {
        path = "/projects/p";
        servers.retrySooner();
      },
    ];
    for (const [index, change] of changes.entries()) {
      change();
      for (let i = 0; i < 5; i += 1) servers.retrySooner();
      await settle();
      assert.equal(tries, before + index + 1);
    }
  } finally {
    servers.close();
    await rm(directory, { recursive: true, force: true });
  }
});

// Asleep after its last turn, a screen left open reads nothing there. Its
// preview started by the person, the sandbox runs: its files are read again.
test("a Cloud Sandbox woken for its preview gives its files again", async () => {
  const directory = await mkdtemp(join(tmpdir(), "blame-story-servers-"));
  const servers = new StoryServers({
    file: join(directory, "servers.json"),
    clientVersion: "test",
    desktop: {},
    windowsConnection: () =>
      ({ api: { url: "https://api.blame.test/api/v1", token: "t" } }) as never,
    localWorkspace: async () => undefined,
    localCall: async () => undefined,
    windowSyncs: () => [],
    route: () => undefined,
    changed: () => undefined,
    log: () => undefined,
    cloud: {
      previews: {
        find: async () => {
          throw new Error("asked to wake");
        },
      } as never,
      git: async () => "",
      githubAccess: async () => "off",
    },
  }).start();
  const root = "/var/lib/blame-agent/stories/story";
  try {
    servers.place(
      [
        {
          storyId: "story",
          projectId: "p",
          runnerId: "cloud:story",
          title: "Greeting",
          status: "in-review",
          session: "s",
          worktree: root,
        } as never,
      ],
      "p",
    );
    const read = () =>
      servers.workspaceCall(
        servers.workspaceTarget({ root })!,
        "workspace:project-preview-runtime-state",
        { root },
      );
    (servers as unknown as { slept: Set<string> }).slept.add("cloud:story");
    await assert.rejects(read(), /asleep/);
    servers.woken("another");
    await assert.rejects(read(), /asleep/);
    servers.woken("story");
    await assert.rejects(read(), /asked to wake/);
  } finally {
    servers.close();
    await rm(directory, { recursive: true, force: true });
  }
});

// Signed out, a try fails before it asks anything: the next ones still wait.
test("a Cloud Sandbox that cannot be woken at all is not tried in a loop", async () => {
  for (const cloud of [undefined, {} as never]) {
    const directory = await mkdtemp(join(tmpdir(), "blame-story-servers-"));
    const failures: string[] = [];
    const servers = new StoryServers({
      file: join(directory, "servers.json"),
      clientVersion: "test",
      desktop: {},
      windowsConnection: () => undefined,
      localWorkspace: async () => undefined,
      localCall: async () => undefined,
      windowSyncs: () => [],
      route: () => undefined,
      changed: () => undefined,
      log: (line) => void failures.push(line),
      cloud,
    }).start();
    try {
      servers.place(
        [
          {
            storyId: "story",
            projectId: "p",
            runnerId: "cloud:story",
            title: "Greeting",
            status: "ready",
          },
        ],
        "p",
      );
      await new Promise((resolve) => setTimeout(resolve, 900));
      // At once, then half a second later.
      assert.equal(failures.length, 2, failures.slice(0, 3).join("\n"));
    } finally {
      servers.close();
      await rm(directory, { recursive: true, force: true });
    }
  }
});

// Its host tells its queue as it changes, maybe before the app listens, or
// while the app asks: what the windows show is always its latest.
test("a Cloud Sandbox's steps go on from the app's to its own host's, never back to an older one", async () => {
  const directory = await mkdtemp(join(tmpdir(), "blame-story-servers-"));
  const queue = (step?: StoryStartStep) => ({
    waiting: [],
    starting: step ? ["story"] : [],
    steps: step ? { story: step } : {},
    localRunning: 0,
  });
  // What the host answers when asked, and what it tells meanwhile.
  for (const [told, shown] of [
    [undefined, ["machine", "agent"]],
    [null, ["machine", "none"]],
  ] as const) {
    const gateway = new ServerGateway({
      info: { version: "test", startedAt: new Date().toISOString() },
      log: () => undefined,
    });
    gateway.serve("server.status", () => ({
      id: "cloud",
      version: "test",
      projectsDirectory: "/none",
      workspace: "/var/lib/blame-agent/stories/story",
    }));
    gateway.serve("engine.call", (value) => {
      if ((value as { method: string }).method !== "storyQueueState")
        return null;
      // Its start ended just after it read its queue: the event comes with
      // the answer, which is older.
      if (told === null)
        queueMicrotask(() =>
          gateway.broadcast("engine", { type: "story-queue", queue: queue() }),
        );
      return queue("agent");
    });
    const apps = await listenForApps(0, (stream) => gateway.accept(stream));
    const steps: string[] = [];
    const servers = new StoryServers({
      file: join(directory, "servers.json"),
      clientVersion: "test",
      desktop: {},
      windowsConnection: () =>
        ({
          api: { url: "https://api.blame.test/api/v1", token: "t" },
        }) as never,
      localWorkspace: async () => undefined,
      localCall: async () => undefined,
      windowSyncs: () => [],
      route: (event) => {
        if (event.type !== "story-queue") return;
        const step = event.queue.steps?.story ?? "none";
        if (step !== steps.at(-1)) steps.push(step);
      },
      changed: () => undefined,
      log: () => undefined,
      cloud: {
        previews: {
          find: async () => ({ id: "session", state: { host: "running" } }),
        },
        git: async () => "",
        githubAccess: async () => "off",
        fetch: async () =>
          new Response(
            JSON.stringify({
              data: { url: `ws://127.0.0.1:${apps.port}`, capability: "cap" },
            }),
          ),
      } as never,
    }).start();
    try {
      servers.place(
        [
          {
            storyId: "story",
            projectId: "p",
            runnerId: "cloud:story",
            title: "Greeting",
            status: "ready",
            session: "s",
          },
        ],
        "p",
      );
      for (let i = 0; i < 100 && steps.length < shown.length; i += 1)
        await new Promise((resolve) => setTimeout(resolve, 20));
      await new Promise((resolve) => setTimeout(resolve, 100));
      // The answer may be shown before the event, never after it.
      assert.equal(steps[0], "machine");
      assert.equal(steps.at(-1), shown.at(-1), steps.join());
      assert.ok(!steps.slice(1).includes("machine"), steps.join());
    } finally {
      servers.close();
      await apps.close();
    }
  }
  await rm(directory, { recursive: true, force: true });
});
