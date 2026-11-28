import assert from "node:assert/strict";
import { duplexPair } from "node:stream";
import test from "node:test";
import { ServerCallError, ServerPeer } from "./server-protocol.ts";

function connected(
  serverOptions: ConstructorParameters<typeof ServerPeer>[1] = {},
  clientOptions: ConstructorParameters<typeof ServerPeer>[1] = {},
) {
  const [a, b] = duplexPair();
  return {
    server: new ServerPeer(a, serverOptions),
    client: new ServerPeer(b, clientOptions),
    streams: [a, b] as const,
  };
}

test("each side asks the other and gets its answer", async () => {
  const { server, client } = connected(
    { onRequest: async (method, input) => ({ method, input }) },
    { onRequest: async (method) => `${method} on the client` },
  );
  assert.deepEqual(
    await client.request("workspace:git-status", { root: "/r" }),
    {
      method: "workspace:git-status",
      input: { root: "/r" },
    },
  );
  assert.equal(
    await server.request("desktop.openExternal"),
    "desktop.openExternal on the client",
  );
});

test("a refusal reaches the asker with its code", async () => {
  const { client } = connected({
    onRequest: async () => {
      throw new ServerCallError({
        message: "No client can do that.",
        code: "client_away",
      });
    },
  });
  await assert.rejects(client.request("desktop.renderWebPage"), (error) => {
    assert.ok(error instanceof ServerCallError);
    assert.equal(error.message, "No client can do that.");
    assert.equal(error.code, "client_away");
    return true;
  });
});

test("a request nobody serves says so", async () => {
  const { client } = connected();
  await assert.rejects(
    client.request("anything"),
    /anything is not served here/,
  );
});

test("an aborted request stops the other side's work", async () => {
  let stopped: () => void;
  const stoppedThere = new Promise<void>((resolve) => (stopped = resolve));
  const { client } = connected({
    onRequest: (_method, _input, signal) =>
      new Promise((_resolve, reject) =>
        signal.addEventListener("abort", () => {
          stopped();
          reject(new Error("stopped"));
        }),
      ),
  });
  const controller = new AbortController();
  const call = client.request(
    "workspace:run-project-setup",
    {},
    controller.signal,
  );
  controller.abort(new Error("the window closed"));
  await assert.rejects(call, /the window closed/);
  await stoppedThere;
});

test("a closed connection rejects what waits and stops what runs", async () => {
  let aborted = false;
  const { client, server } = connected({
    onRequest: (_method, _input, signal) =>
      new Promise(() =>
        signal.addEventListener("abort", () => (aborted = true)),
      ),
  });
  const call = client.request("engine.call", { method: "send" });
  await new Promise((resolve) => setImmediate(resolve));
  client.close();
  await assert.rejects(call, (error) => {
    assert.ok(error instanceof ServerCallError);
    assert.equal(error.code, "disconnected");
    return true;
  });
  await server.closed;
  assert.equal(aborted, true);
  await assert.rejects(client.request("again"), /closed/);
});

test("events, greetings and split or joined lines all arrive; a bad line is only reported", async () => {
  const events: unknown[] = [];
  const invalid: string[] = [];
  const greetings: unknown[] = [];
  const [a, b] = duplexPair();
  new ServerPeer(b, {
    onEvent: (channel, payload) => events.push({ channel, payload }),
    onGreeting: (message) => greetings.push(message.kind),
    onInvalid: (reason) => invalid.push(reason),
  });
  const welcome = JSON.stringify({
    kind: "welcome",
    protocol: 1,
    server: { version: "1", pid: 1, startedAt: "" },
  });
  const event = (n: number) =>
    JSON.stringify({
      kind: "event",
      channel: "workspace:setup:event:r",
      payload: { n, text: "é" },
    });
  a.write(`${welcome}\n${event(1).slice(0, 20)}`);
  a.write(`${event(1).slice(20)}\nnot json\n\n${event(2)}\n`);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(greetings, ["welcome"]);
  assert.deepEqual(events, [
    { channel: "workspace:setup:event:r", payload: { n: 1, text: "é" } },
    { channel: "workspace:setup:event:r", payload: { n: 2, text: "é" } },
  ]);
  assert.deepEqual(invalid, ["a line that is not JSON"]);
});
