import type { PreviewSessionView } from "@blame/preview-runtime"

// How long a sandbox has run, and what it cost. The API counts it, up to
// `observedAt`; the app only adds the time since then while it runs, as far
// as this window followed it: between two openings of its drawer, or while
// the API is silent, it may have slept. What was shown never goes back: an
// answer that comes out a little lower holds it until the real total catches
// up, so nothing is ever counted twice.
//
// `observedAt` is the API's clock, which this computer's may be minutes away
// from: one is never taken for the other. What sets them apart is learned
// from the answers, the freshest one telling it best.

// An answer is read every few seconds while the time shows.
const followedMs = 15_000
// The API counts anew when it is read, unless it did a moment before.
const answerAgeMs = 5_000
// The most that is added to a total that is the same once its time shows
// again: the sandbox may have slept.
const unfollowedMs = 90_000

type SandboxUsage = NonNullable<PreviewSessionView["usage"]>

export type SandboxClock = {
  /** The total, at `at`, as this computer's clock says it. */
  seconds: number
  at: number
  /** How far this computer's clock is ahead of the API's, at most. */
  ahead: number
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
  // How old the answer is, and how far apart the clocks are.
  const lag = now - observedAt
  if (!previous)
    return {
      ahead: lag,
      answer,
      at: now,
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
      at: followed ? previous.at : Math.max(previous.at, now - unfollowedMs),
      readAt: now,
    }
  // Not followed since, or older than it can be: one of the clocks was set
  // meanwhile, and what sets them apart is learned again.
  const known = Math.min(previous.ahead, lag)
  const ahead =
    followed && observedAt + known >= previous.readAt - answerAgeMs
      ? known
      : lag
  const at = observedAt + ahead
  const bothRunning = previous.running && running
  const leavesOutRun = apiLeavesOutRun(previous, answer, bothRunning)
  return {
    ahead,
    answer,
    at,
    costUsd: Math.max(previous.costUsd, usage.estimatedCostUsd),
    leavesOutRun,
    readAt: now,
    running,
    seconds: leavesOutRun
      ? Math.max(
          answer.activeSeconds,
          previous.seconds +
            (bothRunning ? Math.max(0, at - previous.at) / 1000 : 0)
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
