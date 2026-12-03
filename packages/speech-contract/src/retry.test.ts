import assert from "node:assert/strict";
import test from "node:test";
import { requestSpeechTranscription } from "./retry.js";

const mai = "microsoft/mai-transcribe-2";
const gpt = "openai/gpt-transcribe";

async function run(model: string, statuses: number[], retryAfter?: string) {
  const asked: string[] = [];
  const waits: number[] = [];
  const retried: string[] = [];
  const result = await requestSpeechTranscription({
    model,
    onRetry: (failure) => {
      retried.push(`${failure.model} ${failure.response.status}`);
    },
    send: async (next) => {
      const status = statuses[asked.push(next) - 1];
      return new Response("{}", {
        headers: retryAfter ? { "Retry-After": retryAfter } : {},
        status,
      });
    },
    wait: async (milliseconds) => {
      waits.push(milliseconds);
    },
  });
  return {
    asked,
    model: result.model,
    retried,
    status: result.response.status,
    waits,
  };
}

test("asks a busy model once more after a short wait", async () => {
  const result = await run(mai, [429, 200]);
  assert.deepEqual(result.asked, [mai, mai]);
  assert.deepEqual(result.waits, [1_000]);
  assert.equal(result.status, 200);
});

test("falls back to the default model when the chosen one stays busy", async () => {
  const result = await run(mai, [429, 503, 200]);
  assert.deepEqual(result.asked, [mai, mai, gpt]);
  assert.deepEqual(result.retried, [`${mai} 429`, `${mai} 503`]);
  assert.equal(result.model, gpt);
  assert.deepEqual(result.waits, [1_000]);
});

test("returns the last answer when nothing works", async () => {
  const result = await run(mai, [429, 429, 429]);
  assert.equal(result.status, 429);
  assert.equal(result.asked.length, 3);
});

test("has no other model to try after the default one", async () => {
  assert.deepEqual((await run(gpt, [502, 502])).asked, [gpt, gpt]);
});

test("does not retry what a retry cannot fix", async () => {
  for (const status of [400, 401, 402, 404, 413, 504]) {
    assert.deepEqual((await run(mai, [status])).asked, [mai]);
  }
});

test("waits as long as asked, within a limit", async () => {
  assert.deepEqual((await run(mai, [429, 200], "2")).waits, [2_000]);
  assert.deepEqual((await run(mai, [429, 200], "600")).waits, [5_000]);
});
