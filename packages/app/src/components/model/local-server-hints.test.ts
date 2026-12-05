import assert from "node:assert/strict"
import test from "node:test"

import {
  contextHints,
  isLocalBaseUrl,
  localServerAddress,
  localServerSummary,
} from "./local-server-hints.ts"

test("a model loaded with too little context says how to raise it", () => {
  const server = {
    kind: "llama.cpp" as const,
    baseUrl: "http://127.0.0.1:8080/v1",
    models: [
      { id: "small", contextWindow: 8_192 },
      { id: "roomy", contextWindow: 131_072 },
    ],
  }
  assert.deepEqual(contextHints(server, ["small", "roomy"]), [
    "small runs with 8K tokens of context, and an agent needs about 64K: restart llama-server with -c 65536.",
  ])
  // A model left out of the connection is not warned about.
  assert.deepEqual(contextHints(server, ["roomy"]), [])
  assert.equal(localServerAddress(server), "localhost:8080")
  assert.equal(localServerSummary(server), "2 models")
  assert.equal(
    localServerSummary({ ...server, models: [server.models[1]!] }),
    "roomy · 128K context"
  )
})

test("an Ollama model of unknown context is warned about, a llama.cpp one is not", () => {
  const models = [{ id: "qwen3:32b" }]
  assert.match(
    contextHints(
      { kind: "ollama", baseUrl: "http://127.0.0.1:11434/v1", models },
      ["qwen3:32b"]
    )[0]!,
    /OLLAMA_CONTEXT_LENGTH=65536/
  )
  assert.deepEqual(
    contextHints(
      { kind: "llama.cpp", baseUrl: "http://127.0.0.1:8080/v1", models },
      ["qwen3:32b"]
    ),
    []
  )
})

test("a key is optional only for a server on this computer", () => {
  assert.equal(isLocalBaseUrl("http://localhost:8080/v1"), true)
  assert.equal(isLocalBaseUrl(" http://127.0.0.1:1234/v1 "), true)
  assert.equal(isLocalBaseUrl("https://api.example.com/v1"), false)
  assert.equal(isLocalBaseUrl("not a url"), false)
})
