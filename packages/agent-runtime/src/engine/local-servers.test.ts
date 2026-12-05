import assert from "node:assert/strict";
import { it } from "node:test";
import { compatibleServerModels, detectLocalServers } from "./local-servers.js";

type Route = (body: unknown) => unknown;

/** A server answering the given paths with JSON, 404 elsewhere. */
function server(routes: Record<string, Route | unknown>) {
  const asked: string[] = [];
  const fetcher = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const key = `${url.host}${url.pathname}${url.search}`;
    asked.push(key);
    if (!(key in routes)) return new Response("not found", { status: 404 });
    const route = routes[key];
    const body =
      typeof route === "function"
        ? (route as Route)(init?.body ? JSON.parse(String(init.body)) : null)
        : route;
    return Response.json(body);
  }) as typeof fetch;
  return { fetcher, asked };
}

it("reads the context a llama.cpp server runs its model with, not the trained one", async () => {
  const { fetcher } = server({
    "127.0.0.1:8080/v1/models": {
      data: [{ id: "qwen3-27b", meta: { n_ctx_train: 262_144 } }],
    },
    "127.0.0.1:8080/props": {
      default_generation_settings: { n_ctx: 32_768 },
      total_slots: 1,
    },
  });
  assert.deepEqual(
    await compatibleServerModels("http://127.0.0.1:8080/v1/", "", fetcher),
    {
      kind: "llama.cpp",
      models: [{ id: "qwen3-27b", contextWindow: 32_768 }],
    },
  );
});

it("asks a llama.cpp router per model without loading it, then reads its -c", async () => {
  const { fetcher, asked } = server({
    "127.0.0.1:8080/v1/models": {
      data: [
        {
          id: "loaded",
          context_length: 262_144,
          status: { value: "loaded", args: ["llama-server", "-c", "65536"] },
        },
        {
          id: "unloaded",
          meta: null,
          status: { value: "unloaded", args: ["--ctx-size", "16384"] },
        },
      ],
    },
    "127.0.0.1:8080/props": {
      role: "router",
      model_path: "none",
      default_generation_settings: { params: {}, n_ctx: 0 },
    },
    "127.0.0.1:8080/props?model=loaded&autoload=false": {
      default_generation_settings: { n_ctx: 65_536 },
    },
  });
  const answer = await compatibleServerModels(
    "http://127.0.0.1:8080/v1",
    undefined,
    fetcher,
  );
  assert.deepEqual(answer?.models, [
    { id: "loaded", contextWindow: 65_536 },
    { id: "unloaded", contextWindow: 16_384 },
  ]);
  assert.ok(!asked.some((url) => url.includes("autoload=true")));
});

it("reads Ollama's context from ollama ps, else from the Modelfile's num_ctx", async () => {
  const { fetcher } = server({
    "127.0.0.1:11434/v1/models": {
      data: [{ id: "qwen3:32b" }, { id: "llama3:8b" }, { id: "plain:1b" }],
    },
    "127.0.0.1:11434/api/version": { version: "0.12.0" },
    "127.0.0.1:11434/api/ps": {
      models: [
        { name: "qwen3:32b", model: "qwen3:32b", context_length: 8_192 },
      ],
    },
    "127.0.0.1:11434/api/show": (body: unknown) =>
      (body as { model: string }).model === "llama3:8b"
        ? {
            parameters:
              'stop                           "<|eot_id|>"\nnum_ctx                        65536',
          }
        : { parameters: "" },
  });
  const answer = await compatibleServerModels(
    "http://127.0.0.1:11434/v1",
    undefined,
    fetcher,
  );
  assert.equal(answer?.kind, "ollama");
  assert.deepEqual(answer?.models, [
    { id: "qwen3:32b", contextWindow: 8_192 },
    { id: "llama3:8b", contextWindow: 65_536 },
    { id: "plain:1b" },
  ]);
});

it("reads LM Studio's loaded context, and nothing for a model it has not loaded", async () => {
  const { fetcher } = server({
    "127.0.0.1:1234/v1/models": { data: [{ id: "a" }, { id: "b" }] },
    "127.0.0.1:1234/api/v0/models": {
      data: [
        {
          id: "a",
          state: "loaded",
          max_context_length: 131_072,
          loaded_context_length: 40_000,
        },
        { id: "b", state: "not-loaded", max_context_length: 131_072 },
      ],
    },
  });
  const answer = await compatibleServerModels(
    "http://127.0.0.1:1234/v1",
    undefined,
    fetcher,
  );
  assert.equal(answer?.kind, "lm-studio");
  assert.deepEqual(answer?.models, [
    { id: "a", contextWindow: 40_000 },
    { id: "b" },
  ]);
});

it("reads LM Studio's native API, where each loaded instance has its context", async () => {
  const { fetcher } = server({
    "127.0.0.1:1234/v1/models": { data: [{ id: "qwen/qwen3-32b" }] },
    "127.0.0.1:1234/api/v1/models": {
      models: [
        {
          key: "qwen/qwen3-32b",
          max_context_length: 131_072,
          loaded_instances: [
            { id: "qwen/qwen3-32b", config: { context_length: 65_536 } },
          ],
        },
      ],
    },
  });
  const answer = await compatibleServerModels(
    "http://127.0.0.1:1234/v1",
    undefined,
    fetcher,
  );
  assert.deepEqual(answer, {
    kind: "lm-studio",
    models: [{ id: "qwen/qwen3-32b", contextWindow: 65_536 }],
  });
});

it("lists a plain server's ids, and nothing for one that does not answer", async () => {
  const { fetcher } = server({
    "api.example/v1/models": { data: [{ id: "gpt-x" }] },
  });
  assert.deepEqual(
    await compatibleServerModels("https://api.example/v1", "key", fetcher),
    { models: [{ id: "gpt-x" }] },
  );
  assert.equal(
    await compatibleServerModels("https://down.example/v1", "key", fetcher),
    undefined,
  );
});

it("finds the servers answering at their usual address", async () => {
  const { fetcher } = server({
    "127.0.0.1:11434/v1/models": { data: [{ id: "qwen3:32b" }] },
    "127.0.0.1:11434/api/version": { version: "0.12.0" },
    "127.0.0.1:11434/api/show": { parameters: "num_ctx 32768" },
  });
  assert.deepEqual(await detectLocalServers(fetcher), [
    {
      kind: "ollama",
      baseUrl: "http://127.0.0.1:11434/v1",
      models: [{ id: "qwen3:32b", contextWindow: 32_768 }],
    },
  ]);
});
