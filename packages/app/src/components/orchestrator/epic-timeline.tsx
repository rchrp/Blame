import * as React from "react"

import { userStoryDisplayId } from "@/components/backlog/data/backlog-data"
import { MarkdownMessage } from "@/components/backlog/drawer/markdown-editor"
import {
  AgentConversationTimeline,
  type AgentConversationRun,
} from "@/components/chat/agent-conversation"
import { agentConversationResponseHeader } from "@/components/chat/agent-conversation-header"
import { QueuedMessages } from "@/components/chat/engine/queued-messages"
import {
  ToolCallDetailsProvider,
  type ToolCallDetail,
} from "@/components/chat/tool-calls/tool-call-item"
import type { useEpicConversation } from "./data/use-epic-conversation"
import { useEpicModels } from "./data/use-epic-models"
import type {
  EpicBoardGroup,
  EpicBoardStory,
} from "@/components/orchestrator/data/epic-board"
import {
  epicTurn,
  type EpicEntry,
} from "@/components/orchestrator/data/epic-transcript"
import {
  CreatedStories,
  DecisionContent,
  TurnDecisions,
  decisionTitle,
  storyNumber,
} from "@/components/orchestrator/epic-decisions"
import {
  EndRow,
  WakeRow,
  type TimelineContext,
} from "@/components/orchestrator/epic-timeline-rows"

// The same turns and work log as Chat. Host wakes replace the user bubble.
// Under a finished turn stay what its folded work decided (the decisions,
// the orchestrator's words before them) and how it ended.
export function EpicTimeline({
  chat,
  epic,
  groups,
  onOpenStory,
  openQuestionKey,
  onFileLinkClick,
}: Omit<TimelineContext, "stories"> & {
  groups: EpicBoardGroup[]
  chat: ReturnType<typeof useEpicConversation>
  openQuestionKey?: string
  onFileLinkClick: (path: string) => void
}) {
  const models = useEpicModels()
  const stories = React.useMemo(() => {
    const byRef = new Map<string, { story: EpicBoardStory; state: string }>()
    for (const group of groups)
      for (const { story, note } of group.entries) {
        const item = { story, state: note ?? group.title }
        byRef.set(story.id, item)
        byRef.set(userStoryDisplayId(story), item)
      }
    return byRef
  }, [groups])
  const context = { epic, stories, onOpenStory }
  const conversation = chat.conversation
  if (!conversation) return null
  const entries = new Map(chat.entries.map((entry) => [entry.key, entry]))
  const turnContent = new Map<
    string,
    { opening?: React.ReactNode; outcome?: React.ReactNode }
  >()
  const tools = new Map<string, ToolCallDetail>()
  // What each story said last, to tell an answer to its question.
  const lastReplies = new Map<string, string>()
  const runs: AgentConversationRun[] = []
  for (const recorded of conversation.runs) {
    const run = epicRun(recorded)
    runs.push(run)
    const start = run.commentId && entries.get(run.commentId)
    const turnError =
      run.status === "failed"
        ? run.activities?.findLast((activity) => activity.kind === "error")
            ?.detail
        : undefined
    if (start && start.kind === "wake")
      for (const story of start.wake.stories)
        if (story.reply) {
          lastReplies.set(story.storyId, story.reply)
          lastReplies.set(story.number, story.reply)
        }
    const opening =
      start && start.kind === "wake" ? (
        <WakeRow context={context} wake={start.wake} turnError={turnError} />
      ) : undefined
    const keys = recorded.activities?.map((activity) => activity.id) ?? []
    const replied = Boolean(run.finalResponse?.trim())
    const turn = epicTurn(keys, entries, replied)
    const answers = new Set<string>()
    let narrated = false
    for (const key of keys) {
      const entry = entries.get(key)
      if (entry?.kind === "message") narrated = true
      if (entry?.kind === "lookup") {
        const detail = lookupDetail(entry, context)
        if (detail) tools.set(entry.key, detail)
      }
      if (entry?.kind !== "decision") continue
      const input = entry.input as Record<string, unknown>
      if (
        entry.tool === "message_story" &&
        input.kind === "answer" &&
        asks(lastReplies.get(String(input.storyId ?? "")))
      )
        answers.add(entry.key)
      let inlineContent: React.ReactNode
      if (entry.tool === "create_stories" && entry.state === "completed") {
        inlineContent = (
          <CreatedStories
            decision={entry}
            context={context}
            narrated={narrated}
          />
        )
        narrated = false
      }
      tools.set(entry.key, {
        inlineContent,
        family: entry.tool === "create_stories" ? "plan" : "agent",
        verb: decisionTitle(entry, context, answers.has(entry.key)),
        failed: Boolean(entry.refusal) || entry.state === "denied",
        needsAttention:
          entry.state === "awaiting_approval" ||
          entry.state === "denied" ||
          Boolean(entry.refusal),
        content: <DecisionContent decision={entry} context={context} />,
      })
    }
    const settled = run.status !== "running" && run.status !== "pending"
    const end =
      turn.end &&
      openQuestionKey !== turn.end.key &&
      turn.end.action !== "reply"
        ? turn.end
        : undefined
    const outcome =
      settled && (turn.narration || turn.decisions.length || end) ? (
        <div className="grid gap-4">
          {turn.narration ? (
            <MarkdownMessage appearance="plain" markdown={turn.narration} />
          ) : null}
          <TurnDecisions
            context={context}
            items={turn.decisions}
            answers={answers}
          />
          {end ? (
            <EndRow
              context={context}
              end={end}
              replied={
                end.action === "finish"
                  ? replied
                  : replied || Boolean(turn.narration)
              }
            />
          ) : null}
        </div>
      ) : end ? (
        <EndRow context={context} end={end} replied={replied} />
      ) : undefined
    if (opening || outcome) turnContent.set(run.id, { opening, outcome })
  }
  const header = (model?: {
    providerId?: string | null
    modelId?: string | null
  }) =>
    agentConversationResponseHeader({
      providerId:
        model?.providerId ?? epic.settings.orchestratorModel?.providerId,
      modelId: model?.modelId ?? epic.settings.orchestratorModel?.modelId,
      fallbackName: "Orchestrator",
      providers: models.allProviders,
    })
  return (
    <ToolCallDetailsProvider value={tools}>
      <AgentConversationTimeline
        comments={conversation.comments}
        runs={runs}
        responseHeader={header(runs.at(-1))}
        responseHeaderForRun={header}
        onFileLinkClick={onFileLinkClick}
        turnContent={turnContent}
        queued={
          <QueuedMessages
            controls={chat.queue}
            queued={conversation.queued.filter(
              (item) => entries.get(item.comment.id)?.kind !== "wake"
            )}
          />
        }
      />
    </ToolCallDetailsProvider>
  )
}

