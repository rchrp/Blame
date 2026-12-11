import {
  parseOrchestratorWake,
  type OrchestratorTool,
  type OrchestratorToolInputs,
  type OrchestratorWake,
} from "@blame/agent-runtime/engine-protocol"
import type {
  ApprovalState,
  ToolCallItem,
  ToolCallState,
  Transcript,
  TranscriptItem,
} from "@blame/engine-client/transcript"

// The epic's conversation as its page shows it (docs/orchestrator.md, "What
// the screen reads"): what the person wrote, the host's wakes as events, the
// orchestrator's words, each acting tool call as a decision, and how each
// turn ended (waiting, a question, the summary).

export type EpicDecisionTool = Exclude<
  OrchestratorTool,
  "epic_board" | "story_report" | "story_diff" | "end_turn"
>

export type EpicEntry =
  | { kind: "person"; key: string; text: string; files: number }
  | { kind: "wake"; key: string; wake: OrchestratorWake }
  | { kind: "message"; key: string; text: string; streaming: boolean }
  | {
      kind: "decision"
      key: string
      call: string
      tool: EpicDecisionTool
      input: Partial<OrchestratorToolInputs[EpicDecisionTool]>
      state: ToolCallState
      approval: ApprovalState
      // What the host answered: the call's result once it completed.
      result?: unknown
      // The host's refusal, or why the call ended without doing it.
      refusal?: string
      // Blame stopped while it ran: what it did is unknown (not a refusal).
      cut?: true
    }
  // A look the orchestrator took (the board, a report, the code, the web).
  | {
      kind: "lookup"
      key: string
      tool: string
      input: unknown
      running: boolean
      // What the host answered, once the look completed.
      result?: string
    }
  | {
      kind: "end"
      key: string
      action: "wait" | "reply" | "ask" | "finish"
      reason?: string
      question?: string
      options: string[]
      summary?: string
      /** The story screenshots its reply shows (end_turn's `images`). */
      images: Array<{ caption: string; id: string }>
      /** The orchestrator wrote to the person earlier in the same turn. */
      narrated: boolean
    }
  | {
      kind: "problem"
      key: string
      text: string
      /** A refused end_turn: the way it tried to end (the model went on). */
      tried?: "wait" | "reply" | "ask" | "finish"
    }

const decisionTools = new Set<string>([
  "create_stories",
  "update_story",
  "message_story",
  "approve_story",
  "reject_story",
])

export function epicTranscript(transcript: Transcript): EpicEntry[] {
  const kept = new Set(
    transcript.turns
      .filter(
        (turn) => turn.status !== "rewound" && turn.status !== "withdrawn"
      )
      .map((turn) => turn.turn)
  )
  const entries: EpicEntry[] = []
  const narrated = new Set<string>()
  for (const item of transcript.items) {
    if ("turn" in item && !kept.has(item.turn)) continue
    const entry = itemEntry(item)
    if (!entry) continue
    if (entry.kind === "message" && "turn" in item) narrated.add(item.turn)
    if (entry.kind === "end" && "turn" in item)
      entry.narrated = narrated.has(item.turn)
    entries.push(entry)
  }
  const live = transcript.live
  if (live && transcript.runningTurn)
    for (const block of live.blocks)
      if (block.kind === "text" && block.text.trim())
        entries.push({
          kind: "message",
          key: `live:${live.request}:${block.index}`,
          text: block.text,
          streaming: true,
        })
  return entries
}

function itemEntry(item: TranscriptItem): EpicEntry | undefined {
  switch (item.kind) {
    case "user": {
      const wake = parseOrchestratorWake(item.blocks)
      if (wake) return { kind: "wake", key: item.key, wake }
      const text = item.blocks
        .flatMap((block) => (block.type === "text" ? [block.text] : []))
        .join("\n\n")
      const files = item.blocks.filter(
        (block) => block.type === "image" || block.type === "document"
      ).length
      if (!text.trim() && !files) return undefined
      return { kind: "person", key: item.key, text, files }
    }
    case "text":
      return item.text.trim()
        ? { kind: "message", key: item.key, text: item.text, streaming: false }
        : undefined
    case "tool_call":
      return toolEntry(item)
    case "request_failed":
      return item.retried
        ? undefined
        : { kind: "problem", key: item.key, text: item.error.message }
    case "turn_ended":
      if (item.outcome.status === "failed")
        return {
          kind: "problem",
          key: item.key,
          text: item.outcome.error.message,
        }
      if (item.outcome.status === "limit_reached")
        return {
          kind: "problem",
          key: item.key,
          text: `The orchestrator stopped at its ${item.outcome.limit} limit.`,
        }
      if (item.outcome.status === "contract_unmet")
        return {
          kind: "problem",
          key: item.key,
          text: "The orchestrator stopped without ending its turn properly.",
        }
      if (item.outcome.status === "interrupted")
        return { kind: "problem", key: item.key, text: "Stopped." }
      return undefined
    default:
      return undefined
  }
}

