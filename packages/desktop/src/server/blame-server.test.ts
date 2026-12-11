import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, statSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { duplexPair } from "node:stream";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { BlameServerClient } from "./server-client.ts";
import { sshDial } from "./server-dial.ts";
import { ServerPeer, serverProtocolVersion } from "./server-protocol.ts";

// A real Blame server process, run from its sources: clients attach to its
// socket, call the workspace server, hear its events and leave, and the
// server goes on. Nothing reaches a real runtime VM.
const desktop = fileURLToPath(new URL("../../", import.meta.url));
const scratch = await realpath(await mkdtemp(join(tmpdir(), "blame-srv-")));
const env = {
  ...process.env,
  BLAME_SERVER_STATE_DIR: join(scratch, "state"),
  BLAME_SERVER_DATA_DIR: join(scratch, "data"),
  BLAME_SERVER_SOCKET: join(scratch, "state", "server.sock"),
  BLAME_SERVER_CONFIG: join(scratch, "config.json"),
  LIMA_HOME: join(scratch, "lima"),
};
const socket = env.BLAME_SERVER_SOCKET;
const children: ChildProcess[] = [];

function server(command: "serve" | "attach") {
  const child = spawn(
    process.execPath,
    [
      "--experimental-strip-types",
      "--no-warnings",
      "--import",
      "./scripts/server-source-hooks.mjs",
      "src/server/blame-server.ts",
      command,
    ],
    { cwd: desktop, env, stdio: ["pipe", "pipe", "pipe"] },
  );
  children.push(child);
  let stderr = "";
  child.stderr!.on("data", (chunk) => (stderr += String(chunk)));
  return { child, stderr: () => stderr };
}

