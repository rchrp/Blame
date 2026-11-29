import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DeviceCredentialStore } from "../main/device-credentials/device-credential-store.ts";
import { fileSecretStorage } from "./file-secret-storage.ts";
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
