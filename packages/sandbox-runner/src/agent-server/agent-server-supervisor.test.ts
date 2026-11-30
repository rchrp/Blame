import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { agentServerSandbox } from "@blame/preview-runtime";
import type { GatewayRoute } from "../gateway/http-forwarder.js";
import { initialRuntimeState } from "../runtime-state.js";
import {
  AgentServerSupervisor,
  agentServerBrowser,
  agentServerState,
} from "./agent-server-supervisor.js";

const routeId = "b".repeat(40);
const state = { generation: 3, sessionId: "preview-session" };
const api = { url: "https://api.blame.so/api/v1", token: "server-token" };
const storyId = "story-1";
const capabilityPublicKey = generateKeyPairSync("ed25519")
  .publicKey.export({ type: "spki", format: "pem" })
  .toString();

async function supervisor() {
  const directory = await mkdtemp(join(tmpdir(), "blame-agent-server-"));
  const alive = new Set<number>();
  const spawned: number[] = [];
  const gateways: GatewayRoute[][] = [];
  const keys: string[] = [];
  const mounts: string[] = [];
  let nextPid = 100;
  const paths = {
    config: join(directory, "home", "cloud.json"),
    home: join(directory, "home"),
    pid: join(directory, "agent-server.pid"),
    root: directory,
  };
  await writeFile(join(directory, "version"), "1.3.5-beta.4\n");
  const servers = new AgentServerSupervisor({
    identity: async () => ({
      uid: process.getuid?.() ?? 0,
      gid: process.getgid?.() ?? 0,
    }),
    gateway: {
      start: async ({ publicKeyPem, routes }) => {
        keys.push(publicKeyPem);
        gateways.push(routes);
      },
      stop: async () => undefined,
    },
    spawnServer: async () => {
      nextPid += 1;
      alive.add(nextPid);
      spawned.push(nextPid);
      return nextPid;
    },
    alive: (pid) => alive.has(pid),
    waitForServer: async () => undefined,
    mountStory: async (story) => void mounts.push(story),
    paths,
  });
  return { directory, alive, spawned, gateways, keys, mounts, paths, servers };
}

