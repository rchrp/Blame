// What the shared conversation timeline shows, from an engine session's
// transcript (TranscriptReducer of @blame/engine-client), in the runs and
// activities the timeline components take.

import { PLAN_TOOL, turnReplyImages, turnReplyText, unverifiedChecks } from "@blame/engine-client/transcript"
import type {
  PlanChange,
  ToolCallItem,
  Transcript,
  TranscriptItem,
  TurnView,
  UsageTotals,
  UserItem,
} from "@blame/engine-client/transcript"
import type { ErrorInfo, ErrorKind } from "@blame/engine-client"
import { unwrapFeedbackEnvelope } from "@blame/agent-runtime/tool-result-envelope"

import type {
  MessageAuthor,
  UserStoryAgentActivity,
  UserStoryAgentRunStatus,
  UserStoryAgentUsage,
  UserStoryFileAttachment,
} from "@/components/backlog/data/backlog-data"
import type {
  AgentConversationComment,
  AgentConversationRun,
} from "@/components/chat/agent-conversation"
import { modelLimitOfError, modelLimitText } from "../../../lib/model-limit.ts"
import {
  foldPolling,
  foldRetries,
  historyActivity,
  itemsByTurn,
  liveStatus,
  turnAnswered,
  turnEnding,
  unverifiedNote,
} from "./turn-notes.ts"

/** A message queued behind the running turn: shown with its controls, not as a turn. */
export type QueuedMessage = {
  /** The engine turn it opens when it runs (what withdraw and promote name). */
  turn: string
  comment: AgentConversationComment
  /** Text only: an edit sends its new text again (files are not re-sent). */
  editable: boolean
}

export type TranscriptConversation = {
  comments: AgentConversationComment[]
  runs: AgentConversationRun[]
  /** Messages waiting for the running turn to end, oldest first. */
  queued: QueuedMessage[]
  /** Where each message can be undone to, by the comment (user item) key. */
  rewindTargets: ReadonlyMap<string, { to: number; workspace: boolean }>
}

