import type { PreviewSessionView } from "@blame/preview-runtime"

// How long a sandbox has run, and what it cost. The API counts it, up to
// `observedAt`; the app only adds the time since then while it runs, as far
// as this window followed it: between two openings of its drawer, or while
// the API is silent, it may have slept. What was shown never goes back: an
// answer that comes out a little lower holds it until the real total catches
// up, so nothing is ever counted twice.

// An answer is read every few seconds while the time shows.
const followedMs = 15_000
// The most that is added to a total read while nothing was followed yet: it
// may come from before the sandbox slept.
const unfollowedMs = 90_000

type SandboxUsage = NonNullable<PreviewSessionView["usage"]>

export type SandboxClock = {
  /** The total, at `at`. */
  seconds: number
  at: number
  running: boolean
  costUsd: number
  /** The most that was shown. */
  shown: number
  /** When this window last had an answer. */
  readAt: number
  /** The API's last answer, as it gave it. */
  answer: { activeSeconds: number; observedAt: number }
  /** An older API: its total leaves the run under way out. */
  leavesOutRun: boolean
}

export function nextSandboxClock(
  previous: SandboxClock | undefined,
  usage: SandboxUsage,
  running: boolean,
  now: number
): SandboxClock | undefined {
  const observedAt = Date.parse(usage.observedAt)
  if (!Number.isFinite(observedAt)) return previous
  const answer = { activeSeconds: usage.activeSeconds, observedAt }
  const unfollowed = Math.max(observedAt, now - unfollowedMs)
  if (!previous)
    return {
      answer,
      at: unfollowed,
      costUsd: usage.estimatedCostUsd,
      leavesOutRun: false,
      readAt: now,
      running,
      seconds: usage.activeSeconds,
      shown: 0,
    }
  // A late answer, after a newer one: the newer one holds.
  if (observedAt < previous.answer.observedAt)
    return { ...previous, readAt: now }
  const same = observedAt === previous.answer.observedAt
  const followed = now - previous.readAt <= followedMs
  // Awake again, with the total from before it slept: it runs from now.
  if (same && running && !previous.running)
    return { ...previous, at: now, readAt: now, running }
  // The same total once more: counted on, as far as it was followed.
  if (same && running)
    return {
      ...previous,
      at: followed ? previous.at : Math.max(previous.at, unfollowed),
      readAt: now,
    }
  const bothRunning = previous.running && running
  const leavesOutRun = apiLeavesOutRun(previous, answer, bothRunning)
  return {
    answer,
    at: followed ? observedAt : unfollowed,
    costUsd: Math.max(previous.costUsd, usage.estimatedCostUsd),
    leavesOutRun,
    readAt: now,
    running,
    seconds: leavesOutRun
      ? Math.max(
          answer.activeSeconds,
          previous.seconds +
            (bothRunning ? Math.max(0, observedAt - previous.at) / 1000 : 0)
        )
      : answer.activeSeconds,
    shown: previous.shown,
  }
}

/** The seconds to show now. */
export function sandboxClockSeconds(clock: SandboxClock, now: number) {
  const followedUntil = Math.min(now, clock.readAt + followedMs)
  const live = clock.running ? Math.max(0, followedUntil - clock.at) / 1000 : 0
  return Math.max(clock.shown, Math.floor(clock.seconds + live))
}

// An older API's total does not move between two answers more than a second
// apart while the sandbox runs; one that moves counts the run.
function apiLeavesOutRun(
  previous: SandboxClock,
  answer: SandboxClock["answer"],
  bothRunning: boolean
) {
  if (!bothRunning) return previous.leavesOutRun
  if (answer.activeSeconds > previous.answer.activeSeconds) return false
  return (
    previous.leavesOutRun ||
    answer.observedAt - previous.answer.observedAt > 1_000
  )
}

export function formatSandboxTime(seconds: number) {
  const minutes = Math.floor(seconds / 60)
  if (minutes < 1) return `${seconds}s`
  if (minutes < 60) return `${minutes}m ${twoDigits(seconds % 60)}s`
  return `${Math.floor(minutes / 60)}h ${twoDigits(minutes % 60)}m`
}

/** The cost, to the cent: nothing is said where there is none. */
export function formatSandboxCost(costUsd: number) {
  if (!(costUsd > 0)) return undefined
  return costUsd < 0.01 ? "<$0.01" : `$${costUsd.toFixed(2)}`
}

function twoDigits(value: number) {
  return String(value).padStart(2, "0")
}
