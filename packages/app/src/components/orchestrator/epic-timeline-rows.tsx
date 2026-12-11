import * as React from "react"
import type { OrchestratorWake } from "@blame/agent-runtime/engine-protocol"
import {
  BellRingIcon,
  CheckCheckIcon,
  ChevronDownIcon,
  HourglassIcon,
} from "lucide-react"

import { userStoryDisplayId } from "@/components/backlog/data/backlog-data"
import { MarkdownMessage } from "@/components/backlog/drawer/markdown-editor"
import { ResponseImageCarousel } from "@/components/chat/screenshots/response-image-carousel"
import type { EpicBoardStory } from "@/components/orchestrator/data/epic-board"
import type { Epic } from "@/components/orchestrator/data/epic-data"
import {
  replySentence,
  wakeOutcome,
  type EpicEntry,
} from "@/components/orchestrator/data/epic-transcript"

// The rows the epic's timeline adds around the shared turns: the host's
// wakes above a turn, how the turn ended below it.

export type TimelineContext = {
  epic: Epic
  stories: ReadonlyMap<string, { story: EpicBoardStory; state: string }>
  onOpenStory: (storyId: string) => void
}

export function EventRow({
  children,
  icon,
}: {
  children: React.ReactNode
  icon: React.ReactNode
}) {
  return (
    <div className="flex items-start gap-2 px-1 py-1 text-sm text-muted-foreground [&>svg]:mt-0.5 [&>svg]:size-4 [&>svg]:shrink-0">
      {icon}
      <div className="grid min-w-0 gap-1">{children}</div>
    </div>
  )
}

export function WakeRow({
  context,
  wake,
  turnError,
}: {
  context: TimelineContext
  wake: OrchestratorWake
  // The error the turn itself ended on, shown there: not repeated here.
  turnError?: string
}) {
  if (wake.reason === "resumed")
    return (
      <EventRow icon={<BellRingIcon />}>
        {wake.cut === "pause"
          ? "The epic was resumed after its pause: the orchestrator goes on from the board."
          : wake.cut === "limit"
            ? "The model's plan has reset: the orchestrator goes on from the board."
            : "Blame was restarted while the orchestrator worked: it goes on from the board."}
      </EventRow>
    )
  if (wake.reason === "idle" && !wake.stories.length)
    return (
      <EventRow icon={<BellRingIcon />}>
        <span>
          Nothing of the epic can move by itself any more: the orchestrator
          decides what comes next.
          {wake.budget?.spent ? " The budget is spent." : null}
        </span>
        <WakeBlocked context={context} wake={wake} />
      </EventRow>
    )
  const count = wake.stories.length
  // The same error for several stories (a used-up plan) is said once.
  const errors = [
    ...new Set(
      wake.stories.flatMap((story) =>
        story.error && story.error !== turnError ? [story.error] : []
      )
    ),
  ]
  return (
    <div className="grid min-w-0 gap-2 text-sm text-muted-foreground">
      <details open className="group/reports">
        <summary className="flex w-fit cursor-pointer list-none items-center gap-1 rounded-sm outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
          {count} {count === 1 ? "story update" : "story updates"}
          <ChevronDownIcon className="size-3.5 -rotate-90 group-open/reports:rotate-0" />
        </summary>
        <ul className="mt-2 divide-y rounded-lg border border-border/70">
          {wake.stories.map((story) => {
            const said = story.error ? undefined : replySentence(story.reply)
            return (
              <li
                key={`${story.session}:${story.turn}`}
                className="grid gap-1 px-3 py-2"
              >
                <span className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                  <span>Update from</span>
                  <StoryChip
                    context={context}
                    storyRef={story.storyId}
                    fallback={story.number}
                  />
                  <span className="ml-auto text-xs">{wakeOutcome(story)}</span>
                </span>
                {said ? (
                  <span className="text-xs leading-relaxed break-words">
                    “{said}”
                  </span>
                ) : null}
              </li>
            )
          })}
        </ul>
      </details>
      {errors.map((error) => (
        <span key={error} className="break-words">
          {error}
        </span>
      ))}
      <WakeBlocked context={context} wake={wake} />
      {wake.budget?.spent && <span>The budget is spent.</span>}
    </div>
  )
}

// Queued stories only the person can start, each with why.
function WakeBlocked({
  context,
  wake,
}: {
  context: TimelineContext
  wake: OrchestratorWake
}) {
  if (!wake.blocked?.length) return null
  return (
    <>
      <span>Only you can start:</span>
      <ul className="grid gap-0.5">
        {wake.blocked.map((story) => (
          <li key={story.storyId} className="flex flex-wrap gap-x-1.5">
            <StoryChip
              context={context}
              storyRef={story.storyId}
              fallback={story.number}
            />
            <span className="text-muted-foreground">{story.reason}</span>
          </li>
        ))}
      </ul>
    </>
  )
}

// A story the row names, by its id or its number: opens it in the drawer.
export function StoryChip({
  context,
  fallback,
  storyRef,
  compact = false,
}: {
  context: TimelineContext
  fallback?: string
  storyRef: string
  // Its number only, the title as a tooltip (inside a sentence).
  compact?: boolean
}) {
  const story = context.stories.get(storyRef)?.story
  if (!story)
    return <span className="text-xs font-medium">{fallback ?? storyRef}</span>
  const number = userStoryDisplayId(story)
  return (
    <button
      className="inline-flex max-w-full min-w-0 items-baseline gap-1.5 rounded-sm text-left text-sm outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
      title={compact ? story.title : `Open ${number}`}
      type="button"
      onClick={() => context.onOpenStory(story.id)}
    >
      {compact ? (
        <span className="text-foreground tabular-nums underline decoration-border underline-offset-2">
          {number}
        </span>
      ) : (
        <>
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
            {number}
          </span>
          <span className="truncate text-foreground underline decoration-border underline-offset-2">
            {story.title}
          </span>
        </>
      )}
    </button>
  )
}

export function EndRow({
  context,
  end,
  replied,
}: {
  context: TimelineContext
  end: Extract<EpicEntry, { kind: "end" }>
  // The turn shows the orchestrator's own words: no reason under them.
  replied: boolean
}) {
  if (end.action === "wait")
    return (
      <EventRow icon={<HourglassIcon />}>
        <span className="text-foreground">Waiting for the stories</span>
        {end.reason && !replied ? <span>{end.reason}</span> : null}
      </EventRow>
    )
  // The story screenshots the orchestrator chose, loaded from the account.
  const images = end.images.length ? (
    <ResponseImageCarousel
      images={end.images.map((image) => ({ ...image, blob: true }))}
    />
  ) : null
  if (end.action === "ask")
    return (
      <div className="grid gap-2">
        <MarkdownMessage appearance="plain" markdown={end.question ?? ""} />
        {images}
      </div>
    )
  const { epic } = context
  return (
    <div className="grid gap-2 text-sm">
      <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <CheckCheckIcon className="size-4" /> Ready for your review
      </span>
      {/* The reply above already tells it: the summary would repeat it. */}
      {replied ? null : (
        <MarkdownMessage appearance="plain" markdown={end.summary ?? ""} />
      )}
      {images}
      <p className="text-muted-foreground">
        Review <code>{epic.branch ?? "the epic branch"}</code>
        {epic.targetBranch && (
          <>
            {" "}
            before merging into <code>{epic.targetBranch}</code>
          </>
        )}
        .
      </p>
    </div>
  )
}
