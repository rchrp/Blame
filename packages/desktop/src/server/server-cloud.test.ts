import assert from "node:assert/strict";
import test from "node:test";
import { BlameServerClient } from "./server-client.ts";
import {
  keepSandboxAwake,
  listenForApps,
  parseCloudConfig,
} from "./server-cloud.ts";
import { websocketDial } from "./server-dial.ts";
import { ServerGateway } from "./server-gateway.ts";

test("an app reaches a cloud sandbox's server by WebSocket, with headers asked for each dial", async () => {
  const gateway = new ServerGateway({
    info: { version: "test", startedAt: new Date().toISOString() },
    log: () => undefined,
  });
  gateway.serve("server.status", () => ({ id: "cloud-sandbox" }));
  const apps = await listenForApps(0, (stream) => gateway.accept(stream));
  let dials = 0;
  const client = new BlameServerClient({
    dial: websocketDial(async () => {
      dials += 1;
      return {
        url: `ws://127.0.0.1:${apps.port}/`,
        headers: { "x-blame-preview-capability": `capability-${dials}` },
      };
    }),
    client: { name: "Blame desktop", version: "1" },
    callWaitMs: 5_000,
  }).start();
  try {
    assert.deepEqual(await client.request("server.status"), {
      id: "cloud-sandbox",
    });
    assert.equal(dials, 1);
    assert.equal(gateway.attached, 1);
  } finally {
    client.close();
    await apps.close();
  }
});

test("a refused connection says why", async () => {
  const client = new BlameServerClient({
    dial: websocketDial(async () => ({ url: "ws://127.0.0.1:1/" })),
    client: { name: "Blame desktop", version: "1" },
    callWaitMs: 500,
  }).start();
  try {
    await assert.rejects(client.request("server.status"));
  } finally {
    client.close();
  }
});

test("a cloud configuration names an API, a token and a port", () => {
  assert.deepEqual(
    parseCloudConfig({
      api: { url: "https://api.blame.so/api/v1/", token: " t " },
      runner: "cloud:story-1",
      websocketPort: 4318,
    }),
    {
      api: { url: "https://api.blame.so/api/v1", token: "t" },
      runner: "cloud:story-1",
      websocketPort: 4318,
    },
  );
  assert.throws(() =>
    parseCloudConfig({
      api: { url: "file:///etc", token: "t" },
      websocketPort: 1,
    }),
  );
  assert.throws(() =>
    parseCloudConfig({
      api: { url: "https://a.test", token: "" },
      websocketPort: 1,
    }),
  );
  assert.throws(() =>
    parseCloudConfig({
      api: { url: "https://a.test", token: "t" },
      runner: "cloud:s",
      websocketPort: 0,
    }),
  );
  assert.throws(() =>
    parseCloudConfig({
      api: { url: "https://a.test", token: "t" },
      runner: "server:vps",
      websocketPort: 1,
    }),
  );
});

test("the server keeps its sandbox awake only while a turn runs, with its own token", async () => {
  const requests: Array<{ url: string; body: string; auth: string | null }> =
    [];
  let running = false;
  const awake = keepSandboxAwake(
    {
      api: { url: "https://api.blame.so/api/v1", token: "server-token" },
      runner: "cloud:story-1",
      websocketPort: 1,
    },
    async () => running,
    {
      everyMs: 60_000,
      fetch: (async (url: string, init: RequestInit) => {
        requests.push({
          url,
          body: String(init.body),
          auth: new Headers(init.headers).get("Authorization"),
        });
        return new Response("{}");
      }) as typeof fetch,
    },
  );
  try {
    await awake.tick();
    assert.deepEqual(requests, []);
    running = true;
    await awake.tick();
    assert.deepEqual(requests, [
      {
        url: "https://api.blame.so/api/v1/preview-sessions/keep-awake",
        body: JSON.stringify({ storyId: "story-1" }),
        auth: "Bearer server-token",
      },
    ]);
  } finally {
    awake.stop();
  }
});
