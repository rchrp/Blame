// One-line notes of a turn, apart from its steps: why its work is not
// verified, how a stopped turn ended, what the engine did in between.

import { CircleAlertIcon, SquareIcon } from "lucide-react"

import type { TurnEnding } from "@/components/chat/engine/turn-notes"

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
