import type { PreviewLifecycleState } from "@blame/agent-runtime"
import { CheckIcon, LoaderCircleIcon } from "lucide-react"
import * as React from "react"

import { useNow } from "@/hooks/use-now"
import {
  formatStepDuration,
  nextPreviewStartHistory,
  previewPhaseLabel,
  previewStepDuration,
  type PreviewStartHistory,
} from "./preview-start-steps"

const visibleSteps = 5

/** A start, step by step: shown from the moment it is asked for. */
export function PreviewInitializationState({
  lifecycle,
  managed,
  opening,
  waking,
}: {
  /** The last one told: it may still be the one from before the start. */
  lifecycle?: PreviewLifecycleState
  /** Its session says when each of its phases began. */
  managed: boolean
  /** The start is done: its page loads. */
  opening: boolean
  /** Its sandbox sleeps, and is being woken. */
  waking: boolean
}) {
  const told = lifecycle?.status === "pending" ? lifecycle : undefined
  const label = opening
    ? "Opening the page"
    : waking && !told
      ? previewPhaseLabel("resuming", managed)
      : (told?.step ?? previewPhaseLabel(told?.phase, managed))
  const since = told ? Date.parse(told.since) : Number.NaN
  const sinceKnown = Number.isFinite(since) ? since : undefined
  const startedAt = managed ? undefined : sinceKnown
  const now = useNow()
  const [history, setHistory] = React.useState<PreviewStartHistory>({
    steps: [],
  })
  const next = nextPreviewStartHistory(
    history,
    // A managed session's time is its phase's: this screen is the attempt.
    managed || opening
      ? (history.attempt ?? "start")
      : (told?.since ?? "start"),
    label,
    now,
    managed && !opening ? { step: sinceKnown } : { attempt: startedAt }
  )
  if (next !== history) setHistory(next)
  const hidden = Math.max(0, next.steps.length - visibleSteps)
  return (
    // No background of its own: its frame's, or the launch clouds behind.
    <div className="flex h-full w-full flex-col items-center justify-center gap-5 p-8 text-center">
      <div className="space-y-1">
        <h3 className="font-heading text-lg font-semibold">
          Starting the preview
        </h3>
        {/* Over the clouds, whose blues leave a muted text unreadable. */}
        <p className="text-sm text-foreground/80">
          Its page opens here as soon as it answers.
        </p>
      </div>
      {/* Each step is said once: the times beside them are left out. */}
      <p className="sr-only" role="status">
        {label}
      </p>
      <ol className="flex w-full max-w-sm flex-col gap-1.5 text-left text-sm">
        {next.steps.slice(hidden).map((step, position) => {
          const index = hidden + position
          const done = index < next.steps.length - 1
          const duration = previewStepDuration(next.steps, index, now)
          return (
            <li
              key={`${index}-${step.label}`}
              className="flex items-center gap-2 data-[done=true]:text-foreground/80"
              data-done={done}
            >
              {done ? (
                <CheckIcon aria-hidden="true" className="size-3.5 shrink-0" />
              ) : (
                <LoaderCircleIcon
                  aria-hidden="true"
                  className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
                />
              )}
              <span className="min-w-0 flex-1 truncate">{step.label}</span>
              {duration === undefined ? null : (
                <span className="shrink-0 text-xs text-foreground/80 tabular-nums">
                  {formatStepDuration(duration)}
                </span>
              )}
            </li>
          )
        })}
      </ol>
      {/* Its place is kept: the steps above do not move when it is known. */}
      <p className="min-h-4 text-xs text-foreground/80 tabular-nums">
        {startedAt === undefined
          ? null
          : `Started ${formatStepDuration(now - startedAt)} ago`}
      </p>
    </div>
  )
}
