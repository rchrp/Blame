// What a turn's records say about how it went, apart from its steps: the
// work that stands unchecked, how a stopped turn ended. One short line each,
// for the shared timeline (transcript-conversation.ts).

import { unverifiedChecks } from "@blame/engine-client/transcript"
import type {
  Transcript,
  TranscriptItem,
  TurnView,
} from "@blame/engine-client/transcript"
import type { ErrorKind } from "@blame/engine-client"

import type { UserStoryAgentActivity } from "@/components/backlog/data/backlog-data"

/**
 * Why the turn's work stands without a check covering it, in one line: the
 * engine accepted it unverified, or the checks still failed when it stopped.
 * A check that could not start (its program missing) "did not run".
 */
export function unverifiedNote(
  turn: TurnView,
  items: readonly TranscriptItem[]
): string | undefined {
  const failing = unverifiedChecks(turn)
  const outcome = turn.outcome
  const reason = failing
    ? `${failing
        .split(", ")
        .map((task) => `\`${task}\``)
        .join(", ")} did not pass on the final source.`
    : outcome?.status === "completed" && outcome.unverified
      ? personReason(outcome.unverified.reason)
      : undefined
  if (!reason) return undefined
  const notRun = checkNotRun(items, turn.turn)
  if (!notRun || !/did not pass/u.test(reason)) return reason
  return `${reason.replace(/did not pass/u, "did not run").replace(/\.$/u, "")} (${notRun}).`
}

/** The engine's reason, without the sentence meant for the model. */
function personReason(reason: string) {
  return reason
    .split(/(?<=\.)\s+/u)
    .filter((sentence) => !sentence.startsWith("Checks that would count"))
    .join(" ")
}

/**
 * A check of the turn's last round of checks whose program could not start
 * ("spawn uv ENOENT"): it never ran, so it did not fail either.
 */
function checkNotRun(items: readonly TranscriptItem[], turn: string) {
  const checks = items.filter(
    (item) =>
      item.kind === "tool_call" &&
      item.turn === turn &&
      item.name === "run_task" &&
      Boolean(item.result)
  )
  const last = checks.at(-1)?.seq
  for (const check of checks) {
    if (check.seq !== last || check.kind !== "tool_call") continue
    const text = (check.result ?? [])
      .map((block) => (block.type === "text" ? block.text : ""))
      .join("\n")
    const spawn = /spawn \S+ E(?:NOENT|NOEXEC|ACCES)/u.exec(text)?.[0]
    if (spawn) return spawn
  }
  return undefined
}

/** How a stopped turn ended, for the line that closes it. */
export type TurnEnding = {
  /** Stopped by the person, or cut short when Blame (its engine) stopped. */
  kind: "stopped" | "cut"
  at: string
}

/**
 * A turn that stopped before it finished ends on a line that says so, not
 * on its last words: those stay in its work log. A failed turn ends on its
 * error already.
 */
export function turnEnding(
  turn: TurnView,
  items: readonly TranscriptItem[]
): TurnEnding | undefined {
  if (turn.status !== "interrupted") return undefined
  const recovered = items.some(
    (item) => item.kind === "notice" && item.code === "recovered"
  )
  return {
    kind: recovered ? "cut" : "stopped",
    at: new Date(turn.endedAtMs ?? turn.startedAtMs).toISOString(),
  }
}

/**
 * Whether the turn's last words are its reply: not when it was stopped or
 * an error ended it first. An agent that stopped without finishing still
 * spoke last (the turn says it is not finished).
 */
export function turnAnswered(turn: TurnView) {
  return turn.status !== "interrupted" && turn.outcome?.status !== "failed"
}

/** What the running turn waits on now, from the engine's live activity. */
export type TurnLiveStatus =
  | { kind: "waiting" | "compacting"; since: string }
  | {
      kind: "retrying"
      /** When the request goes again. */
      at: string
      attempt: number
      /** What failed, in a few words ("connection lost"). */
      reason: string
      /** How long the Mac slept through the request, when that is why. */
      asleepMs?: number
    }
  | { kind: "rewinding" }

export function liveStatus(
  transcript: Transcript,
  turn: TurnView,
  items: readonly TranscriptItem[],
  /** What went wrong, in a few words ("Connection lost"). */
  errorTitle: (kind: ErrorKind) => string
): TurnLiveStatus | undefined {
  if (transcript.runningTurn !== turn.turn) return undefined
  const activity = transcript.activity
  // The request went out after the last thing the turn recorded.
  const since = new Date(
    Math.max(
      turn.startedAtMs,
      ...items.map((item) =>
        item.kind === "tool_call" ? (item.finishedAtMs ?? item.atMs) : item.atMs
      )
    )
  ).toISOString()
  switch (activity.state) {
    case "waiting":
    case "compacting":
      return { kind: activity.state, since }
    case "rewinding":
      return { kind: "rewinding" }
    case "retrying": {
      const failure = items.findLast((item) => item.kind === "request_failed")
      if (failure?.kind !== "request_failed") return undefined
      const asleepMs = asleepFor(failure.error.message)
      return {
        kind: "retrying",
        at: new Date(failure.atMs + activity.in_ms).toISOString(),
        attempt: failure.attempt + 1,
        reason: errorTitle(failure.error.kind).toLowerCase(),
        ...(asleepMs ? { asleepMs } : {}),
      }
    }
    default:
      return undefined
  }
}

/** "The machine was asleep for about 916s while waiting for the model." */
export function asleepFor(message: string) {
  const seconds = /asleep for about (\d+)\s*s/u.exec(message)?.[1]
  return seconds ? Number(seconds) * 1000 : undefined
}

/** "41 s", "1 min 36 s", "16 min", "1 h 05". */
export function spanLabel(ms: number) {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 60) return `${seconds} s`
  if (seconds < 600)
    return `${Math.floor(seconds / 60)} min${seconds % 60 ? ` ${seconds % 60} s` : ""}`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} min`
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")}`
}