export function transcriptConversation(
  transcript: Transcript,
  author: string,
  options: {
    /** The first turn answers a brief shown elsewhere (a story's request), not a message. */
    brief?: boolean
  } = {}
): TranscriptConversation {
  const comments: AgentConversationComment[] = []
  const queued: QueuedMessage[] = []
  const rewindTargets = new Map<string, { to: number; workspace: boolean }>()
  const { before, byTurn } = itemsByTurn(transcript.items)
  let checkpoints = 0
  const runs: AgentConversationRun[] = []
  // A turn changed what lies between its snapshot and the next one's (the
  // files now, for the last).
  const snapshots = new Map(transcript.checkpoints.map((checkpoint) => [checkpoint.turn, checkpoint.snapshot]))
  // A withdrawn turn never ran (its message was removed, or sent into the
  // running turn, where it shows as a steer).
  const kept = transcript.turns.filter(
    (turn) => turn.status !== "rewound" && turn.status !== "withdrawn"
  )
  /** The comment a message opens, signed by whoever wrote it. */
  const comment = (item: UserItem): AgentConversationComment => ({
    ...messageAuthor(item, author),
    body: userText(item.blocks),
    createdAt: iso(item.atMs),
    fileAttachments: userFiles(item.blocks, item.key),
    id: item.key,
  })
  for (const turn of kept) {
    if (turn.status !== "queued") continue
    const opening = (byTurn.get(turn.turn) ?? []).find(
      (item): item is UserItem => item.kind === "user" && item.delivery === "turn"
    )
    if (!opening) continue
    queued.push({
      turn: turn.turn,
      comment: comment(opening),
      editable: opening.blocks.every((block) => block.type === "text"),
    })
  }
  const ran = kept.filter((turn) => turn.status !== "queued")
  for (const [index, turn] of ran.entries()) {
    const brief = options.brief && runs.length === 0
    const items = byTurn.get(turn.turn) ?? []
    const opening = items.find(
      (item) => item.kind === "user" && item.delivery === "turn"
    )
    if (opening?.kind === "user") {
      comments.push({
        ...comment(opening),
        // Ultra mode was on when it was sent (a block of the message says so).
        ...(opening.blocks.some((block) => block.type === "ultra")
          ? { ultra: true }
          : {}),
      })
      if (opening.rewind) rewindTargets.set(opening.key, opening.rewind)
    }
    // A structured ending can follow either an answer or more work. Only
    // promote the last text if no work came after it, apart from the ending.
    const structuredEnd =
      transcript.config?.purpose === "orchestrator"
        ? items.findLast(
            (item) =>
              item.kind === "tool_call" &&
              item.name === "end_turn" &&
              item.state === "completed"
          )
        : undefined
    const lastWork =
      structuredEnd &&
      items.findLast(
        (item) =>
          (item.kind === "text" && item.text.trim()) ||
          (item.kind === "tool_call" && item !== structuredEnd)
      )
    // Unchecked work keeps its reply; the note says why apart from it.
    // A turn cut short has no reply: its last words were mid-work.
    const reply =
      lastWork?.kind === "tool_call" || !turnAnswered(turn)
        ? undefined
        : turnReplyText(turn, items)
    const activities = turnActivities(transcript, turn, items, author, reply, before)
    // The screenshots finish_task attached go above the final reply.
    const images = turnReplyImages(turn, items)
    const final = activities.find((activity) => activity.messageKind === "final")
    if (final && images.length) final.images = images
    const model = items.find(
      (item) => (item.kind === "text" || item.kind === "tool_call") && item.message?.model
    )
    // What answered, else what was set when the turn's message was sent.
    const modelRef =
      (model && "message" in model ? model.message?.model : undefined) ??
      turn.settings?.model ??
      transcript.config?.model
    const reasoning = turn.settings ? turn.settings.reasoning : transcript.config?.reasoning
    runs.push({
      activities,
      // Turns that can be undone count as checkpoints for the timeline.
      checkpointRunCount: opening?.kind === "user" && opening.rewind ? ++checkpoints : null,
      commentId: opening?.key ?? null,
      completedAt: turn.endedAtMs ? iso(turn.endedAtMs) : null,
      createdAt: iso(turn.startedAtMs),
      diffStartRef: snapshots.get(turn.turn) ?? null,
      diffEndRef: ran.slice(index + 1).map((next) => snapshots.get(next.turn)).find(Boolean) ?? null,
      ending: turnEnding(turn, items) ?? null,
      liveStatus: liveStatus(transcript, turn, items, errorTitle) ?? null,
      finalResponse: reply ?? null,
      id: turn.turn,
      kind: brief ? "initial" : "change-request",
      modelId: modelRef?.model ?? null,
      providerId: modelRef?.provider ?? null,
      // The selector says "none" for what the engine calls "off".
      reasoningEffort: reasoning === "off" ? "none" : (reasoning ?? null),
      status: runStatus(turn),
      unverified: unverifiedNote(turn, items) ?? null,
      usage: agentUsage(turn.usage, transcript.usage.spent),
    })
  }
  return { comments, queued, rewindTargets, runs }
}

function runStatus(turn: TurnView): UserStoryAgentRunStatus {
  // Its reply stands, unverified (turnReply): the work ended, it did not stop.
  if (unverifiedChecks(turn)) return "completed"
  switch (turn.status) {
    case "queued":
      return "pending"
    case "running":
      return "running"
    case "completed":
    case "limit_reached":
      return "completed"
    case "failed":
      return "failed"
    default:
      return "cancelled"
  }
}

