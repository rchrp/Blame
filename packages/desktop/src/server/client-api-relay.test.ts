import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ClientApiRelay } from "./client-api-relay.ts";

test("the app's API is reached at one port of the server, wherever the app forwards it", async () => {
  const directory = await mkdtemp(join(tmpdir(), "blame-relay-"));
  const api = createServer((_request, response) => response.end("api"));
  await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
  const relay = await new ClientApiRelay(join(directory, "relay.json")).start();
  try {
    // No app attached: a request fails at once, and is sent again later.
    await assert.rejects(fetch(relay.url()));
    relay.point((api.address() as AddressInfo).port);
    assert.equal(await (await fetch(relay.url())).text(), "api");
    assert.ok(relay.carries(relay.url()));
    assert.ok(!relay.carries("http://127.0.0.1:1/api/v1"));
    // Started again, it keeps its port: the engine's connection stays good.
    const url = relay.url();
    await relay.close();
    const again = await new ClientApiRelay(
      join(directory, "relay.json"),
    ).start();
    assert.equal(again.url(), url);
    await again.close();
  } finally {
    await relay.close().catch(() => undefined);
    api.close();
    await rm(directory, { recursive: true, force: true });
  }
});