async function until(condition: () => boolean | Promise<boolean>, ms = 20_000) {
  const deadline = Date.now() + ms;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error("Timed out");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const answers = () =>
  new Promise<boolean>((resolve) => {
    const probe = connect(socket);
    probe.once("connect", () => {
      probe.destroy();
      resolve(true);
    });
    probe.once("error", () => resolve(false));
  });

// Its ingress on, as the person would turn it on in its config.
await writeFile(
  env.BLAME_SERVER_CONFIG,
  JSON.stringify({ ingress: { enabled: true } }),
);
const daemon = server("serve");
await until(answers);

test.after(async () => {
  for (const child of children)
    if (child.exitCode === null) child.kill("SIGKILL");
  await rm(scratch, { recursive: true, force: true });
});

test("only its user can reach the socket", () => {
  assert.equal(statSync(socket).mode & 0o777, 0o600);
  assert.equal(statSync(env.BLAME_SERVER_STATE_DIR).mode & 0o777, 0o700);
});

test("its ingress, turned on, listens on its own socket for its user and asks for a story's preview", async () => {
  const ingress = join(env.BLAME_SERVER_STATE_DIR, "ingress.sock");
  await until(() => existsSync(ingress));
  assert.equal(statSync(ingress).mode & 0o777, 0o600);
  const client = new BlameServerClient({
    socket,
    client: { name: "test app", version: "1" },
  }).start();
  try {
    await assert.rejects(
      client.request("server.ingressAccess", {
        worktree: join(scratch, "nope"),
      }),
      /worktree is invalid/,
    );
    await assert.rejects(
      client.request("server.ingressAccess", {}),
      /worktree is missing/,
    );
  } finally {
    client.close();
  }
});

test("a client works in a project through the server, hears its events, and leaves it running", async () => {
  const project = join(scratch, "project");
  execFileSync("git", ["init", "-q", "-b", "main", project]);
  await writeFile(join(project, "README.md"), "# Project\n");
  const events: Array<{ channel: string; payload: unknown }> = [];
  const states: string[] = [];
  const client = new BlameServerClient({
    socket,
    client: { name: "test app", version: "1" },
    onEvent: (channel, payload) => events.push({ channel, payload }),
    onState: (state) => states.push(state),
  }).start();
  try {
    const workspace = await client.request<{
      worktree: string;
      workspaceMode: string;
    }>("workspace:create-worktree", {
      direct: true,
      repositoryRoot: project,
      runtimeProfile: "local-container",
      storyId: "story-1",
      storyReference: "S-1",
      title: "Read the project",
    });
    assert.equal(workspace.workspaceMode, "direct");
    assert.equal(workspace.worktree, project);
    assert.deepEqual(
      await client.request("workspace:list-directory", { root: project }),
      [{ name: "README.md", path: "README.md", type: "file" }],
    );
    await assert.rejects(
      client.request("workspace:read-file", { root: project, path: "../x" }),
      /Path escapes workspace/,
    );
    await assert.rejects(
      client.request("workspace:shutdown", {}),
      /no method workspace:shutdown/,
    );

    // A service's log, read from the setup log since no container runs.
    await mkdir(join(project, ".blame", "logs"), { recursive: true });
    await writeFile(
      join(project, ".blame", "logs", "setup.log"),
      "web-1  | ready\n",
    );
    const { streamId } = await client.request<{ streamId: string }>(
      "workspace:start-project-service-logs",
      { service: "web", worktree: project },
    );
    const channel = `workspace:project-service-log:${streamId}`;
    await until(
      () => events.filter((event) => event.channel === channel).length === 2,
    );
    assert.deepEqual(
      events
        .filter((event) => event.channel === channel)
        .map((event) => event.payload),
      [
        { streamId, type: "stdout", data: "web-1  | ready\n" },
        { streamId, type: "exit", data: "" },
      ],
    );
    const status = await client.request<{
      id: string;
      projectsDirectory: string;
      machine: { os: string; arch: string; gpus: unknown[] };
    }>("server.status", undefined);
    assert.deepEqual(status, {
      version: "development",
      pid: daemon.child.pid,
      clients: 1,
      // The name the stories it runs give it, kept across restarts.
      id: status.id,
      projectsDirectory: status.projectsDirectory,
      // What an epic's orchestrator placing a story here reads.
      machine: status.machine,
    });
    assert.equal(status.machine.arch, process.arch);
    assert.ok(Array.isArray(status.machine.gpus));
    assert.match(status.id, /^[a-z0-9]{12}$/);
    assert.ok(status.projectsDirectory.endsWith("/projects"));
  } finally {
    client.close();
  }
  assert.deepEqual(states.slice(0, 2), ["connecting", "connected"]);

  // The server goes on without it: the next client finds it.
  const next = new BlameServerClient({
    socket,
    client: { name: "next", version: "1" },
  }).start();
  try {
    await until(
      async () =>
        (await next.request<{ clients: number }>("server.status", undefined))
          .clients === 1,
    );
  } finally {
    next.close();
  }
});

test("a client of another protocol is refused", async () => {
  const peer = new ServerPeer(connect(socket));
  peer.send({
    kind: "hello",
    protocol: serverProtocolVersion + 1,
    client: { id: "x", name: "old", version: "0" },
  });
  await peer.closed;
});

test("a second server on the same socket refuses to start", async () => {
  const second = server("serve");
  const code = await new Promise((resolve) =>
    second.child.once("exit", resolve),
  );
  assert.equal(code, 1);
  assert.match(second.stderr(), /already runs/);
  assert.ok(await answers());
});

test("attach carries the protocol over stdio, as an SSH session does", async () => {
  const bridge = server("attach");
  const [ours, theirs] = duplexPair();
  bridge.child.stdout!.pipe(theirs);
  theirs.pipe(bridge.child.stdin!);
  const welcomed = new Promise((resolve) => {
    const peer = new ServerPeer(ours, {
      onGreeting: (message) => resolve({ peer, message }),
    });
    peer.send({
      kind: "hello",
      protocol: serverProtocolVersion,
      client: { id: "ssh", name: "over ssh", version: "1" },
    });
  });
  const { peer, message } = (await welcomed) as {
    peer: ServerPeer;
    message: { kind: string };
  };
  assert.equal(message.kind, "welcome");
  assert.equal(
    (await peer.request<{ pid: number }>("server.status")).pid,
    daemon.child.pid,
  );
  bridge.child.stdin!.end();
  await new Promise((resolve) => bridge.child.once("exit", resolve));
});

// An ssh that skips its options and runs the remote command here, as a
// login shell would on the server.
function fakeSsh(script: string) {
  const path = join(scratch, `ssh-${Math.random().toString(36).slice(2)}`);
  writeFileSync(path, `#!/bin/sh\n${script}\n`);
  chmodSync(path, 0o755);
  return path;
}

test("a client reaches the server through ssh … attach", async () => {
  const ssh = fakeSsh(`while [ "$1" = -T ] || [ "$1" = -F ] || [ "$1" = -o ]; do
  if [ "$1" = -T ]; then shift; else shift 2; fi
done
shift
exec sh -c "$*"`);
  const previous = process.env.BLAME_SERVER_SOCKET;
  process.env.BLAME_SERVER_SOCKET = socket;
  const client = new BlameServerClient({
    dial: sshDial({
      host: "server.example",
      controlPath: join(scratch, "ssh-%C"),
      ssh,
      command: [
        process.execPath,
        "--experimental-strip-types",
        "--no-warnings",
        "--import",
        join(desktop, "scripts/server-source-hooks.mjs"),
        join(desktop, "src/server/blame-server.ts"),
        "attach",
      ].join(" "),
    }),
    client: { name: "over ssh", version: "1" },
  }).start();
  try {
    const status = await client.request<{ pid: number; clients: number }>(
      "server.status",
      undefined,
    );
    assert.equal(status.pid, daemon.child.pid);
  } finally {
    client.close();
    process.env.BLAME_SERVER_SOCKET = previous;
  }
});

test("an ssh that cannot connect says why", async () => {
  // Its output closes before its reason comes, as it may on Linux.
  const ssh = fakeSsh(
    `exec 1>&-; sleep 0.3; echo "Host key verification failed." >&2; exit 255`,
  );
  const client = new BlameServerClient({
    dial: sshDial({
      host: "unknown.example",
      controlPath: join(scratch, "ssh-%C"),
      ssh,
    }),
    client: { name: "unknown host", version: "1" },
    callWaitMs: 5_000,
  }).start();
  try {
    await assert.rejects(
      client.request("server.status", undefined),
      /Host key verification failed/,
    );
  } finally {
    client.close();
  }
});

test("SIGTERM stops it and removes its sockets", async () => {
  daemon.child.kill("SIGTERM");
  const code = await new Promise((resolve) =>
    daemon.child.once("exit", resolve),
  );
  assert.equal(code, 0);
  assert.equal(existsSync(socket), false);
  assert.equal(
    existsSync(join(env.BLAME_SERVER_STATE_DIR, "ingress.sock")),
    false,
  );
});