/**
 * The transcript's items by the turn they fall in. What the engine records
 * between turns (a summary of the conversation, a notice, a rewind) has no
 * turn of its own: it goes with the turn it follows, or with the next step's
 * when it comes right after a message (the turn it opens, or the running
 * one if that message waits behind it). `before` is when the item just
 * ahead of each happened: what a summary or a rewind is timed from.
 */
export function itemsByTurn(items: readonly TranscriptItem[]) {
  const byTurn = new Map<string, TranscriptItem[]>()
  const before = new Map<string, number>()
  const add = (turn: string, item: TranscriptItem) => {
    const list = byTurn.get(turn) ?? []
    list.push(item)
    byTurn.set(turn, list)
  }
  let previous: TranscriptItem | undefined
  let turn: string | undefined
  let opening = false
  let pending: TranscriptItem[] = []
  for (const item of items) {
    if (previous)
      before.set(
        item.key,
        previous.kind === "tool_call"
          ? (previous.finishedAtMs ?? previous.atMs)
          : previous.atMs
      )
    previous = item
    if ("turn" in item) {
      for (const waiting of pending) add(item.turn, waiting)
      pending = []
      add(item.turn, item)
      turn = item.turn
      opening = item.kind === "user" && item.delivery === "turn"
      continue
    }
    if (item.kind === "model_changed") continue
    const about = item.kind === "notice" ? item.about : undefined
    if (about) add(about, item)
    else if (turn && !opening) add(turn, item)
    else pending.push(item)
  }
  if (turn) for (const waiting of pending) add(turn, waiting)
  return { before, byTurn }
}

/**
 * Failed tries of a request the engine sent again, folded into one note
 * where they happened: how many, over how long, and why.
 */
