import assert from "node:assert/strict"
import test from "node:test"

import {
  describeReplySpeed,
  formatReplySpeed,
  replySpeed,
} from "./reply-speed.ts"

const usage = (generatedTokens?: number, generationMs?: number) => ({
  inputTokens: 0,
  outputTokens: generatedTokens ?? 0,
  totalInputTokens: 0,
  totalOutputTokens: 0,
  generatedTokens,
  generationMs,
})

test("a turn's speed is its tokens over the time spent writing them", () => {
  const speed = replySpeed(usage(1_234, 29_000))!
  assert.equal(formatReplySpeed(speed), "43 tok/s")
  assert.equal(
    describeReplySpeed(speed),
    "43 tok/s on average: 1,234 tokens written in 29 s"
  )
  assert.equal(formatReplySpeed(replySpeed(usage(74, 10_000))!), "7.4 tok/s")
})

test("no speed for an unmeasured turn, a reply in one piece or a tiny one", () => {
  assert.equal(replySpeed(undefined), undefined)
  assert.equal(replySpeed(usage()), undefined)
  assert.equal(replySpeed(usage(500, 3)), undefined)
  assert.equal(replySpeed(usage(4, 1_000)), undefined)
})