/**
 * A turn as the epic shows it: no `end_turn` step (the row under the turn
 * says how it ended), and a turn that was cut has no answer (its last
 * words were said before it stopped).
 */
function epicRun(run: AgentConversationRun): AgentConversationRun {
  const cut = run.status === "cancelled" || run.status === "failed"
  const activities = run.activities?.flatMap((activity) => {
    if (activity.kind === "tool" && activity.toolName === "end_turn") return []
    if (cut && activity.kind === "message" && activity.messageKind === "final")
      return [{ ...activity, messageKind: "intermediate" as const }]
    return [activity]
  })
  return {
    ...run,
    activities,
    ...(cut ? { finalResponse: null } : {}),
  }
}

// A story's words that end on a question the orchestrator can answer.
function asks(reply: string | undefined) {
  return Boolean(reply && /\?\s*$/mu.test(reply))
}

// A look at a story's diff names the story, then the path it narrowed to.
function lookupDetail(
  entry: Extract<EpicEntry, { kind: "lookup" }>,
  context: TimelineContext
): ToolCallDetail | undefined {
  if (entry.tool !== "story_diff") return undefined
  const input = (entry.input ?? {}) as Record<string, unknown>
  const path = typeof input.path === "string" && input.path ? input.path : ""
  return {
    family: "agent",
    verb: `${storyNumber(context, input.storyId)}'s diff${path ? ` (${path})` : ""}`,
    content: entry.result ? (
      <pre className="max-h-80 overflow-auto font-mono text-xs whitespace-pre-wrap text-muted-foreground">
        {entry.result}
      </pre>
    ) : null,
  }
}