export function foldRetries(
  items: readonly TranscriptItem[],
  turn: TurnView,
  errorTitle: (kind: ErrorKind) => string
): TranscriptItem[] {
  // While the turn runs, its latest failure is one the engine is about to
  // send again (the turn would have ended otherwise).
  const latest = items.findLastIndex(
    (item) =>
      item.kind === "request_failed" ||
      item.kind === "text" ||
      item.kind === "tool_call"
  )
  const retried = (index: number) => {
    const item = items[index]
    return (
      item?.kind === "request_failed" &&
      (item.retried || (turn.status === "running" && index === latest))
    )
  }
  const folded: TranscriptItem[] = []
  for (let index = 0; index < items.length; index++) {
    const item = items[index]!
    if (!retried(index)) {
      folded.push(item)
      continue
    }
    let end = index
    while (retried(end + 1)) end++
    const tries = items.slice(index, end + 1) as Extract<
      TranscriptItem,
      { kind: "request_failed" }
    >[]
    const ahead = folded.at(-1)
    const from = ahead
      ? ahead.kind === "tool_call"
        ? (ahead.finishedAtMs ?? ahead.atMs)
        : ahead.atMs
      : turn.startedAtMs
    const to = items[end + 1]?.atMs ?? turn.endedAtMs
    const asleep = tries.reduce(
      (sum, failure) => sum + (asleepFor(failure.error.message) ?? 0),
      0
    )
    const last = tries.at(-1)!
    folded.push({
      kind: "notice",
      key: `${item.key}:retried`,
      seq: item.seq,
      atMs: item.atMs,
      level: "info",
      code: "retried",
      text: [
        `Retried ${tries.length}×${to ? ` over ${spanLabel(to - from)}` : ""}`,
        errorTitle(last.error.kind).toLowerCase(),
        ...(asleep ? [`Mac asleep ${spanLabel(asleep)}`] : []),
      ].join(" · "),
    })
    index = end
  }
  return folded
}

/** A line for what the engine did between the agent's steps. */
export function historyActivity(
  item: TranscriptItem,
  before: ReadonlyMap<string, number>
): UserStoryAgentActivity | undefined {
  const base = {
    id: item.key,
    createdAt: new Date(item.atMs).toISOString(),
    kind: "notice" as const,
  }
  const since = before.get(item.key)
  switch (item.kind) {
    case "compaction":
      return {
        ...base,
        title: "Context summarized",
        detail: `Context summarized${since ? ` · ${spanLabel(item.atMs - since)}` : ""}`,
        status: "completed",
      }
    case "rewind": {
      const commands = item.unrevertedCommands.length
      const turns = item.removedTurns
      return {
        ...base,
        title: "Rewound",
        detail: [
          since ? `Rewound to ${clock(since)}` : "Rewound",
          ...(turns ? [`${turns} ${turns === 1 ? "turn" : "turns"} removed`] : []),
          ...(item.workspace.status === "failed" ? ["files not restored"] : []),
          ...(commands
            ? [
                `${commands} ${commands === 1 ? "command" : "commands"} not undone`,
              ]
            : []),
        ].join(" · "),
        status: item.workspace.status === "failed" ? "failed" : "completed",
      }
    }
    case "notice":
      // The turn's own last line says Blame stopped while it ran, and a
      // refused finish already reads "Finish refused" on its own call.
      if (item.code === "recovered" || item.code === "result_rejected")
        return undefined
      return { ...base, ...noticeLine(item) }
    default:
      return undefined
  }
}