function turnActivities(
  transcript: Transcript,
  turn: TurnView,
  items: TranscriptItem[],
  author: string,
  reply: string | undefined,
  before: ReadonlyMap<string, number>
): UserStoryAgentActivity[] {
  const activities: UserStoryAgentActivity[] = []
  const { read, waiting } = readingOrder(foldRetries(items, turn, errorTitle))
  for (const item of read) {
    const activity = itemActivity(item, transcript, author) ?? historyActivity(item, before)
    // The turn ends on the failure its request just showed: say it once.
    const previous = activities.at(-1)
    // (A limit's reset is counted from each record's time: same action, same failure.)
    if (
      activity?.kind === "error" &&
      previous?.kind === "error" &&
      (previous.detail === activity.detail ||
        (previous.action === "choose-model" && activity.action === "choose-model"))
    )
      continue
    if (activity) activities.push(activity)
  }
  // Checks on a job running apart read as one line, not one per check.
  activities.splice(0, activities.length, ...foldPolling(activities))
  if (transcript.live && transcript.runningTurn === turn.turn)
    activities.push(...liveActivities(transcript))
  // Messages the model has not read yet stay under all its work so far;
  // once the turn is over, it never will.
  const over = turn.status !== "running" && turn.status !== "queued"
  for (const item of waiting) {
    const activity = itemActivity(item, transcript, author)
    if (activity) activities.push(over ? { ...activity, status: "failed" } : activity)
  }
  if (reply !== undefined) {
    // The accepted finish's summary is the reply: its card leaves it out.
    for (const activity of activities)
      if (activity.kind === "tool" && activity.toolName === "finish_task" && activity.status === "completed") {
        const detail = JSON.parse(activity.detail) as { input?: { summary?: unknown } }
        const summary = detail.input?.summary
        if (typeof summary === "string" && summary.trim() === reply.trim())
          activity.detail = JSON.stringify({ ...detail, replyShown: true })
      }
    const lastText = activities.findLastIndex((activity) => activity.kind === "message")
    const message = activities[lastText]
    if (message && message.detail.trim() === reply.trim()) {
      message.messageKind = "final"
      message.detail = reply
      if (turn.status === "completed" && lastText !== activities.length - 1) {
        activities.splice(lastText, 1)
        activities.push(message)
      }
    } else {
      activities.push({
        id: `${turn.turn}-final-response`,
        createdAt: iso(turn.endedAtMs ?? turn.startedAtMs),
        kind: "message",
        title: "Response",
        detail: reply,
        messageKind: "final",
        status: "completed",
      })
    }
  }
  return activities
}

/**
 * A turn's items in the order the model read them. A message sent into the
 * turn is stored when it was sent, but the request already in flight then
 * still answers without it: it shows where the request that gave it to the
 * model started, so nothing after it reads as its answer unless it is one.
 * Those not given yet come apart, to go under everything else.
 */
export function readingOrder(items: readonly TranscriptItem[]): {
  read: TranscriptItem[]
  waiting: UserItem[]
} {
  const steers = items.filter(
    (item): item is UserItem => item.kind === "user" && item.delivery === "steer"
  )
  if (!steers.length) return { read: [...items], waiting: [] }
  const given = steers.filter((steer) => steer.deliveredSeq !== undefined)
  const read: TranscriptItem[] = []
  for (const item of items) {
    if (item.kind === "user" && item.delivery === "steer") continue
    while (given.length && given[0]!.deliveredSeq! < item.seq) read.push(given.shift()!)
    read.push(item)
  }
  read.push(...given)
  return { read, waiting: steers.filter((steer) => steer.deliveredSeq === undefined) }
}

