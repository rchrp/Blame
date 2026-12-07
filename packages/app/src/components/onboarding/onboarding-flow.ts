import * as React from "react"

// First-run flow state that outlives a single screen.

const listeners = new Set<() => void>()

function emit() {
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

// Keeps the loading screen up for a short beat on start-up, so the brand
// moment reads as intentional instead of flashing for a frame.
export function useMinimumDuration(active: boolean, minimumMs: number) {
  const [startedAt] = React.useState(() => performance.now())
  const [elapsed, setElapsed] = React.useState(false)

  React.useEffect(() => {
    const remaining = minimumMs - (performance.now() - startedAt)
    if (remaining <= 0) {
      const frame = requestAnimationFrame(() => setElapsed(true))
      return () => cancelAnimationFrame(frame)
    }
    const timer = window.setTimeout(() => setElapsed(true), remaining)
    return () => window.clearTimeout(timer)
  }, [minimumMs, startedAt])

  return active || !elapsed
}

// The Blame Runtime step closes the first-run flow. The install itself
// starts with the first screen (see App); the step shows how it goes. It
// is shown once per computer, and only while the runtime is not installed
// and working.
const runtimeOfferKey = "blame.runtime-offer-done.v1"
let runtimeOfferDone = readRuntimeOfferDone()

function readRuntimeOfferDone() {
  try {
    return window.localStorage.getItem(runtimeOfferKey) === "true"
  } catch {
    return false
  }
}

export function finishRuntimeOffer() {
  if (runtimeOfferDone) return
  runtimeOfferDone = true
  try {
    window.localStorage.setItem(runtimeOfferKey, "true")
  } catch {
    // Shown again next time; harmless.
  }
  emit()
}

/** Whether this computer's first run reached its end (the Runtime step). */
export function useRuntimeOfferDone() {
  return React.useSyncExternalStore(
    subscribe,
    () => runtimeOfferDone,
    () => true
  )
}

// Phases the Runtime step has something to say about: not installed yet,
// installing, failed, broken, or not possible here. Installed (stopped,
// updating) or working: nothing.
const runtimeStepPhases = new Set([
  "checking",
  "missing",
  "installing",
  "repairing",
  "needs-repair",
  "unsupported",
])

export function useRuntimeOfferPending(phase: string) {
  const done = useRuntimeOfferDone()
  return !done && runtimeStepPhases.has(phase)
}
