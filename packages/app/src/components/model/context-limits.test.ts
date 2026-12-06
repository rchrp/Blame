import assert from "node:assert/strict"
import test from "node:test"

import {
  compactionPoint,
  compactionSettings,
  costsNothing,
  contextLimitOptions,
  effectiveContextLimit,
  modelInputLimit,
  providerInputLimit,
} from "./context-limits.ts"

const codex = {
  contextWindow: 400_000,
  id: "gpt-6.1-sol",
  maxInputTokens: 258_400,
}
const api = {
  contextWindow: 1_050_000,
  id: "gpt-6.1-sol",
  maxInputTokens: 922_000,
}

test("uses the provider's input budget, or most of the window", () => {
  assert.equal(providerInputLimit(codex), 258_400)
  assert.equal(providerInputLimit({ contextWindow: 200_000, id: "m" }), 180_000)
  assert.equal(providerInputLimit({ id: "m" }), undefined)
})

test("lets a cap reach what the model takes through another provider", () => {
  const providers = [
    { models: { [codex.id]: codex } },
    { models: { [api.id]: api } },
  ]
  assert.equal(modelInputLimit(codex, providers), 922_000)
  assert.equal(modelInputLimit({ ...codex, id: "other" }, providers), 258_400)
})

test("offers smaller caps, the provider default, then experimental ones", () => {
  const options = contextLimitOptions(258_400, 922_000)
  assert.deepEqual(
    options.map((option) => [option.tokens, option.value, option.experimental]),
    [
      [32_000, 32_000, false],
      [64_000, 64_000, false],
      [128_000, 128_000, false],
      [200_000, 200_000, false],
      [258_400, undefined, false],
      [400_000, 400_000, true],
      [600_000, 600_000, true],
      [800_000, 800_000, true],
      [922_000, 922_000, true],
    ]
  )
  assert.equal(
    contextLimitOptions(922_000, 922_000).some((option) => option.experimental),
    false
  )
})

test("never sends more than the model takes", () => {
  assert.equal(effectiveContextLimit(undefined, 922_000), undefined)
  assert.equal(effectiveContextLimit(128_000, 922_000), 128_000)
  assert.equal(effectiveContextLimit(1_000_000, 922_000), 922_000)
})

test("compacts at four fifths of a limit", () => {
  assert.equal(compactionPoint(200_000), 160_000)
  assert.equal(compactionPoint(258_400), 206_720)
})

test("compacts smartly near the provider's window, or at the picked limit", () => {
  const providers = [{ models: { [api.id]: api } }]
  assert.deepEqual(compactionSettings(undefined, codex, providers), {
    compaction: "smart",
    maxContextTokens: 258_400,
  })
  assert.deepEqual(compactionSettings(2_000_000, codex, providers), {
    compaction: "threshold",
    maxContextTokens: 922_000,
  })
})

test("a model that costs nothing compacts near its window", () => {
  const local = { contextWindow: 32_768, id: "qwen3:4b", local: true }
  const free = {
    cost: { input: 0, output: 0 },
    id: "free",
    maxInputTokens: 100_000,
  }
  assert.equal(costsNothing(local), true)
  assert.equal(costsNothing(free), true)
  assert.equal(
    costsNothing({ cost: { input: null, output: null }, id: "gw" }),
    false
  )
  assert.equal(costsNothing(codex), false)
  assert.deepEqual(compactionSettings(undefined, local, []), {
    compaction: "threshold",
    maxContextTokens: 29_491,
  })
})

test("a ChatGPT plan's ceiling bounds the cap, whatever an API key takes", () => {
  const plan = { ...codex, maxInputTokens: 475_000, inputCeiling: 828_400 }
  assert.equal(modelInputLimit(plan, [{ models: { [api.id]: api } }]), 828_400)
  const options = contextLimitOptions(475_000, 828_400)
  assert.deepEqual(
    options.filter((option) => option.experimental).map((o) => o.tokens),
    [600_000, 828_400]
  )
  assert.deepEqual(compactionSettings(undefined, plan, []), {
    compaction: "smart",
    maxContextTokens: 475_000,
  })
})
