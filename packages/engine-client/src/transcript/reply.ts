import type { BlobRef } from "../generated/protocol.js";
import type { TranscriptItem, TurnView } from "./model.js";

/**
 * The turn's reply: its accepted finish summary, else its last assistant
 * text. A turn that stopped after the finish was refused because checks
 * still fail keeps that text as its reply, unverified, with a note naming
 * the checks.
 */
export function turnReply(turn: TurnView, items: readonly TranscriptItem[]): string | undefined {
  const reply = replyOf(turn, items);
  const failing = unverifiedChecks(turn);
  if (reply === undefined || !failing) return reply;
  return `${reply.trimEnd()}\n\n> **Not verified:** the last run of \`${failing}\` failed.`;
}

/**
 * The checks a turn ended with still failing, when it stopped without an
 * accepted finish because they failed: its reply is not verified.
 */
export function unverifiedChecks(turn: Pick<TurnView, "outcome">): string | undefined {
  const outcome = turn.outcome;
  if (outcome?.status !== "contract_unmet") return undefined;
  const refused = outcome.refused;
  if (refused?.kind !== "failing_checks" || !refused.tasks.length) return undefined;
  return refused.tasks.join(", ");
}

/**
 * The turn's reply alone, without the note `turnReply` adds when checks
 * still fail: for a view that says it apart.
 */
export function turnReplyText(turn: TurnView, items: readonly TranscriptItem[]): string | undefined {
  return replyOf(turn, items);
}

function replyOf(turn: TurnView, items: readonly TranscriptItem[]): string | undefined {
  if (!turn.outcome) return undefined;

  let text: string | undefined;
  for (const item of items) {
    if (!("turn" in item) || item.turn !== turn.turn) continue;
    if (item.kind === "text" && item.text.trim()) text = item.text;
    if (item.kind === "tool_call" && item.name === "finish_task" && item.state === "completed") {
      const input = item.input;
      const summary = input && typeof input === "object" && !Array.isArray(input)
        ? input.summary
        : undefined;
      if (typeof summary === "string" && summary.trim()) return summary;
    }
  }
  return text;
}

// The calls that end a turn and may show images with its reply: a story's
// finish, and the orchestrator's end of turn (it picks among its stories').
const replyImageTools = new Set(["finish_task", "end_turn"]);

/**
 * The screenshots an accepted finish attached to the reply (`images` of
 * finish_task or end_turn, refs `screenshot:<id>`), in order, each once.
 */
export function turnReplyImages(
  turn: TurnView,
  items: readonly TranscriptItem[],
): Array<{ caption: string; id: string }> {
  let input: unknown;
  for (const item of items)
    if (
      "turn" in item &&
      item.turn === turn.turn &&
      item.kind === "tool_call" &&
      replyImageTools.has(item.name) &&
      item.state === "completed"
    )
      input = item.input;
  const images =
    input && typeof input === "object" && !Array.isArray(input)
      ? (input as { images?: unknown }).images
      : undefined;
  if (!Array.isArray(images)) return [];
  const result: Array<{ caption: string; id: string }> = [];
  for (const image of images) {
    if (!image || typeof image !== "object" || Array.isArray(image)) continue;
    const { ref, caption } = image as { ref?: unknown; caption?: unknown };
    const id = typeof ref === "string" ? /^screenshot:([0-9a-f]{64})$/u.exec(ref)?.[1] : undefined;
    if (!id || result.some((known) => known.id === id)) continue;
    result.push({ caption: typeof caption === "string" ? caption : "", id });
  }
  return result;
}

/**
 * The same images with the blobs that hold them: the screenshots the
 * session's tools returned. One no result of the session holds is left
 * out (nothing could send it to a model).
 */
export function turnReplyImageBlobs(
  turn: TurnView,
  items: readonly TranscriptItem[],
): Array<{ caption: string; id: string; blob: BlobRef }> {
  const wanted = turnReplyImages(turn, items);
  if (!wanted.length) return [];
  const blobs = new Map<string, BlobRef>();
  for (const item of items)
    if (item.kind === "tool_call")
      for (const block of item.result ?? [])
        if (block.type === "image") blobs.set(block.blob.sha256, block.blob);
  return wanted.flatMap((image) => {
    const blob = blobs.get(image.id);
    return blob ? [{ ...image, blob }] : [];
  });
}