function toolEntry(item: ToolCallItem): EpicEntry | undefined {
  const input = record(item.input)
  if (item.name === "end_turn") {
    // A refused ending is a decision that did not happen: the model goes on.
    if (item.state === "failed") {
      const action = input.action
      const tried =
        action === "wait" ||
        action === "reply" ||
        action === "ask" ||
        action === "finish"
          ? action
          : undefined
      return {
        kind: "problem",
        key: item.key,
        text: personSentence(resultText(item)),
        ...(tried ? { tried } : {}),
      }
    }
    if (item.state !== "completed") return undefined
    const action = input.action
    if (
      action !== "wait" &&
      action !== "reply" &&
      action !== "ask" &&
      action !== "finish"
    )
      return undefined
    return {
      kind: "end",
      key: item.key,
      action,
      reason: text(input.reason),
      question: text(input.question),
      options: Array.isArray(input.options)
        ? input.options.filter(
            (option): option is string => typeof option === "string"
          )
        : [],
      summary: text(input.summary),
      narrated: false,
      images: Array.isArray(input.images)
        ? input.images.flatMap((item) => {
            const image = record(item)
            const id = /^screenshot:([0-9a-f]{64})$/u.exec(
              text(image.ref) ?? ""
            )?.[1]
            return id ? [{ id, caption: text(image.caption) ?? "" }] : []
          })
        : [],
    }
  }
  if (decisionTools.has(item.name)) {
    const done = item.state === "completed"
    const ended = !["requested", "running", "awaiting_approval"].includes(
      item.state
    )
    return {
      kind: "decision",
      key: item.key,
      call: item.call,
      tool: item.name as EpicDecisionTool,
      input: input as Partial<OrchestratorToolInputs[EpicDecisionTool]>,
      state: item.state,
      approval: item.approval,
      ...(done ? { result: resultValue(item) } : {}),
      ...(item.state === "interrupted"
        ? { cut: true as const }
        : ended && !done && item.state !== "denied"
          ? { refusal: resultText(item) || "The call ended without doing it." }
          : {}),
    }
  }
  return {
    kind: "lookup",
    key: item.key,
    tool: item.name,
    input: item.input,
    running: item.state === "requested" || item.state === "running",
    ...(item.state === "completed" ? { result: resultText(item) } : {}),
  }
}

/** How a refused end_turn reads: what it tried, and why it could not. */
export function triedEnding(problem: Extract<EpicEntry, { kind: "problem" }>) {
  if (problem.tried === "wait" && /nothing would wake/iu.test(problem.text))
    return "Tried to wait: refused, nothing would wake it."
  const verb = problem.tried ?? "end the turn"
  return `Tried to ${verb}: refused. ${problem.text}`
}

/**
 * A story's reply as one line under its wake: its first sentence, without
 * the Markdown that decorates it.
 */