function itemActivity(
  item: TranscriptItem,
  transcript: Transcript,
  author: string
): UserStoryAgentActivity | undefined {
  const base = { id: item.key, createdAt: iso(item.atMs) }
  switch (item.kind) {
    case "text":
      if (!item.text.trim()) return undefined
      return {
        ...base,
        kind: "message",
        title: "Response",
        detail: item.text,
        messageKind: "intermediate",
        status: "completed",
      }
    case "reasoning":
      if (!item.text.trim()) return undefined
      return { ...base, kind: "reasoning", title: "Reasoning", detail: item.text, status: "completed" }
    case "tool_call": {
      // What an update of the plan changed is the line it shows as; one that
      // changed nothing the person can see is not shown.
      const change = item.name === PLAN_TOOL ? transcript.planChanges.get(item.call) : undefined
      if (change?.kind === "same") return undefined
      return toolActivity(item, transcript.toolProgress.get(item.call), change)
    }
    case "user": {
      // A message that joined the running turn (the opening one is the
      // comment), where it joined the work.
      if (item.delivery !== "steer") return undefined
      const { author: title, origin } = messageAuthor(item, author)
      return {
        ...base,
        kind: "user",
        title,
        ...(origin ? { origin } : {}),
        detail: userText(item.blocks),
        // Running until a request gives it to the model.
        status: item.delivered ? "completed" : "running",
        fileAttachments: userFiles(item.blocks, item.key),
      }
    }
    case "request_failed":
      // A stop is the person's own: the turn's last line says it, not an error.
      if (item.retried || item.error.kind === "cancelled") return undefined
      return errorActivity(base, item.error, item.atMs)
    case "turn_ended":
      if (item.outcome.status === "failed")
        return errorActivity(base, item.outcome.error, item.atMs)
      if (item.outcome.status === "limit_reached")
        return { ...base, kind: "notice", title: "Limit reached", detail: `The turn stopped at its ${item.outcome.limit} limit.`, status: "completed" }
      // A reply the checks refused stands with its note (turnReply).
      if (item.outcome.status === "contract_unmet" && !unverifiedChecks(item))
        return {
          ...base,
          kind: "error",
          title: "Not finished",
          detail: transcript.config?.purpose === "orchestrator"
            ? "The orchestrator stopped before completing its turn with end_turn."
            : unfinishedTurnDetail(item.outcome.refused),
          status: "failed",
        }
      return undefined
    default:
      return undefined
  }
}

/** Who signs a message: the person (`author`), the orchestrator, or Blame. */
function messageAuthor(
  item: UserItem,
  author: string
): { author: string; origin?: MessageAuthor } {
  switch (item.origin) {
    case "orchestrator":
      return { author: "Orchestrator", origin: "orchestrator" }
    case "blame":
      return { author: "Blame", origin: "blame" }
    default:
      return { author }
  }
}

/** A turn the agent ended without a finish the checks accepted. */
export const unfinishedTurnText =
  "The agent stopped without finishing: its work was not checked with finish_task."

/** Why the finish was refused, when it was because the plan still had steps to do. */
function unfinishedTurnDetail(refused: { kind: string; steps?: string[] } | undefined) {
  if (refused?.kind !== "open_plan" || !refused.steps?.length) return unfinishedTurnText
  const count = refused.steps.length
  return `The agent stopped with ${count === 1 ? "a step" : `${count} steps`} of its plan still open: ${refused.steps.join("; ")}.`
}

/**
 * A failed request or turn. A model whose plan is used up (or whose key has
 * no credit) gets the one message that says when it resets and where to
 * choose another model, with the button to that setting.
 */
function errorActivity(
  base: { id: string; createdAt: string },
  error: ErrorInfo,
  atMs: number
): UserStoryAgentActivity {
  const limit = modelLimitOfError(error, atMs)
  const detail = limit ? modelLimitText(limit, "conversation") : error.message
  return {
    ...base,
    kind: "error",
    title: limit ? errorTitle(limit.kind) : errorTitle(error.kind),
    detail,
    status: "failed",
    ...(limit ? { action: "choose-model" as const } : {}),
  }
}

/** What went wrong, in a few words; the engine's message says the rest. */
function errorTitle(kind: ErrorKind) {
  switch (kind) {
    case "model_unavailable":
      return "Model not available"
    case "authentication":
      return "Sign-in refused"
    case "billing":
      return "No credit left"
    case "usage_limit":
      return "Usage limit reached"
    case "rate_limited":
      return "Rate limited"
    case "overloaded":
      return "Provider unavailable"
    case "context_overflow":
      return "Conversation too long for this model"
    case "transport":
    case "stalled":
      return "Connection lost"
    default:
      return "The agent stopped"
  }
}

