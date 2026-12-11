import * as React from "react"
import {
  BanIcon,
  ChevronRightIcon,
  CircleHelpIcon,
  GitMergeIcon,
  LaptopIcon,
  MessageSquareIcon,
  PencilIcon,
  PlusIcon,
  ServerIcon,
  ShieldAlertIcon,
  XIcon,
} from "lucide-react"

import { userStoryDisplayId } from "@/components/backlog/data/backlog-data"
import { modelIntentLabels } from "@/components/orchestrator/data/epic-model-range"
import {
  decisionStories,
  personSentence,
  triedEnding,
  uncheckedReason,
  type EpicEntry,
} from "@/components/orchestrator/data/epic-transcript"
import {
  StoryChip,
  type TimelineContext,
} from "@/components/orchestrator/epic-timeline-rows"

// What the orchestrator decided, in the turn's work log (each call, its
// detail before Allow) and under the finished turn (one line each).

export type Decision = Extract<EpicEntry, { kind: "decision" }>
type Tried = Extract<EpicEntry, { kind: "problem" }>

/** The decisions of a finished turn, kept in sight when its work folds. */
export function TurnDecisions({
  context,
  items,
  answers,
}: {
  context: TimelineContext
  items: ReadonlyArray<Decision | Tried>
  // The message_story calls that answer a story's question.
  answers: ReadonlySet<string>
}) {
  if (!items.length) return null
  return (
    <section aria-label="Decisions" className="grid gap-1.5 text-sm">
      <span className="text-xs font-medium text-muted-foreground">
        Decisions
      </span>
      <ul className="grid gap-1">
        {items.map((item) => (
          <li
            key={item.key}
            className="flex items-start gap-2 [&>svg]:mt-0.5 [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground"
          >
            {item.kind === "problem" ? (
              <>
                <ShieldAlertIcon />
                <span className="min-w-0 break-words text-muted-foreground">
                  {triedEnding(item)}
                </span>
              </>
            ) : (
              <DecisionLine
                context={context}
                decision={item}
                answers={answers.has(item.key)}
              />
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}

function DecisionLine({
  context,
  decision,
  answers,
}: {
  context: TimelineContext
  decision: Decision
  answers: boolean
}) {
  const input = decision.input as Record<string, unknown>
  const stories = <Stories context={context} decision={decision} />
  if (decision.cut)
    return (
      <>
        <CircleHelpIcon />
        <span className="min-w-0 break-words">
          Outcome unknown: Blame stopped while {cutAction(decision.tool)}{" "}
          {stories}. Its state on the board says what happened.
        </span>
      </>
    )
  if (decision.state === "denied")
    return (
      <>
        <BanIcon />
        <span className="min-w-0 break-words">
          You denied: {decisionTitle(decision, context, answers)} {stories}
        </span>
      </>
    )
  if (decision.refusal) {
    const sentence = personSentence(decision.refusal).replace(
      /^\S+ is not \w+: /u,
      ""
    )
    return (
      <>
        <ShieldAlertIcon />
        <span className="min-w-0 break-words">
          {refusedLabel(decision.tool)} {stories} refused: {sentence}
        </span>
      </>
    )
  }
  switch (decision.tool) {
    case "approve_story": {
      const result = decision.result as { into?: string } | undefined
      const unchecked = uncheckedReason(decision)
      return (
        <>
          <GitMergeIcon />
          <span className="min-w-0 break-words">
            Merged {stories} into{" "}
            <code>{result?.into ?? context.epic.branch ?? "the epic"}</code>
            {unchecked ? (
              <span className="text-amber-700 dark:text-amber-300">
                {" "}
                without a passing check
              </span>
            ) : null}
          </span>
        </>
      )
    }
    case "create_stories":
      return (
        <>
          <PlusIcon />
          <span className="min-w-0 break-words">Created {stories}</span>
        </>
      )
    case "update_story":
      return (
        <>
          <PencilIcon />
          <span className="min-w-0 break-words">
            Updated {stories}
            {input.queue ? " and queued it" : ""}
          </span>
        </>
      )
    case "message_story":
      return (
        <>
          <MessageSquareIcon />
          <span className="min-w-0 break-words">
            {input.kind === "changes" ? (
              <>
                Asked {stories} for changes{modelShift(input)}
              </>
            ) : answers ? (
              <>Answered {stories}</>
            ) : (
              <>Sent {stories} a message</>
            )}
          </span>
        </>
      )
    case "reject_story":
      return (
        <>
          <XIcon />
          <span className="min-w-0 break-words">Rejected {stories}</span>
        </>
      )
  }
}

function cutAction(tool: Decision["tool"]) {
  switch (tool) {
    case "create_stories":
      return "creating stories"
    case "update_story":
      return "updating"
    case "message_story":
      return "messaging"
    case "reject_story":
      return "rejecting"
    default:
      return "merging"
  }
}

function refusedLabel(tool: Decision["tool"]) {
  switch (tool) {
    case "approve_story":
      return "Merge of"
    case "reject_story":
      return "Rejection of"
    case "update_story":
      return "Update of"
    case "message_story":
      return "Message to"
    case "create_stories":
      return "New stories"
  }
}

function modelShift(input: Record<string, unknown>) {
  return input.escalate
    ? " on a smarter model"
    : input.cheaper
      ? " on a cheaper model"
      : ""
}

// The stories a line names, by number: each opens in the drawer.
function Stories({
  context,
  decision,
}: {
  context: TimelineContext
  decision: Decision
}) {
  // A refused creation made none: its stories have no number yet.
  const stories = decisionStories(decision).filter(
    (story) =>
      story.ref || decision.tool !== "create_stories" || !decision.refusal
  )
  if (!stories.length) return null
  return (
    <>
      {stories.map((story, index) => (
        <React.Fragment key={story.ref || index}>
          {index ? ", " : null}
          {story.ref ? (
            <StoryChip
              compact
              context={context}
              storyRef={story.ref}
              fallback={story.title}
            />
          ) : (
            <span>{story.title}</span>
          )}
        </React.Fragment>
      ))}
    </>
  )
}

export function CreatedStories({
  decision,
  context,
  narrated,
}: {
  decision: Decision
  context: TimelineContext
  narrated: boolean
}) {
  const created = decisionStories(decision)
  if (!created.length) return null
  return (
    <div className="grid min-w-0 gap-2">
      {!narrated && decision.input.reason && (
        <p className="text-sm leading-relaxed">{decision.input.reason}</p>
      )}
      <ul className="grid w-full max-w-md gap-1.5" aria-label="Created stories">
        {created.map(({ ref, title }) => {
          const item = context.stories.get(ref)
          const content = (
            <>
              <span className="grid min-w-0 gap-0.5">
                <span className="truncate text-sm font-medium">
                  {item?.story.title ?? title ?? ref}
                </span>
                {item && (
                  <span className="truncate text-xs text-muted-foreground">
                    {userStoryDisplayId(item.story)} · {item.state}
                  </span>
                )}
              </span>
              {item && (
                <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground group-hover:text-foreground" />
              )}
            </>
          )
          return (
            <li key={ref || title}>
              {item ? (
                <button
                  type="button"
                  onClick={() => context.onOpenStory(item.story.id)}
                  className="group flex w-full items-center justify-between gap-3 rounded-lg bg-muted/65 px-3 py-2.5 text-left transition-colors outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {content}
                </button>
              ) : (
                <span className="flex rounded-lg bg-muted/65 px-3 py-2.5">
                  {content}
                </span>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

export function DecisionContent({
  decision,
  context,
}: {
  decision: Decision
  context: TimelineContext
}) {
  return (
    <div className="grid gap-1.5 py-1 text-sm text-muted-foreground">
      <DecisionStories context={context} decision={decision} />
      {decision.input.reason && <p>{decision.input.reason}</p>}
      <DecisionDetail decision={decision} />
      {decision.refusal && <Refusal text={decision.refusal} />}
      {decision.cut && (
        <p>
          Blame stopped while this ran, so what it did is unknown. The board
          shows the story as it is now.
        </p>
      )}
      {decision.state === "denied" && (
        <p>You denied it. The orchestrator was told.</p>
      )}
    </div>
  )
}

// The host's first sentence is for the person; what it told the
// orchestrator to do instead stays one click away.
function Refusal({ text }: { text: string }) {
  const sentence = personSentence(text)
  const rest = text.trim().slice(sentence.length).trim()
  return (
    <div className="grid gap-1 border-l-2 border-muted-foreground/40 pl-3 text-foreground">
      <p className="flex items-start gap-1.5">
        <ShieldAlertIcon className="mt-0.5 size-3.5 shrink-0" />
        <span className="break-words">Refused: {sentence}</span>
      </p>
      {rest ? (
        <details className="pl-5 text-xs text-muted-foreground">
          <summary className="cursor-pointer select-none">
            What the orchestrator was told
          </summary>
          <p className="mt-1 break-words whitespace-pre-wrap">{rest}</p>
        </details>
      ) : null}
    </div>
  )
}

/** The call's title in the work log. */
export function decisionTitle(
  decision: Decision,
  context: TimelineContext,
  answers: boolean
) {
  const input = decision.input as Record<string, unknown>
  const done = decision.state === "completed"
  const branch = context.epic.branch ?? "the epic's branch"
  const number = storyNumber(context, input.storyId)
  switch (decision.tool) {
    case "create_stories": {
      const count = Array.isArray(input.stories) ? input.stories.length : 0
      const stories = count === 1 ? "1 story" : `${count} stories`
      return done ? `Created ${stories}` : `Create ${stories}`
    }
    case "update_story":
      return done
        ? `Updated ${number}${input.queue ? " and queued it" : ""}`
        : `Update ${number}${input.queue ? " and queue it" : ""}`
    case "message_story":
      return input.kind === "changes"
        ? `${done ? "Asked" : "Ask"} ${number} for changes${modelShift(input)}`
        : answers
          ? `${done ? "Answered" : "Answer"} ${number}`
          : `${done ? "Sent" : "Send"} ${number} a message`
    case "approve_story": {
      const result = decision.result as
        { into?: string; unverified?: string } | undefined
      return done
        ? `Approved and merged into ${result?.into ?? branch}${result?.unverified ? " without a passing check" : ""}`
        : `Approve and merge into ${branch}`
    }
    case "reject_story":
      return done ? `Rejected ${number}` : `Reject ${number}`
  }
}

/** A story's number from a call's `storyId` (an id or already a number). */
export function storyNumber(context: TimelineContext, storyId: unknown) {
  if (typeof storyId !== "string" || !storyId) return "a story"
  const story = context.stories.get(storyId)?.story
  return story ? userStoryDisplayId(story) : storyId
}

// What the call does, readable before Allow: the stories it creates, the
// message it sends.
function DecisionDetail({ decision }: { decision: Decision }) {
  const input = decision.input as Record<string, unknown>
  if (decision.tool === "create_stories" && decision.state !== "completed") {
    const stories = Array.isArray(input.stories) ? input.stories : []
    return (
      <ul className="grid gap-1">
        {stories.map((item, index) => {
          const story = item as Record<string, unknown>
          const intent = story.intent as keyof typeof modelIntentLabels
          const after = Array.isArray(story.startsAfter)
            ? story.startsAfter
            : []
          return (
            <li key={index} className="rounded-md bg-muted/60 px-2 py-1">
              <span className="font-medium">{String(story.title ?? "")}</span>
              <span className="text-muted-foreground">
                {modelIntentLabels[intent]
                  ? ` · ${modelIntentLabels[intent]}`
                  : ""}
                {after.length ? ` · after ${after.join(", ")}` : ""}
                {story.hold ? " · held" : ""}
              </span>
              {story.placement === "host" && (
                <span className="mt-0.5 flex items-start gap-1.5 text-amber-700 dark:text-amber-300">
                  <LaptopIcon className="mt-0.5 size-3.5 shrink-0" />
                  <span>
                    Runs on this computer, outside Blame Runtime
                    {typeof story.placementReason === "string" &&
                    story.placementReason.trim()
                      ? `: ${story.placementReason.trim()}`
                      : ""}
                  </span>
                </span>
              )}
              {story.placement === "server" && (
                <span className="mt-0.5 flex items-start gap-1.5 text-amber-700 dark:text-amber-300">
                  <ServerIcon className="mt-0.5 size-3.5 shrink-0" />
                  <span>
                    Runs on your server{" "}
                    {typeof story.server === "string" && story.server.trim()
                      ? story.server.trim()
                      : ""}
                    {typeof story.placementReason === "string" &&
                    story.placementReason.trim()
                      ? `: ${story.placementReason.trim()}`
                      : ""}
                  </span>
                </span>
              )}
            </li>
          )
        })}
      </ul>
    )
  }
  const unchecked = uncheckedReason(decision)
  if (unchecked)
    return (
      <p className="flex items-start gap-1.5 text-amber-700 dark:text-amber-300">
        <ShieldAlertIcon className="mt-0.5 size-3.5 shrink-0" />
        <span className="break-words">No check passed on it: {unchecked}</span>
      </p>
    )
  if (decision.tool === "message_story" && typeof input.message === "string")
    return (
      <blockquote className="border-l-2 pl-2 whitespace-pre-wrap text-muted-foreground">
        {input.message}
      </blockquote>
    )
  return null
}

function DecisionStories({
  context,
  decision,
}: {
  context: TimelineContext
  decision: Decision
}) {
  const stories = decisionStories(decision)
  if (!stories.length) return null
  return (
    <span className="flex flex-wrap gap-1.5">
      {stories.map((story, index) =>
        story.ref ? (
          <StoryChip key={story.ref} context={context} storyRef={story.ref} />
        ) : (
          <span
            key={index}
            className="rounded-md bg-muted px-1.5 py-0.5 text-xs"
          >
            {story.title}
          </span>
        )
      )}
    </span>
  )
}