export function replySentence(reply: string | undefined, max = 220) {
  const plain = (reply ?? "")
    .replace(/```[\s\S]*?```/gu, " ")
    .replace(/^#+\s*/gmu, "")
    .replace(/(\*\*|__|`)/gu, "")
    .replace(/\s+/gu, " ")
    .trim()
  if (!plain) return undefined
  const sentence = personSentence(plain)
  return sentence.length > max ? `${sentence.slice(0, max - 1)}…` : sentence
}

/** How a story's ended turn reads on its wake line. */
export function wakeOutcome(story: OrchestratorWake["stories"][number]) {
  // The harness accepted its finish and no check failed: it says no more
  // than that. A turn that changed no file says so instead.
  if (story.verified) return story.unchanged ? "changed no files" : "checks pass"
  if (story.failingChecks?.length)
    return `failed its checks (${story.failingChecks.join(", ")})`
  if (story.unverified) return "finished without a passing check"
  if (story.outcome === "failed") return "failed"
  if (story.outcome === "interrupted") return "was stopped"
  if (story.outcome === "limit_reached") return "hit a limit"
  return "ended without a passing check"
}

type DecisionEntry = Extract<EpicEntry, { kind: "decision" }>
type ProblemEntry = Extract<EpicEntry, { kind: "problem" }>
type EndEntry = Extract<EpicEntry, { kind: "end" }>

/** A decision that ran its course: done, refused, denied or cut. */
export function decided(entry: EpicEntry): entry is DecisionEntry {
  return (
    entry.kind === "decision" &&
    !["requested", "running", "awaiting_approval"].includes(entry.state)
  )
}

/**
 * What a finished turn keeps in sight once its work folds: each decision
 * (and each ending the host refused), the orchestrator's last words before
 * its last decision when the turn shows no reply of its own, and how it
 * ended. `keys` are the turn's items in order.
 */
export function epicTurn(
  keys: readonly string[],
  entries: ReadonlyMap<string, EpicEntry>,
  replied: boolean
): {
  decisions: Array<DecisionEntry | ProblemEntry>
  narration?: string
  end?: EndEntry
} {
  const steps = keys.flatMap((key) => {
    const entry = entries.get(key)
    return entry ? [entry] : []
  })
  const decisions = steps.filter(
    (entry): entry is DecisionEntry | ProblemEntry =>
      decided(entry) || (entry.kind === "problem" && Boolean(entry.tried))
  )
  const last = steps.findLastIndex(decided)
  const said =
    replied || last < 0
      ? undefined
      : steps
          .slice(0, last)
          .findLast(
            (entry): entry is Extract<EpicEntry, { kind: "message" }> =>
              entry.kind === "message"
          )
  const end = steps.findLast((entry): entry is EndEntry => entry.kind === "end")
  return {
    decisions,
    ...(said ? { narration: said.text } : {}),
    ...(end ? { end } : {}),
  }
}

/**
 * A refusal's first sentence: the host writes it for the person, the rest
 * for the model (what to do instead).
 */
export function personSentence(text: string) {
  const trimmed = text.trim()
  return /^[\s\S]*?[.!?](?=\s|$)/.exec(trimmed)?.[0] ?? trimmed
}

/** The question still waiting for the person: the last entry, an ask. */
export function openQuestion(entries: readonly EpicEntry[]) {
  const last = entries.at(-1)
  return last?.kind === "end" && last.action === "ask" ? last : undefined
}

/** Why no check passed on a story the orchestrator merged anyway. */
export function uncheckedReason(
  entry: Extract<EpicEntry, { kind: "decision" }>
) {
  return entry.tool === "approve_story" && entry.state === "completed"
    ? text(record(entry.result).unverified)
    : undefined
}

/** The stories merged into the epic's branch without a passing check. */
export function uncheckedMerges(entries: readonly EpicEntry[]) {
  return entries.flatMap((entry) => {
    if (entry.kind !== "decision") return []
    const reason = uncheckedReason(entry)
    const result = record(entry.result)
    return reason ? [{ number: text(result.number) ?? "A story", reason }] : []
  })
}

/** Story ids and numbers a decision names (its input, or what it created). */
export function decisionStories(
  entry: Extract<EpicEntry, { kind: "decision" }>
): { ref: string; title?: string }[] {
  const input = record(entry.input)
  if (entry.tool === "create_stories") {
    const created = record(entry.result).created
    const stories = Array.isArray(input.stories) ? input.stories : []
    if (Array.isArray(created)) {
      const titles = new Map(
        stories.map((item) => [record(item).key, text(record(item).title)])
      )
      return created.flatMap((item) => {
        const story = record(item)
        const ref = text(story.id) ?? text(story.number)
        const title = titles.get(story.key) ?? text(story.number)
        return ref ? [{ ref, title }] : []
      })
    }
    return stories.flatMap((item) => {
      const title = text(record(item).title)
      return title ? [{ ref: "", title }] : []
    })
  }
  const storyId = text(input.storyId)
  return storyId ? [{ ref: storyId }] : []
}

function resultValue(item: ToolCallItem): unknown {
  const raw = resultText(item)
  try {
    return JSON.parse(raw) as unknown
  } catch {
    return raw
  }
}

function resultText(item: ToolCallItem) {
  return (item.result ?? [])
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("\n")
    .trim()
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function text(value: unknown) {
  return typeof value === "string" && value.trim() ? value : undefined
}