function noticeLine(item: Extract<TranscriptItem, { kind: "notice" }>): {
  title: string
  detail: string
  status: "completed" | "failed"
} {
  switch (item.code) {
    case "contract_correction": {
      const tool = /call `([^`]+)`/u.exec(item.text)?.[1]
      return {
        title: "Asked to finish",
        detail: `Blame asked the agent to finish through ${tool ? `\`${tool}\`` : "its result tool"}.`,
        status: "completed",
      }
    }
    case "compaction_failed":
      return {
        title: "Summary failed",
        detail: `Summarizing the conversation failed: ${item.text}`,
        status: "failed",
      }
    default:
      return {
        title: "Notice",
        detail: item.text,
        status: item.level === "warning" ? "failed" : "completed",
      }
  }
}

function clock(ms: number) {
  return new Date(ms).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  })
}

type ToolDetail = {
  input?: { kind?: unknown; run?: unknown; command?: unknown }
  output?: unknown
  durationMs?: number
}

/** A step that only checks on a job running apart, or sleeps before it does. */
function pollOf(activity: UserStoryAgentActivity) {
  if (activity.kind !== "tool" || activity.toolName !== "run_task") return
  if (activity.status === "running") return
  let detail: ToolDetail
  try {
    detail = JSON.parse(activity.detail) as ToolDetail
  } catch {
    return
  }
  const input = detail.input ?? {}
  const command = typeof input.command === "string" ? input.command : ""
  const inspect = input.kind === "inspect"
  if (!inspect && !(input.kind === "command" && /^\s*sleep \d+/u.test(command)))
    return
  return {
    detail,
    inspect,
    // What is watched: the job, or the command run after the sleep.
    watched: inspect
      ? typeof input.run === "string"
        ? input.run
        : undefined
      : command.replace(/^\s*sleep \d+\s*(?:;|&&)?\s*/u, "").trim() ||
        undefined,
  }
}

/**
 * Checks on a job running apart, one after the other (with the sleeps
 * between them), folded into one line: what was watched, how many checks,
 * for how long, and what the last one saw.
 */
export function foldPolling(
  activities: UserStoryAgentActivity[]
): UserStoryAgentActivity[] {
  const folded: UserStoryAgentActivity[] = []
  for (let index = 0; index < activities.length; index++) {
    const polls = []
    for (let next = index; next < activities.length; next++) {
      const poll = pollOf(activities[next]!)
      if (!poll) break
      polls.push({ activity: activities[next]!, ...poll })
    }
    if (polls.length < 2) {
      folded.push(activities[index]!)
      continue
    }
    const first = polls[0]!
    const last = polls.at(-1)!
    const commands = new Set(
      polls.filter((poll) => !poll.inspect).map((poll) => poll.watched)
    )
    const runs = new Set(
      polls.filter((poll) => poll.inspect).map((poll) => poll.watched)
    )
    const watched =
      commands.size === 1 && [...commands][0]
        ? `\`${shortCommand([...commands][0]!)}\``
        : !commands.size && runs.size === 1 && [...runs][0]
          ? [...runs][0]
          : "a running job"
    const checks = polls.filter((poll) => poll.inspect).length || polls.length
    const span =
      Date.parse(last.activity.createdAt) +
      (last.detail.durationMs ?? 0) -
      Date.parse(first.activity.createdAt)
    const seen = lastSeen(polls.findLast((poll) => poll.inspect)?.detail.output)
    folded.push({
      id: `${first.activity.id}:watched`,
      createdAt: first.activity.createdAt,
      kind: "notice",
      title: "Watched",
      detail: [
        `Watched ${watched}`,
        `${checks} ${checks === 1 ? "check" : "checks"}`,
        spanLabel(span),
        ...(seen ? [`last: ${seen}`] : []),
      ].join(" · "),
      status: last.activity.status === "failed" ? "failed" : "completed",
    })
    index += polls.length - 1
  }
  return folded
}

function shortCommand(command: string) {
  const line = command.split("\n")[0]!.trim()
  return line.length > 60 ? `${line.slice(0, 59)}…` : line
}

/** What the last check saw: the job's last line of output, else its state. */
function lastSeen(output: unknown) {
  const data =
    output && typeof output === "object"
      ? (output as { data?: Record<string, unknown> }).data
      : undefined
  const completed = data?.completed as
    { data?: { output?: unknown } } | undefined
  const text = completed?.data?.output
  if (typeof text === "string") {
    const line = text
      .split("\n")
      .map((part) => part.trim())
      .filter((part) => part && !part.startsWith("```"))
      .at(-1)
    if (line) return line.length > 60 ? `${line.slice(0, 59)}…` : line
  }
  if (typeof data?.process === "string") return data.process.replace("_", " ")
  if (typeof output === "string")
    return /"process"\s*:\s*"(\w+)"/u.exec(output)?.[1]?.replace("_", " ")
  return undefined
}
