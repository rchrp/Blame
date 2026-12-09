import type { AssistantBlock } from "../protocol.js";

/**
 * Whether a reasoning block is narration: the words a Claude model writes to
 * the person between its tool calls, which the server returns as a thinking
 * block (so they replay as one) whose signature tags them `narration`.
 * Claude Code shows them as the model's words, and so do we: they answer
 * the person, acknowledge a message sent mid-turn, or say what comes next.
 *
 * The tag sits in the signature's envelope, a protobuf: field 2, then its
 * field 1, then the string of its field 8 (Claude Code reads it the same
 * way). An unreadable or older signature is ordinary thinking.
 */
export function isNarration(block: AssistantBlock): boolean {
  if (block.type !== "reasoning" || !block.text.trim()) return false;
  const native = block.native;
  if (native?.wire !== "anthropic-messages") return false;
  const item = native.item;
  if (!item || typeof item !== "object" || Array.isArray(item)) return false;
  const signature = (item as { signature?: unknown }).signature;
  if (typeof signature !== "string" || !signature) return false;
  const envelope = decodeBase64(signature);
  if (!envelope) return false;
  const outer = lengthField(envelope, 2);
  const inner = outer && lengthField(outer, 1);
  const kind = inner && lengthField(inner, 8);
  return kind !== undefined && ascii(kind) === NARRATION;
}

const NARRATION = "narration";

function decodeBase64(value: string): Uint8Array | undefined {
  try {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++)
      bytes[index] = binary.charCodeAt(index);
    return bytes;
  } catch {
    return undefined;
  }
}

/** The bytes of the first length-delimited field `number`, if any. */
function lengthField(
  bytes: Uint8Array,
  number: number,
): Uint8Array | undefined {
  let at = 0;
  while (at < bytes.length) {
    const key = varint(bytes, at);
    if (!key) return undefined;
    at = key.next;
    const wireType = key.value % 8;
    const field = Math.floor(key.value / 8);
    if (wireType === 0) {
      const skipped = varint(bytes, at);
      if (!skipped) return undefined;
      at = skipped.next;
    } else if (wireType === 1) at += 8;
    else if (wireType === 5) at += 4;
    else if (wireType === 2) {
      const length = varint(bytes, at);
      if (!length || length.next + length.value > bytes.length)
        return undefined;
      if (field === number)
        return bytes.subarray(length.next, length.next + length.value);
      at = length.next + length.value;
    } else return undefined;
  }
  return undefined;
}

function varint(
  bytes: Uint8Array,
  start: number,
): { value: number; next: number } | undefined {
  let value = 0;
  let scale = 1;
  for (let at = start; at < bytes.length && at < start + 8; at++) {
    const byte = bytes[at]!;
    value += (byte & 0x7f) * scale;
    if (byte < 0x80) return { value, next: at + 1 };
    scale *= 128;
  }
  return undefined;
}

function ascii(bytes: Uint8Array): string {
  return String.fromCharCode(...bytes);
}
