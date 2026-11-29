import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { agentServerSandbox } from "@blame/preview-runtime";
import type { GatewayRoute } from "../gateway/http-forwarder.js";
import {
  AgentServerSupervisor,
  agentServerBrowser,
} from "./agent-server-supervisor.js";

const routeId = "b".repeat(40);
const state = { generation: 3, sessionId: "preview-session" };
const api = { url: "https://api.blame.so/api/v1", token: "server-token" };
const storyId = "story-1";

async function supervisor() {
  const directory = await mkdtemp(join(tmpdir(), "blame-agent-server-"));
  const alive = new Set<number>();
  const spawned: number[] = [];
  const gateways: GatewayRoute[][] = [];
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
    publicKey: async () => "public key",
    gateway: {
      start: async ({ routes }) => void gateways.push(routes),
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
  return { directory, alive, spawned, gateways, mounts, paths, servers };
}

test("the agent's server starts once, behind its gateway, with its config for its user only", async () => {
  const { directory, spawned, gateways, mounts, paths, servers } =
    await supervisor();
  try {
    const first = await servers.start(state, { api, storyId, routeId });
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
    });
    assert.equal(again.started, false);
    const reached = await servers.start(state, { storyId, routeId });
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
    await assert.rejects(servers.start(state, { storyId, routeId }), {
      runnerCode: "INVALID_AGENT_SERVER",
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("a server that died is started again", async () => {
  const { directory, alive, spawned, servers } = await supervisor();
  try {
    await servers.start(state, { api, storyId, routeId });
    alive.clear();
    assert.equal((await servers.status()).running, false);
    const restarted = await servers.start(state, { api, storyId, routeId });
    assert.equal(restarted.started, true);
    assert.equal(spawned.length, 2);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("the agent's server refuses an API that is not HTTPS, an empty token or a bad route", async () => {
  const { directory, servers } = await supervisor();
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
    await assert.rejects(
      servers.start(
        { generation: 0, sessionId: "" },
        { api, storyId, routeId },
      ),
      { runnerCode: "ENGINE_NOT_PREPARED" },
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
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
