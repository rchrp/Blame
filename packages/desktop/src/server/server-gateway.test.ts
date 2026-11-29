import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { BlameServerClient } from "./server-client.ts";
import { ServerGateway } from "./server-gateway.ts";

// What only a screen has is asked of the app, even when a client that
// serves nothing (a probe, the installer) attached after it.
test("the server asks the latest client that serves it, not one that serves nothing", async () => {
  const directory = await mkdtemp(join(tmpdir(), "blame-gateway-"));
  const socket = join(directory, "server.sock");
  const gateway = new ServerGateway({
    info: { version: "test", startedAt: new Date().toISOString() },
    log: () => undefined,
  });
  const server = createServer((connection) => gateway.accept(connection));
  await new Promise<void>((resolve) => server.listen(socket, resolve));
  const app = new BlameServerClient({
    socket,
    client: { name: "Blame desktop", version: "1" },
    onRequest: (method) => ({ answeredBy: "app", method }),
  }).start();
  const probe = new BlameServerClient({
    socket,
    client: { name: "server drive", version: "1" },
  });
  try {
    await app.request("server.missing", undefined).catch(() => undefined);
    probe.start();
    await probe.request("server.missing", undefined).catch(() => undefined);
    assert.equal(gateway.attached, 2);
    assert.deepEqual(await gateway.ask("app.syncProject", {}), {
      answeredBy: "app",
      method: "app.syncProject",
    });
    app.close();
    await new Promise((resolve) => setTimeout(resolve, 100));
    await assert.rejects(gateway.ask("app.syncProject", {}), {
      code: "client_away",
    });
  } finally {
    app.close();
    probe.close();
    server.close();
    await rm(directory, { recursive: true, force: true });
  }
});
