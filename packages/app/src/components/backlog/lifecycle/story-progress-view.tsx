import {
  CheckIcon,
  CircleAlertIcon,
  CircleDashedIcon,
  ClockIcon,
  LoaderCircleIcon,
  RotateCwIcon,
} from "lucide-react"

import type { UserStory } from "@/components/backlog/data/backlog-data"
import type {
  StoryProgress,
  StoryProgressStep,
} from "@/components/backlog/lifecycle/story-progress"
import { formatStepDuration } from "@/components/backlog/drawer/preview-start-steps"
import { Button } from "@/components/ui/button"
import { usePlatform } from "@/context/platform"
import { useNow } from "@/hooks/use-now"
import { reportError } from "@/lib/report-error"
import { cn } from "@/lib/utils"

// What a story goes through, shown the same wherever it runs: one line on
// its card, the steps of its start in its drawer.

/** On the card: what happens now, and how far its start is. */
export function StoryProgressLine({ progress }: { progress: StoryProgress }) {
  if (!progress.text && !progress.error) return null
  return (
    <div className="grid gap-1.5 text-xs font-medium">
      {progress.error ? (
        <p
          className="line-clamp-3 break-words text-destructive"
          title={progress.error}
        >
          {progress.error}
        </p>
      ) : null}
      {progress.text ? (
        <p
          className={cn(
            "flex min-w-0 items-start gap-1.5",
            progressColor(progress)
          )}
          title={progress.text}
        >
          <ProgressIcon progress={progress} className="mt-0.5 size-3" />
          <span className="line-clamp-2 min-w-0 break-words">
            {progress.text}
          </span>
        </p>
      ) : null}
      {progress.steps ? <StepBar steps={progress.steps} /> : null}
    </div>
  )
}

/** In the drawer: the same, with each step of the start and what can be done. */
export function StoryProgressPanel({
  progress,
  story,
}: {
  progress: StoryProgress
  story: Pick<UserStory, "id">
}) {
  const engine = usePlatform().engine
  if (!progress.text && !progress.error) return null
  return (
    <section
      aria-label="Story progress"
      className="mx-auto grid w-full max-w-4xl animate-in gap-3 rounded-xl border bg-muted/20 p-4 duration-300 fade-in-0 motion-reduce:animate-none"
      data-story-stage={progress.stage}
    >
      {progress.error ? (
        <p
          className="max-h-40 overflow-auto text-sm break-words text-destructive"
          role="alert"
        >
          {progress.error}
        </p>
      ) : null}
      {/* Said once when it changes: the time beside a step is left out. */}
      <div
        className={cn(
          "flex min-h-7 items-center justify-between gap-3",
          // Its steps show the current one.
          progress.steps && "sr-only"
        )}
      >
        <p
          className={cn(
            "flex min-w-0 items-center gap-2 text-sm font-medium",
            progressColor(progress)
          )}
          role="status"
        >
          <ProgressIcon progress={progress} className="size-4" />
          <span className="min-w-0 break-words">{progress.text}</span>
        </p>
        {progress.retry && engine ? (
          <Button
            size="sm"
            type="button"
            variant="outline"
            onClick={() =>
              void engine
                .call("storyRetry", { storyId: story.id })
                .catch((error: unknown) =>
                  reportError("Couldn't start the story", error)
                )
            }
          >
            <RotateCwIcon />
            Try again now
          </Button>
        ) : null}
      </div>
      {progress.steps ? (
        <StepList since={progress.since} steps={progress.steps} />
      ) : null}
    </section>
  )
}

function StepBar({ steps }: { steps: readonly StoryProgressStep[] }) {
  return (
    <div aria-hidden="true" className="flex gap-1">
      {steps.map((step) => (
        <span
          key={step.id}
          className={cn(
            "h-1 flex-1 rounded-full transition-colors duration-500 motion-reduce:transition-none",
            step.state === "done" && "bg-blue-500/70",
            step.state === "current" &&
              "animate-pulse bg-blue-500/45 motion-reduce:animate-none",
            step.state === "next" && "bg-foreground/10"
          )}
        />
      ))}
    </div>
  )
}

function StepList({
  since,
  steps,
}: {
  /** When the current step began, when it is known. */
  since?: number
  steps: readonly StoryProgressStep[]
}) {
  return (
    <ol className="grid gap-2 text-sm">
      {steps.map((step) => (
        <li
          key={step.id}
          aria-current={step.state === "current" ? "step" : undefined}
          className={cn(
            "flex items-center gap-2",
            step.state === "current" ? "font-medium" : "text-muted-foreground"
          )}
        >
          {step.state === "done" ? (
            <CheckIcon aria-hidden="true" className="size-3.5 shrink-0" />
          ) : step.state === "current" ? (
            <LoaderCircleIcon
              aria-hidden="true"
              className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
            />
          ) : (
            <CircleDashedIcon
              aria-hidden="true"
              className="size-3.5 shrink-0 opacity-60"
            />
          )}
          <span className="min-w-0 flex-1 truncate">{step.label}</span>
          {step.state === "current" && since !== undefined ? (
            <StepTime since={since} />
          ) : null}
        </li>
      ))}
    </ol>
  )
}

// Its own component: only it renders again each second.
function StepTime({ since }: { since: number }) {
  const now = useNow()
  return (
    <span
      aria-hidden="true"
      className="shrink-0 text-xs text-muted-foreground tabular-nums"
    >
      {formatStepDuration(now - since)}
    </span>
  )
}

function ProgressIcon({
  className,
  progress,
}: {
  className?: string
  progress: StoryProgress
}) {
  const Icon = progress.attention
    ? CircleAlertIcon
    : progress.busy
      ? LoaderCircleIcon
      : ClockIcon
  return (
    <Icon
      aria-hidden="true"
      className={cn(
        "shrink-0",
        !progress.attention &&
          progress.busy &&
          "animate-spin motion-reduce:animate-none",
        className
      )}
    />
  )
}

function progressColor(progress: StoryProgress) {
  return progress.attention
    ? "text-amber-700 dark:text-amber-300"
    : "text-muted-foreground"
}
