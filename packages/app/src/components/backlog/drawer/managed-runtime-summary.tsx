import * as React from "react"

import {
  noteSandboxClockShown,
  sandboxClock,
  subscribeSandboxClocks,
} from "@/components/backlog/drawer/cloud-preview-session-store"
import {
  formatSandboxCost,
  formatSandboxTime,
  sandboxClockSeconds,
} from "@/components/backlog/lifecycle/sandbox-clock"
import { useNow } from "@/hooks/use-now"

/** How long the story's sandbox has run, and what it cost. */
export function ManagedRuntimeSummary({
  asleep,
  sessionId,
}: {
  asleep: boolean
  sessionId: string
}) {
  const clock = React.useSyncExternalStore(
    subscribeSandboxClocks,
    () => sandboxClock(sessionId),
    () => undefined
  )
  const now = useNow()
  const seconds = clock ? sandboxClockSeconds(clock, now) : 0
  React.useEffect(() => {
    noteSandboxClockShown(sessionId, seconds)
  }, [seconds, sessionId])
  if (!clock) return null
  const cost = formatSandboxCost(clock.costUsd)
  return (
    <div
      className="pointer-events-auto shrink-0 rounded-full border bg-popover px-2.5 py-1.5 text-xs whitespace-nowrap text-muted-foreground tabular-nums shadow-sm"
      // A timer is not read out each second.
      role="timer"
      title="How long the sandbox has run, and its estimated cost"
    >
      <span className="preview-runtime-summary-label">
        {asleep ? "Sandbox asleep · " : "Cloud Sandbox · "}
      </span>
      {[formatSandboxTime(seconds), cost].filter(Boolean).join(" · ")}
    </div>
  )
}
