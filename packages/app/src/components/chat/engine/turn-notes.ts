// What a turn's records say about how it went, apart from its steps: the
// work that stands unchecked, how a stopped turn ended. One short line each,
// for the shared timeline (transcript-conversation.ts).

import { unverifiedChecks } from "@blame/engine-client/transcript"
import type { TranscriptItem, TurnView } from "@blame/engine-client/transcript"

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
