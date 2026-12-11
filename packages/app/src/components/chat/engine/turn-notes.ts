// What a turn's records say about how it went, apart from its steps: the
// work that stands unchecked, how a stopped turn ended. One short line each,
// for the shared timeline (transcript-conversation.ts).

import { unverifiedChecks } from "@blame/engine-client/transcript"
import type {
  Transcript,
  TranscriptItem,
  TurnView,
} from "@blame/engine-client/transcript"
import type { ErrorKind } from "@blame/engine-client"

/**
 * Why the turn's work stands without a check covering it, in one line: the
 * engine accepted it unverified, or the checks still failed when it stopped.
 * A check that could not start (its program missing) "did not run".
 */
export function unverifiedNote(
  turn: TurnView,
  items: readonly TranscriptItem[]
): string | undefined {
  const failing = unverifiedChecks(turn)
  const outcome = turn.outcome
  const reason = failing
    ? `${failing
        .split(", ")
        .map((task) => `\`${task}\``)
        .join(", ")} did not pass on the final source.`
    : outcome?.status === "completed" && outcome.unverified
      ? personReason(outcome.unverified.reason)
      : undefined
  if (!reason) return undefined
  const notRun = checkNotRun(items, turn.turn)
  if (!notRun || !/did not pass/u.test(reason)) return reason
  return `${reason.replace(/did not pass/u, "did not run").replace(/\.$/u, "")} (${notRun}).`
}

/** The engine's reason, without the sentence meant for the model. */
function personReason(reason: string) {
  return reason
    .split(/(?<=\.)\s+/u)
    .filter((sentence) => !sentence.startsWith("Checks that would count"))
    .join(" ")
}

/**
 * A check of the turn's last round of checks whose program could not start
 * ("spawn uv ENOENT"): it never ran, so it did not fail either.
 */
function checkNotRun(items: readonly TranscriptItem[], turn: string) {
  const checks = items.filter(
    (item) =>
      item.kind === "tool_call" &&
      item.turn === turn &&
      item.name === "run_task" &&
      Boolean(item.result)
  )
  const last = checks.at(-1)?.seq
  for (const check of checks) {
    if (check.seq !== last || check.kind !== "tool_call") continue
    const text = (check.result ?? [])
      .map((block) => (block.type === "text" ? block.text : ""))
      .join("\n")
    const spawn = /spawn \S+ E(?:NOENT|NOEXEC|ACCES)/u.exec(text)?.[0]
    if (spawn) return spawn
  }
  return undefined
}

/** How a stopped turn ended, for the line that closes it. */
export type TurnEnding = {
  /** Stopped by the person, or cut short when Blame (its engine) stopped. */
  kind: "stopped" | "cut"
  at: string
}

/**
 * A turn that stopped before it finished ends on a line that says so, not
 * on its last words: those stay in its work log. A failed turn ends on its
 * error already.
 */
export function turnEnding(
  turn: TurnView,
  items: readonly TranscriptItem[]
): TurnEnding | undefined {
  if (turn.status !== "interrupted") return undefined
  const recovered = items.some(
    (item) => item.kind === "notice" && item.code === "recovered"
  )
  return {
    kind: recovered ? "cut" : "stopped",
    at: new Date(turn.endedAtMs ?? turn.startedAtMs).toISOString(),
  }
}

/**
 * Whether the turn's last words are its reply: not when it was stopped or
 * an error ended it first. An agent that stopped without finishing still
 * spoke last (the turn says it is not finished).
 */
export function turnAnswered(turn: TurnView) {
  return turn.status !== "interrupted" && turn.outcome?.status !== "failed"
}

/** What the running turn waits on now, from the engine's live activity. */
export type TurnLiveStatus =
  | { kind: "waiting" | "compacting"; since: string }
  | {
      kind: "retrying"
      /** When the request goes again. */
      at: string
      attempt: number
      /** What failed, in a few words ("connection lost"). */
      reason: string
      /** How long the Mac slept through the request, when that is why. */
      asleepMs?: number
    }
  | { kind: "rewinding" }

export function liveStatus(
  transcript: Transcript,
  turn: TurnView,
  items: readonly TranscriptItem[],
  /** What went wrong, in a few words ("Connection lost"). */
  errorTitle: (kind: ErrorKind) => string
): TurnLiveStatus | undefined {
  if (transcript.runningTurn !== turn.turn) return undefined
  const activity = transcript.activity
  // The request went out after the last thing the turn recorded.
  const since = new Date(
    Math.max(
      turn.startedAtMs,
      ...items.map((item) =>
        item.kind === "tool_call" ? (item.finishedAtMs ?? item.atMs) : item.atMs
      )
    )
  ).toISOString()
  switch (activity.state) {
    case "waiting":
    case "compacting":
      return { kind: activity.state, since }
    case "rewinding":
      return { kind: "rewinding" }
    case "retrying": {
      const failure = items.findLast((item) => item.kind === "request_failed")
      if (failure?.kind !== "request_failed") return undefined
      const asleepMs = asleepFor(failure.error.message)
      return {
        kind: "retrying",
        at: new Date(failure.atMs + activity.in_ms).toISOString(),
        attempt: failure.attempt + 1,
        reason: errorTitle(failure.error.kind).toLowerCase(),
        ...(asleepMs ? { asleepMs } : {}),
      }
    }
    default:
      return undefined
  }
}

/** "The machine was asleep for about 916s while waiting for the model." */
export function asleepFor(message: string) {
  const seconds = /asleep for about (\d+)\s*s/u.exec(message)?.[1]
  return seconds ? Number(seconds) * 1000 : undefined
}

/** "41 s", "16 min", "1 h 05". */
export function spanLabel(ms: number) {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 60) return `${seconds} s`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} min`
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")}`
}