test("the agent's server starts once, behind its gateway, with its config for its user only", async () => {
  const { directory, spawned, gateways, keys, mounts, paths, servers } =
    await supervisor();
  try {
    const first = await servers.start(state, {
      api,
      storyId,
      routeId,
      capabilityPublicKey,
    });
    // Its story's path to the workspace, at each start.
    assert.deepEqual(mounts, [storyId]);
    assert.equal(first.started, true);
    assert.equal(first.running, true);
    assert.equal(first.version, "1.3.5-beta.4");
    assert.equal(first.sandboxPort, agentServerSandbox.gatewayPort);
    assert.deepEqual(JSON.parse(await readFile(paths.config, "utf8")), {
      api,
      runner: "cloud:story-1",
      websocketPort: agentServerSandbox.websocketPort,
    });
    assert.equal((await stat(paths.config)).mode & 0o777, 0o600);
    // Its gateway checks the capabilities of the key the API gave.
    assert.deepEqual(keys, [capabilityPublicKey]);
    assert.deepEqual(gateways[0], [
      {
        sessionId: "preview-session",
        routeId,
        serviceId: agentServerSandbox.serviceId,
        endpointId: agentServerSandbox.endpointId,
        generation: 3,
        logicalPort: agentServerSandbox.websocketPort,
        sandboxPort: agentServerSandbox.gatewayPort,
        targetHost: "127.0.0.1",
        targetPort: agentServerSandbox.websocketPort,
      },
    ]);
    // A second wake keeps the running server and its turn, whatever it
    // says; without an API, only a running server is reached.
    const again = await servers.start(state, {
      api: { ...api, token: "new-token" },
      storyId,
      routeId,
      capabilityPublicKey,
    });
    assert.equal(again.started, false);
    const reached = await servers.start(state, {
      storyId,
      routeId,
      capabilityPublicKey,
    });
    assert.equal(reached.started, false);
    assert.equal(spawned.length, 1);
    assert.match(await readFile(paths.config, "utf8"), /server-token/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("a server that is not running needs its API to start", async () => {
  const { directory, servers } = await supervisor();
  try {
    await assert.rejects(
      servers.start(state, { storyId, routeId, capabilityPublicKey }),
      { runnerCode: "INVALID_AGENT_SERVER" },
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("a server that died is started again", async () => {
  const { directory, alive, spawned, servers } = await supervisor();
  try {
    await servers.start(state, {
      api,
      storyId,
      routeId,
      capabilityPublicKey,
    });
    alive.clear();
    assert.equal((await servers.status()).running, false);
    const restarted = await servers.start(state, {
      api,
      storyId,
      routeId,
      capabilityPublicKey,
    });
    assert.equal(restarted.started, true);
    assert.equal(spawned.length, 2);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("the agent's server refuses an API that is not HTTPS, an empty token, a bad route or no gateway key", async () => {
  const { directory, servers, spawned } = await supervisor();
  try {
    for (const request of [
      { api: { url: "http://api.blame.so", token: "t" }, storyId, routeId },
      {
        api: { url: "https://user:pass@api.blame.so", token: "t" },
        storyId,
        routeId,
      },
      { api: { url: "https://api.blame.so", token: "" }, storyId, routeId },
      { api: { url: "https://api.blame.so", token: "a b" }, storyId, routeId },
      { api, storyId: "../other", routeId },
      { api, storyId, routeId: "not-a-route" },
    ])
      await assert.rejects(servers.start(state, request), {
        runnerCode: "INVALID_AGENT_SERVER",
      });
    // Without its gateway's key, nothing starts: it would run unreachable.
    for (const key of [undefined, "", "-----BEGIN PUBLIC KEY-----\nno"])
      await assert.rejects(
        servers.start(state, {
          api,
          storyId,
          routeId,
          capabilityPublicKey: key,
        }),
        { runnerCode: "GATEWAY_KEY_MISSING" },
      );
    assert.equal(spawned.length, 0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("a new sandbox, which no preview prepared, takes its session from its agent's start", () => {
  const started = agentServerState(initialRuntimeState(), {
    sessionId: "session-1",
    generation: 0,
  });
  assert.equal(started.sessionId, "session-1");
  assert.equal(started.generation, 0);
  // Its preview is still to prepare.
  assert.equal(started.prepared, false);
  // Woken again, then with its preview prepared: the same session.
  assert.equal(
    agentServerState(started, { sessionId: "session-1", generation: 2 })
      .generation,
    2,
  );
  for (const request of [
    {},
    { sessionId: "", generation: 0 },
    { sessionId: "session-1" },
    { sessionId: "another-session", generation: 3 },
    { sessionId: "session-1", generation: 1 },
  ])
    assert.throws(
      () =>
        agentServerState(
          { ...initialRuntimeState(), sessionId: "session-1", generation: 2 },
          request,
        ),
      { runnerCode: "INVALID_SESSION_CONTEXT" },
    );
});

test("the agent's server is given the headless Chromium the image pins", () => {
  const dockerfile = readFileSync(
    new URL("../../Dockerfile", import.meta.url),
    "utf8",
  );
  const lines = dockerfile.split("\n");
  for (const [name, value] of Object.entries(agentServerBrowser))
    assert.ok(lines.includes(`ENV ${name}=${value}`), `ENV ${name}=${value}`);
  assert.ok(
    dockerfile.includes(
      `mv /tmp/chrome-headless-shell-linux64 ${dirname(agentServerBrowser.BLAME_HEADLESS_CHROME)} `,
    ),
    "The image installs the browser where the server looks for it",
  );
  // Like every download of the image, the browser is pinned by checksum.
  assert.match(dockerfile, /^ARG CHROMIUM_SHA256=[a-f0-9]{64}$/m);
  assert.ok(
    dockerfile.includes(
      'echo "${CHROMIUM_SHA256}  /tmp/chromium.zip" | sha256sum --check --strict',
    ),
  );
});

test("when its server or its gateway fails, neither is left running", async () => {
  for (const failing of ["server", "gateway"] as const) {
    const { directory, paths, servers: ignored } = await supervisor();
    void ignored;
    const running = new Set<string>();
    const order: string[] = [];
    const later = (ms: number) =>
      new Promise<void>((resolve) => setTimeout(resolve, ms));
    const servers = new AgentServerSupervisor({
      identity: async () => ({
        uid: process.getuid?.() ?? 0,
        gid: process.getgid?.() ?? 0,
      }),
      gateway: {
        // The one that does not fail takes longer to start.
        start: async () => {
          if (failing === "gateway") throw new Error("its port is taken");
          await later(30);
          running.add("gateway");
          order.push("gateway started");
        },
        stop: async () => {
          running.delete("gateway");
          order.push("gateway stopped");
        },
      },
      spawnServer: async () => 4242,
      alive: () => false,
      waitForServer: async () => {
        if (failing === "server") throw new Error("it did not listen");
        await later(30);
        order.push("server listened");
      },
      mountStory: async () => undefined,
      paths,
    });
    try {
      await assert.rejects(
        servers.start(state, { api, storyId, routeId, capabilityPublicKey }),
        { runnerCode: "AGENT_SERVER_START_FAILED" },
      );
      assert.equal(order.at(-1), "gateway stopped");
      assert.deepEqual([...running], []);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
});
