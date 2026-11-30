import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DeviceCredentialStore } from "../main/device-credentials/device-credential-store.ts";
import { StoryServers } from "../main/engine/story-servers.ts";
import { fileSecretStorage } from "./file-secret-storage.ts";
import { projectMirrors } from "./project-mirrors.ts";
import { BlameServerClient } from "./server-client.ts";
import { ServerGateway } from "./server-gateway.ts";
import { ServerCallError } from "./server-protocol.ts";

// The server's sources import without extensions, as its build resolves
// them: this file's own process resolves them as the server does.
await import("../../scripts/server-source-hooks.mjs");
const { serverDesktopRequest } = await import("./server-desktop-services.ts");

// What the server asks the app for its keys and its GitHub token: an app
// on another computer refuses as one that is away does (client_away), and
// the server then uses its own.
const refused = () => {
  throw new ServerCallError({
    message: "deviceCredentialResolve needs the server's own computer.",
    code: "client_away",
  });
};

async function server(ask: (method: string, input: unknown) => unknown) {
  const directory = await mkdtemp(join(tmpdir(), "blame-server-keys-"));
  const request = serverDesktopRequest({
    ask: async (method, input) => ask(method, input),
    agentPreview: {} as never,
    applicationPath: "",
    deviceKeys: new DeviceCredentialStore(
      join(directory, "device-credentials"),
      fileSecretStorage(directory),
    ),
  });
  const call = (method: string, input: unknown = {}) =>
    request(method as never, input as never, new AbortController().signal);
  return { directory, call };
}

