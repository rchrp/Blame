import type { UserStoryAgentUsage } from "@/components/backlog/data/backlog-data"

// How fast the model wrote a turn's replies, on average: the tokens it
// wrote over the time it spent writing them (reading the prompt left out).

export type ReplySpeed = { tokens: number; seconds: number }

// Below this, the reply came in one piece (a provider that does not
// stream) or was too short to time: no speed is shown.
const minimumMs = 250
const minimumTokens = 16

export function replySpeed(
  usage: UserStoryAgentUsage | null | undefined
): ReplySpeed | undefined {
  const tokens = usage?.generatedTokens ?? 0
  const ms = usage?.generationMs ?? 0
  if (tokens < minimumTokens || ms < minimumMs) return undefined
  return { tokens, seconds: ms / 1000 }
}

/** "42 tok/s", "7.4 tok/s". */
export function formatReplySpeed(speed: ReplySpeed) {
  const rate = speed.tokens / speed.seconds
  return `${rate < 10 ? rate.toFixed(1) : Math.round(rate)} tok/s`
}

export function describeReplySpeed(speed: ReplySpeed) {
  const seconds =
    speed.seconds < 10 ? speed.seconds.toFixed(1) : Math.round(speed.seconds)
  return `${formatReplySpeed(speed)} on average: ${speed.tokens.toLocaleString("en")} tokens written in ${seconds} s`
}
