// One-line notes of a turn, apart from its steps: why its work is not
// verified, how a stopped turn ended, what the engine did in between.

import {
  CircleAlertIcon,
  InfoIcon,
  RotateCwIcon,
  SquareIcon,
} from "lucide-react"

import type { UserStoryAgentActivity } from "@/components/backlog/data/backlog-data"

import {
  spanLabel,
  type TurnEnding,
  type TurnLiveStatus,
} from "@/components/chat/engine/turn-notes"
import { useNow } from "@/hooks/use-now"
import { cn } from "@/lib/utils"

/** The work ended, but no check covers it: under the reply, in amber. */
export function AgentTurnUnverified({ reason }: { reason: string }) {
  return (
    <div
      className="flex min-w-0 items-start gap-2 text-xs text-amber-700 dark:text-amber-400"
      role="note"
    >
      <CircleAlertIcon className="mt-px size-3.5 shrink-0" aria-hidden />
      <span className="min-w-0">
        <span className="font-medium">Not verified: </span>
        <InlineMarkdown text={reason} />
      </span>
    </div>
  )
}

/**
 * What the engine did between the agent's steps (a summary of the
 * conversation, a retry, a correction, a rewind), as a thin line among
 * them; amber when it went wrong.
 */
export function AgentTurnNote({
  activity,
}: {
  activity: UserStoryAgentActivity
}) {
  const warning = activity.status === "failed"
  return (
    <div
      className={cn(
        "flex min-w-0 items-start gap-2 px-2 py-1 text-xs",
        warning ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground"
      )}
      role="note"
    >
      {warning ? (
        <CircleAlertIcon className="mt-px size-3.5 shrink-0" aria-hidden />
      ) : (
        <InfoIcon className="mt-px size-3.5 shrink-0" aria-hidden />
      )}
      <span className="min-w-0 break-words">
        <InlineMarkdown text={activity.detail} />
      </span>
    </div>
  )
}

/** Inline code (`typecheck`) reads as code; the rest stays plain. */
function InlineMarkdown({ text }: { text: string }) {
  return text.split(/(`[^`]+`)/u).map((part, index) =>
    part.startsWith("`") && part.endsWith("`") && part.length > 2 ? (
      <code key={index} className="rounded bg-foreground/6 px-1 font-mono">
        {part.slice(1, -1)}
      </code>
    ) : (
      part
    )
  )
}

/**
 * A turn Blame opened itself, to pick the work back up: a line where the
 * person's message would be. What the agent read is in its tooltip.
 */
export function AgentTurnResumed({ at, text }: { at: string; text: string }) {
  return (
    <div
      className="flex min-w-0 items-center gap-2 px-2 py-1 text-xs text-muted-foreground"
      role="note"
      title={text}
    >
      <RotateCwIcon className="size-3 shrink-0" aria-hidden />
      <span>Resumed by Blame at {clockTime(at)}</span>
    </div>
  )
}

/** Closes a turn that stopped before it finished, where its reply would be. */
export function AgentTurnEnding({ ending }: { ending: TurnEnding }) {
  return (
    <div
      className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground"
      role="note"
    >
      <SquareIcon className="size-3 shrink-0" aria-hidden />
      <span>
        {ending.kind === "cut"
          ? `Cut short at ${clockTime(ending.at)}: Blame stopped while it ran`
          : `Stopped by you at ${clockTime(ending.at)}`}
      </span>
    </div>
  )
}

export function clockTime(iso: string) {
  return new Date(iso).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  })
}

/** Past this, how long a wait has lasted is worth saying. */
const longWaitMs = 20_000

/**
 * What the running turn waits on, under its work: the model, a retry, a
 * summary of the conversation. A short wait between steps says nothing
 * (`quiet`): the work above shows the turn moving.
 */
export function AgentTurnLiveStatus({
  quiet,
  status,
}: {
  quiet: boolean
  status: TurnLiveStatus
}) {
  const now = useNow()
  const shortWait =
    status.kind === "waiting" && now - Date.parse(status.since) < longWaitMs
  if (quiet && shortWait) return null
  const label = liveStatusLabel(status, now)
  return (
    <div
      className="flex min-w-0 items-center gap-2.5 px-2 py-2 text-sm text-muted-foreground"
      role="status"
    >
      <span className="agent-activity-mark" aria-hidden="true" />
      <span className="min-w-0 truncate">{label}</span>
    </div>
  )
}

function liveStatusLabel(status: TurnLiveStatus, now: number) {
  switch (status.kind) {
    case "waiting":
    case "compacting": {
      const waited = now - Date.parse(status.since)
      const what =
        status.kind === "waiting"
          ? "Waiting for the model"
          : "Summarizing the conversation…"
      return waited >= longWaitMs ? `${what} · ${spanLabel(waited)}` : what
    }
    case "retrying": {
      const left = Date.parse(status.at) - now
      const when =
        left > 1000 ? `Retrying in ${spanLabel(left)}` : "Retrying now"
      const why = status.asleepMs
        ? `Mac was asleep ${spanLabel(status.asleepMs)}`
        : status.reason
      return `${when} (attempt ${status.attempt}) · ${why}`
    }
    case "rewinding":
      return "Rewinding…"
  }
}