function toolActivity(
  item: ToolCallItem,
  progress: string | undefined,
  planChange?: PlanChange
): UserStoryAgentActivity {
  // Images of the result (screenshots) are engine blobs, by their sha256.
  const images = (item.result ?? []).flatMap((block) =>
    block.type === "image" ? [{ caption: item.name, id: block.blob.sha256 }] : []
  )
  const running =
    item.state === "requested" || item.state === "running" || item.state === "awaiting_approval"
  const failed = !running && item.state !== "completed"
  return {
    id: item.key,
    createdAt: iso(item.atMs),
    kind: item.state === "awaiting_approval" ? "approval" : "tool",
    title: item.state === "awaiting_approval" ? `${item.name} needs your approval` : item.name,
    // The shape the tool views read (describe-tool-call.ts).
    detail: JSON.stringify({
      toolName: item.name,
      input: item.input,
      output: toolOutput(item),
      update: progress,
      ...(planChange ? { planChange } : {}),
      durationMs:
        item.startedAtMs && item.finishedAtMs ? item.finishedAtMs - item.startedAtMs : undefined,
    }),
    status: running ? "running" : failed ? "failed" : "completed",
    toolCallId: item.call,
    toolName: item.name,
    ...(images.length ? { images } : {}),
  }
}

// A client tool answers JSON as text (the web research results); the views
// read it as the value it was. A harness result in several parts (the
// blame_tool_result_v2 envelope: metadata, then one part per long text
// field) is decoded back to the one record the views read, with its status.
function toolOutput(item: ToolCallItem) {
  if (!item.result) return item.endedWithoutResult ? "The call ended without a result." : undefined
  const decoded = unwrapFeedbackEnvelope(item.result)
  if (decoded !== item.result) return decoded
  const text = item.result
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("\n")
  if (item.result.length === 1 && text.trimStart().startsWith("{")) {
    try {
      return JSON.parse(text) as unknown
    } catch {
      return text
    }
  }
  return text
}

function liveActivities(transcript: Transcript): UserStoryAgentActivity[] {
  const live = transcript.live!
  const now = new Date().toISOString()
  return live.blocks.flatMap((block): UserStoryAgentActivity[] => {
    const id = `live:${live.request}:${block.index}`
    if (block.kind === "text")
      return block.text
        ? [{ id, createdAt: now, kind: "message", title: "Response", detail: block.text, messageKind: "intermediate", status: "running" }]
        : []
    if (block.kind === "reasoning")
      return block.text
        ? [{ id, createdAt: now, kind: "reasoning", title: "Reasoning", detail: block.text, status: "running" }]
        : []
    return [
      {
        id,
        createdAt: now,
        kind: "tool",
        title: block.tool ?? "Tool",
        detail: JSON.stringify({ toolName: block.tool, input: partialJson(block.inputJson) }),
        status: "running",
        toolName: block.tool,
      },
    ]
  })
}

function partialJson(json: string) {
  try {
    return JSON.parse(json) as unknown
  } catch {
    return undefined
  }
}

function userText(blocks: readonly { type: string; text?: string }[]) {
  return blocks
    .filter((block) => block.type === "text")
    .map((block) => block.text ?? "")
    .join("\n\n")
}

function userFiles(
  blocks: UserItem["blocks"],
  key: string
): UserStoryFileAttachment[] {
  // Text and context (what only the model reads) are not files.
  return blocks.flatMap((block, index) =>
    block.type !== "image" && block.type !== "document"
      ? []
      : [
          {
            id: `${key}:${index}`,
            blobId: block.blob.sha256,
            name: block.type === "document" ? block.name : `image-${index}`,
            size: block.blob.bytes,
            type: block.blob.media_type,
          },
        ]
  )
}

function agentUsage(turn: UsageTotals, spent: UsageTotals): UserStoryAgentUsage {
  return {
    cacheReadTokens: turn.cacheReadTokens,
    cacheWriteTokens: turn.cacheWriteTokens,
    cost: turn.costMicroUsd / 1_000_000,
    inputTokens: turn.inputTokens,
    outputTokens: turn.outputTokens,
    totalCacheReadTokens: spent.cacheReadTokens,
    totalCacheWriteTokens: spent.cacheWriteTokens,
    totalCost: spent.costMicroUsd / 1_000_000,
    totalInputTokens: spent.inputTokens,
    totalOutputTokens: spent.outputTokens,
    ...(turn.generatedTokens && turn.generationMs
      ? { generatedTokens: turn.generatedTokens, generationMs: turn.generationMs }
      : {}),
  }
}

function iso(ms: number) {
  return new Date(ms).toISOString()
}
