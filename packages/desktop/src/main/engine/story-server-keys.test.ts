import assert from "node:assert/strict";
import test from "node:test";
import { keyForServer } from "./story-server-keys.ts";

const deviceKey = {
  id: "device:1",
  providerId: "anthropic",
  label: "work",
  authMethod: "api-key" as const,
  apiKey: "sk-device",
  baseUrl: null,
};

test("a server gets this computer's key for the provider and label of its story", async () => {
  const asked: unknown[] = [];
  const key = await keyForServer(
    { providerId: "anthropic", label: "work" },
    {
      device: async (input) => {
        asked.push(input);
        return deviceKey;
      },
      api: () => undefined,
    },
  );
  assert.deepEqual(asked, [{ providerId: "anthropic", label: "work" }]);
  assert.equal(key?.apiKey, "sk-device");
  assert.equal(key?.label, "work");
});

test("a key the account keeps is read with the app's own token, never handed over", async () => {
  const requests: Array<{ url: string; body: unknown; auth: string | null }> =
    [];
  const key = await keyForServer(
    { providerId: "openai" },
    {
      device: async () => null,
      api: () => ({ url: "https://api.example.test/api/v1", token: "app" }),
      fetch: (async (url: string, init: RequestInit) => {
        requests.push({
          url,
          body: JSON.parse(String(init.body)),
          auth: new Headers(init.headers).get("Authorization"),
        });
        return new Response(
          JSON.stringify({
            data: {
              id: "c1",
              providerId: "openai",
              label: "default",
              apiKey: "sk-account",
              baseUrl: "https://proxy.example.test",
            },
          }),
        );
      }) as typeof fetch,
    },
  );
  assert.deepEqual(requests, [
    {
      url: "https://api.example.test/api/v1/providers/credentials/resolve",
      body: { providerId: "openai" },
      auth: "Bearer app",
    },
  ]);
  assert.equal(key?.apiKey, "sk-account");
  assert.equal(key?.baseUrl, "https://proxy.example.test");
  assert.ok(!JSON.stringify(key).includes("Bearer"));
});

test("subscriptions and sign-ins stay on this computer", async () => {
  const deps = {
    device: async () => ({
      ...deviceKey,
      providerId: "chatgpt",
      authMethod: "oauth" as const,
      oauthCredentials: { access: "a", refresh: "r", expires: 1 },
    }),
    api: () => undefined,
  };
  assert.equal(await keyForServer({ providerId: "chatgpt" }, deps), null);
  assert.equal(await keyForServer({ providerId: "claude-code" }, deps), null);
  // A sign-in under another provider's name does not go either.
  assert.equal(await keyForServer({ providerId: "openai" }, deps), null);
  assert.equal(await keyForServer({}, deps), null);
});