test("with no app to give them, a server keeps its own keys, sealed in its data folder", async () => {
  const asked: string[] = [];
  const { directory, call } = await server((method) => {
    asked.push(method);
    return refused();
  });
  try {
    assert.deepEqual(await call("deviceCredentialStatus"), { available: true });
    assert.deepEqual(await call("deviceCredentialList"), []);
    const saved = (await call("deviceCredentialSave", {
      providerId: "openai",
      label: "server",
      apiKey: "sk-entered-for-the-server",
      baseUrl: null,
    })) as { id: string; label: string };
    assert.equal(saved.label, "server");
    const resolved = (await call("deviceCredentialResolve", {
      providerId: "openai",
      label: "server",
    })) as { apiKey: string };
    assert.equal(resolved.apiKey, "sk-entered-for-the-server");
    const listed = (await call("deviceCredentialList")) as object[];
    assert.equal(listed.length, 1);
    assert.ok(!JSON.stringify(listed).includes("sk-entered-for-the-server"));
    // Sealed on disk: the key is in none of the files.
    const folder = join(directory, "device-credentials");
    for (const file of await readdir(folder, { recursive: true }))
      assert.ok(
        !(await readFile(join(folder, file)).catch(() => Buffer.alloc(0)))
          .toString()
          .includes("sk-entered-for-the-server"),
        file,
      );
    assert.deepEqual(await call("commandCredentials", { sessionId: "s" }), {
      githubToken: "",
    });
    await call("deviceCredentialRemove", { id: saved.id });
    assert.deepEqual(await call("deviceCredentialList"), []);
    assert.equal(
      await call("deviceCredentialResolve", {
        providerId: "openai",
        label: "server",
      }),
      null,
    );
    // Each was asked of the app first, which gave nothing.
    assert.ok(asked.includes("desktop.deviceCredentialResolve"));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("a key an app on the server's computer gave stays usable while it is away", async () => {
  let attached = true;
  const { directory, call } = await server((method) => {
    if (!attached) return refused();
    if (method === "desktop.deviceCredentialResolve")
      return { id: "device:1", providerId: "anthropic", apiKey: "sk-app" };
    if (method === "desktop.deviceCredentialStatus") return { available: true };
    return refused();
  });
  try {
    const input = { providerId: "anthropic", label: "default" };
    assert.equal(
      ((await call("deviceCredentialResolve", input)) as { apiKey: string })
        .apiKey,
      "sk-app",
    );
    attached = false;
    assert.equal(
      ((await call("deviceCredentialResolve", input)) as { apiKey: string })
        .apiKey,
      "sk-app",
    );
    assert.deepEqual(await call("deviceCredentialStatus"), { available: true });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("the key an app gave for a story here is sealed, and outlives the server's restart", async () => {
  const directory = await mkdtemp(join(tmpdir(), "blame-server-keys-"));
  const keys = () =>
    new DeviceCredentialStore(
      join(directory, "device-credentials"),
      fileSecretStorage(directory),
    );
  const start = (ask: (method: string) => unknown) => {
    const request = serverDesktopRequest({
      ask: async (method) => ask(method),
      agentPreview: {} as never,
      applicationPath: "",
      deviceKeys: keys(),
    });
    return (method: string, input: unknown) =>
      request(method as never, input as never, new AbortController().signal);
  };
  const input = { providerId: "anthropic", label: "work" };
  try {
    let given = "sk-from-the-mac";
    const call = start((method) =>
      method === "desktop.deviceCredentialResolve"
        ? {
            id: "device:1",
            providerId: "anthropic",
            label: "work",
            authMethod: "api-key",
            apiKey: given,
            baseUrl: null,
          }
        : refused(),
    );
    await call("deviceCredentialResolve", input);
    // A key changed on the Mac replaces the one kept here.
    given = "sk-rotated-on-the-mac";
    await call("deviceCredentialResolve", input);
    const restarted = start(refused);
    assert.equal(
      (
        (await restarted("deviceCredentialResolve", input)) as {
          apiKey: string;
        }
      ).apiKey,
      "sk-rotated-on-the-mac",
    );
    // Sealed on disk.
    const folder = join(directory, "device-credentials");
    for (const file of await readdir(folder, { recursive: true }))
      assert.ok(
        !(await readFile(join(folder, file)).catch(() => Buffer.alloc(0)))
          .toString()
          .includes("sk-rotated-on-the-mac"),
        file,
      );
    // An app with no key for it leaves the server's own.
    const without = start((method) =>
      method === "desktop.deviceCredentialResolve" ? null : refused(),
    );
    assert.equal(
      ((await without("deviceCredentialResolve", input)) as { apiKey: string })
        .apiKey,
      "sk-rotated-on-the-mac",
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

/**
 * A server whose data folder has no copy of "p1" yet. Each sync is asked of
 * one that just started: what it knows of the last ones is what it kept.
 */
async function copyServer(
  ask: (
    method: string,
    input: unknown,
    signal?: AbortSignal,
  ) => Promise<unknown>,
) {
  const directory = await mkdtemp(join(tmpdir(), "blame-server-copy-"));
  const mirrors = projectMirrors(directory);
  const started = () => {
    const request = serverDesktopRequest({
      ask: (method, input, signal) => ask(method, input, signal) as never,
      agentPreview: {} as never,
      applicationPath: "",
      deviceKeys: new DeviceCredentialStore(
        join(directory, "device-credentials"),
        fileSecretStorage(directory),
      ),
      mirrors: projectMirrors(directory),
    });
    return (method: string, root: string, targetBranch?: string) =>
      request(
        method as never,
        { root, ...(targetBranch ? { targetBranch } : {}) },
        new AbortController().signal,
      );
  };
  return {
    directory,
    mirrors,
    copy: mirrors.pathOf("p1"),
    call: (method: string, root: string, targetBranch?: string) =>
      started()(method, root, targetBranch),
    /** The branch a story starts from, when there is something to. */
    sync: async (targetBranch?: string) =>
      (
        (await started()(
          "syncProject",
          mirrors.pathOf("p1"),
          targetBranch,
        )) as { targetBranch: string | null } | null
      )?.targetBranch ?? null,
    /** What an app's first sync leaves, with these branches. */
    async made(...branches: string[]) {
      await mirrors.prepare({
        projectId: "p1",
        identity: { name: "Me", email: "me@example.com" },
      });
      const copy = mirrors.pathOf("p1");
      const tree = git(copy, "hash-object", "-w", "-t", "tree", "/dev/null");
      const commit = git(copy, "commit-tree", tree, "-m", "one");
      for (const branch of ["main", ...branches])
        git(copy, "update-ref", "-m", "push", `refs/heads/${branch}`, commit);
      await mirrors.checkout({ projectId: "p1", branch: "main" });
    },
  };
}

const away = new ServerCallError({
  message: "This needs the Blame app, and none is connected.",
  code: "client_away",
});

const disconnected = new ServerCallError({
  message: "The Blame server connection closed.",
  code: "disconnected",
});
for (const [what, failure, message] of [
  [
    "refused",
    new ServerCallError({ message: "The project could not be sent to vps: x" }),
    "The project could not be sent to vps: x",
  ],
  [
    "refused to an app of before",
    new ServerCallError({ message: "Command failed: git push --quiet x" }),
    "An older Blame could not send the project to the server: update Blame on the computer it is open on. Command failed: git push --quiet x",
  ],
  [
    "cut by the app's leave",
    disconnected,
    "The connection to the app closed before the project was sent to the server. It is sent again once Blame is open with the project.",
  ],
  [
    "never answered",
    new DOMException("The operation timed out", "TimeoutError"),
    "The app did not answer in time when the server asked for the project. It is sent again once Blame is open with the project.",
  ],
] as const)
  test(`a sync ${what} holds its branch back until one of it works, with no app and after a restart`, async () => {
    let answer: unknown = failure;
    const server = await copyServer(async () => {
      if (answer instanceof Error) throw answer;
      return answer;
    });
    try {
      await server.made("release");
      await assert.rejects(server.sync(), { message });
      // The app left, or only others are there: its last sync still failed.
      answer = away;
      for (const own of [undefined, "main", undefined])
        await assert.rejects(server.sync(own), { message }, own);
      // A story that starts from another branch is not concerned.
      assert.equal(await server.sync("release"), "release");
      // Nor does its sync say anything of the one that failed.
      answer = { branches: ["release"], left: { "": "on no branch" } };
      assert.equal(await server.sync("release"), "release");
      answer = away;
      await assert.rejects(server.sync("main"), { message });
      answer = { branches: ["main"], left: {} };
      assert.equal(await server.sync(), "main");
      answer = away;
      for (const own of [undefined, "main"])
        assert.equal(await server.sync(own), "main");
    } finally {
      await rm(server.directory, { recursive: true, force: true });
    }
  });

test("a sync the server was stopped in holds its branch back, and no other", async () => {
  let ask = async (): Promise<unknown> => new Promise(() => undefined);
  const signals: Array<AbortSignal | undefined> = [];
  const server = await copyServer((_method, _input, signal) => {
    signals.push(signal);
    return ask();
  });
  try {
    await server.made("release");
    // It asked the app, then was killed: nothing ended it.
    void server.sync();
    assert.ok(signals[0], "an app that never answers is not waited for");
    ask = async () => {
      throw away;
    };
    for (const own of [undefined, "main"])
      await assert.rejects(server.sync(own), /did not finish/, own);
    assert.equal(await server.sync("release"), "release");
    ask = async () => ({ branches: ["main"], left: {} });
    assert.equal(await server.sync(), "main");
    ask = async () => {
      throw away;
    };
    assert.equal(await server.sync(), "main");
  } finally {
    await rm(server.directory, { recursive: true, force: true });
  }
});

// The app that answers has not the project, or none does. Its answer takes a
// moment, and stories start together.
for (const apart of [0, 5, 20, 60])
  test(`stories that start ${apart} ms apart do not hold each other back`, async () => {
    const server = await copyServer(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      throw away;
    });
    try {
      await server.made();
      const mirrors = projectMirrors(server.directory);
      const request = serverDesktopRequest({
        ask: async () => {
          await new Promise((resolve) => setTimeout(resolve, 30));
          throw away;
        },
        agentPreview: {} as never,
        applicationPath: "",
        deviceKeys: {} as never,
        mirrors,
      });
      const sync = (targetBranch: string | null) =>
        request(
          "syncProject" as never,
          { root: server.copy, targetBranch },
          new AbortController().signal,
        );
      const starts = [];
      for (const own of ["main", "main", null]) {
        starts.push(sync(own));
        await new Promise((resolve) => setTimeout(resolve, apart));
      }
      for (const start of [...starts, sync("main"), sync(null)])
        assert.deepEqual(await start, { targetBranch: "main" });
      assert.equal(await server.sync(), "main", "nor after a restart");
    } finally {
      await rm(server.directory, { recursive: true, force: true });
    }
  });

test("a problem of one story's holds back no other, with or without an app", async () => {
  const problem = "The project folder is on no branch. Switch it to another.";
  let ask = async (): Promise<unknown> => ({
    branches: ["main"],
    left: { "": problem },
    problem,
  });
  const server = await copyServer(() => ask());
  try {
    await server.made("release");
    await assert.rejects(server.sync(), { message: problem });
    ask = async () => ({ branches: ["release"], left: { "": problem } });
    assert.equal(await server.sync("release"), "release");
    ask = async () => {
      throw away;
    };
    // The first story follows the folder: it never starts elsewhere.
    await assert.rejects(server.sync(), { message: problem });
    for (const own of ["main", "release"])
      assert.equal(await server.sync(own), own);
  } finally {
    await rm(server.directory, { recursive: true, force: true });
  }
});

test("a project no app has open starts from the server's copy, once there is one", async () => {
  const asked: unknown[] = [];
  const server = await copyServer(async (method, input) => {
    asked.push([method, input]);
    throw away;
  });
  try {
    assert.equal(await server.sync(), null, "no copy");
    await server.mirrors.prepare({ projectId: "p1" });
    assert.equal(await server.sync(), null, "a copy nothing was sent to");
    await server.made("release");
    assert.equal(await server.sync(), "main", "its copy as it is");
    assert.equal(await server.sync("release"), "release");
    // Not commits that an agent left there, which nobody saw.
    const tree = git(server.copy, "rev-parse", "release^{tree}");
    const agent = git(server.copy, "commit-tree", tree, "-m", "agent");
    git(server.copy, "update-ref", "refs/heads/release", agent);
    await assert.rejects(server.sync("release"), /commits on release on the/);
    assert.equal(await server.sync("main"), "main");
    asked.splice(4);
    assert.deepEqual(
      asked.map((each) => JSON.stringify(each)),
      [null, null, null, "release"].map((targetBranch) =>
        JSON.stringify([
          "app.syncProject",
          { projectId: "p1", root: server.copy, targetBranch },
        ]),
      ),
    );

    // A folder that is no copy (a Cloud Sandbox's, the server's own project)
    // is never sent, and who commits is asked of Git alone.
    asked.length = 0;
    for (const own of [undefined, "release"])
      assert.deepEqual(
        await server.call("syncProject", server.directory, own),
        { targetBranch: own ?? null },
      );
    assert.deepEqual(await server.call("gitIdentity", server.copy), {
      available: true,
      configured: true,
    });
    assert.deepEqual(asked, []);
  } finally {
    await rm(server.directory, { recursive: true, force: true });
  }
});

// The app as it is, its link and its pushes through an SSH that runs what
// it is given on this computer, and the server's own part.
test("a server's project comes from an app that has it, with a window open or not, and a push that fails is said", async () => {
  const gateway = new ServerGateway({
    info: { version: "test", startedAt: new Date().toISOString() },
    log: () => undefined,
  });
  const server = await copyServer((method, input) =>
    gateway.ask(method, input),
  );
  const { directory, mirrors, copy } = server;
  gateway.serve("server.status", () => ({
    id: "abcdefghijkl",
    version: "test",
    projectsDirectory: mirrors.directory,
  }));
  gateway.serve("engine.call", (value) =>
    (value as { method: string }).method === "storyQueueState"
      ? { waiting: [], starting: [], localRunning: 0 }
      : null,
  );
  gateway.serve("server.projectMirror", (input) =>
    mirrors.prepare(input as never),
  );
  gateway.serve("server.projectMirrorCheckout", (input) =>
    mirrors.checkout(input as never),
  );
  gateway.serve("server.projectMirrorHas", (input) =>
    mirrors.has(input as never),
  );
  gateway.serve("server.projectVariables", () => ({ count: 0 }));
  const links = new Set<Socket>();
  const socket = join(directory, "s");
  const listener = createServer((link) => {
    links.add(link);
    gateway.accept(link);
  });
  await new Promise<void>((resolve) => listener.listen(socket, resolve));

  const refusal = join(directory, "refusal");
  await writeFile(refusal, "");
  const delay = join(directory, "delay");
  await writeFile(delay, "0");
  const pipe = join(directory, "pipe.cjs");
  await writeFile(
    pipe,
    `const link = require("node:net").connect(process.argv[2]);
process.stdin.pipe(link);
link.pipe(process.stdout);
link.on("close", () => process.exit(0));
`,
  );
  const bin = join(directory, "bin");
  await mkdir(bin);
  await writeFile(
    join(bin, "ssh"),
    `#!/bin/sh
for command in "$@"; do :; done
case "$command" in
git-receive-pack*)
  if [ -s "${refusal}" ]; then cat "${refusal}" >&2; exit 255; fi
  sleep "$(cat "${delay}")"
  exec sh -c "$command" ;;
esac
exec "${process.execPath}" "${pipe}" "${socket}"
`,
  );
  await chmod(join(bin, "ssh"), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  // Git with no settings but the project's, which has no name by then.
  const nobody = {
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  };
  const somebody = {
    GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL,
    GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM,
  };

  const project = join(directory, "project");
  git(directory, "init", "-q", "-b", "main", project);
  git(project, "config", "user.name", "Me");
  git(project, "config", "user.email", "me@example.com");
  const commit = (value: string) =>
    git(project, "commit", "-q", "--allow-empty", "-m", value);
  const inCopy = () => git(copy, "log", "-1", "--format=%s", "main");

  const apps: StoryServers[] = [];
  type Syncs = Array<{ window: string; projects: unknown[] }>;
  const app = async (syncs: () => Syncs) => {
    const file = join(directory, `servers-${apps.length}.json`);
    await writeFile(
      file,
      JSON.stringify({ servers: [{ host: "vps", id: "abcdefghijkl" }] }),
    );
    const servers = new StoryServers({
      file,
      clientVersion: "test",
      desktop: {},
      windowsConnection: () => undefined,
      localWorkspace: async () => undefined,
      localCall: async () => undefined,
      windowSyncs: () => syncs() as never,
      route: () => undefined,
      changed: () => undefined,
      log: () => undefined,
    }).start();
    apps.push(servers);
    for (let i = 0; i < 400 && gateway.attached < apps.length; i += 1)
      await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(gateway.attached, apps.length);
    return servers;
  };
  const worktrees = process.env.BLAME_CLOUD_WORKTREE_ROOT;
  process.env.BLAME_CLOUD_WORKTREE_ROOT = join(directory, "worktrees");
  const { createWorktree } = await import("../main/story-worktrees.ts");
  let leaving: BlameServerClient | undefined;
  let older: BlameServerClient | undefined;
  try {
    let windows: Syncs = [
      { window: "one", projects: [{ id: "p1", path: project }] },
    ];
    const mine = await app(() => windows);
    commit("one");
    assert.equal(await server.sync(), "main");
    assert.equal(inCopy(), "one");

    const reason = "ssh: connect to host vps port 22: No route to host";
    await writeFile(refusal, `${reason}\n`);
    commit("two");
    const failed = (error: Error) =>
      error.message.startsWith(
        `The project could not be sent to vps: ${reason}`,
      );
    await assert.rejects(server.sync(), failed);
    assert.equal(inCopy(), "one");
    await writeFile(refusal, "");
    assert.equal(await server.sync(), "main");
    assert.equal(inCopy(), "two");

    // The branch the story starts from, which is not the folder's. No window
    // told the app of this story: they only tell those of their project.
    for (const value of ["release one", "release two"]) {
      git(project, "switch", "-q", "-C", "release");
      commit(value);
      git(project, "switch", "-q", "main");
      assert.equal(await server.sync("release"), "release");
      assert.equal(git(copy, "log", "-1", "--format=%s", "release"), value);
      assert.equal(inCopy(), "two");
    }

    // The last window closed: the app runs on, and so does the queue.
    mine.windowClosed(1);
    windows = [];
    commit("three");
    assert.equal(await server.sync(), "main");
    assert.equal(inCopy(), "three");
    // What it then fails to send holds the story back all the same.
    await writeFile(refusal, `${reason}\n`);
    commit("four");
    await assert.rejects(server.sync(), failed);
    await writeFile(refusal, "");
    assert.equal(await server.sync(), "main");
    assert.equal(inCopy(), "four");

    // An app on another computer, which has not this project, came last:
    // the one that has it is asked.
    await app(() => [
      { window: "elsewhere", projects: [{ id: "p2", path: directory }] },
    ]);
    commit("five");
    assert.equal(await server.sync(), "main");
    assert.equal(inCopy(), "five");

    // Nor does one of before, which says so in words alone.
    older = new BlameServerClient({
      socket,
      client: { name: "of before", version: "1" },
      onRequest: async () => {
        throw new Error("The project is not open on this computer.");
      },
    }).start();
    await older.request("server.status", undefined);
    commit("five, again");
    assert.equal(await server.sync(), "main");
    assert.equal(inCopy(), "five, again");
    commit("five");
    assert.equal(await server.sync(), "main");
    older.close();
    for (let i = 0; i < 400 && gateway.attached > apps.length; i += 1)
      await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(gateway.attached, apps.length);

    // A story that starts while another one's sync is under way: from the
    // branch its own sync gave, which it keeps, and what that one sent.
    const made = async (storyId: string, targetBranch: string | null) => {
      const worktree = await createWorktree({
        repositoryRoot: copy,
        runtimeProfile: "vercel-compose",
        storyId,
        storyReference: "US-001",
        targetBranch,
        title: storyId,
      });
      const last = git(worktree.worktree, "log", "-1", "--format=%s");
      return { targetBranch: worktree.targetBranch, last };
    };
    const given = await server.sync();
    await writeFile(join(copy, "left"), "not its branch's");
    await writeFile(delay, "2");
    git(project, "commit", "-q", "--amend", "--allow-empty", "-m", "slow");
    let ended = false;
    const slow = server.sync().finally(() => (ended = true));
    for (let i = 0; i < 4; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      assert.deepEqual(await made(`0190aaaa-000${i}`, given), {
        targetBranch: "main",
        last: "five",
      });
    }
    assert.equal(ended, false, "the other sync went on all that time");
    assert.equal(await slow, "main");
    assert.equal(inCopy(), "slow");
    await writeFile(delay, "0");

    // Its windows no longer list it, so none has: the copy as it is.
    windows = [{ window: "two", projects: [] }];
    commit("six");
    assert.equal(await server.sync(), "main");
    assert.equal(inCopy(), "slow");

    // An app that leaves while it sends the project.
    let sending!: () => void;
    const sends = new Promise<void>((resolve) => (sending = resolve));
    leaving = new BlameServerClient({
      socket,
      client: { name: "leaves", version: "1" },
      onRequest: async () => {
        sending();
        return new Promise(() => undefined);
      },
    }).start();
    await leaving.request("server.status", undefined);
    const cut = assert.rejects(server.sync(), /connection to the app closed/);
    await sends;
    leaving.close();
    await cut;
    await assert.rejects(server.sync(), /connection to the app closed/);
    windows = [{ window: "two", projects: [{ id: "p1", path: project }] }];
    assert.equal(await server.sync(), "main");
    assert.equal(inCopy(), "six");
    // Where Git keeps agents off it, until the next sync.
    assert.equal(git(copy, "branch", "--show-current"), "main");

    // With no name anywhere the project is still sent, and Git asked after:
    // it has its own wait, not a failed sync's.
    Object.assign(process.env, nobody);
    git(project, "config", "--remove-section", "user");
    await rm(copy, { recursive: true });
    assert.equal(await server.sync(), "main");
    assert.equal(inCopy(), "six");
    assert.deepEqual(await server.call("gitIdentity", copy), {
      available: true,
      configured: false,
    });
  } finally {
    for (const [name, value] of Object.entries(somebody))
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    if (worktrees === undefined) delete process.env.BLAME_CLOUD_WORKTREE_ROOT;
    else process.env.BLAME_CLOUD_WORKTREE_ROOT = worktrees;
    older?.close();
    leaving?.close();
    for (const each of apps) each.close();
    for (const link of links) link.destroy();
    listener.close();
    process.env.PATH = path;
    await rm(directory, { recursive: true, force: true });
  }
});
