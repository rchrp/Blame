// The screenshots of an epic's stories: what a story's agent showed with
// its finished turn reaches the orchestrator's model in `story_report`, and
// the orchestrator may show some of them with its own reply (`end_turn`).

import type { OrchestratorToolInputs } from "../orchestrator-protocol.js";
import type { ApiConnection } from "../../types.js";
import type { EngineSessionStatus } from "../protocol.js";
import type { ToolContentBlock, ToolOutput } from "../tool.js";
import type { OrchestratorState } from "./state.js";

/** At most this many screenshots of a report reach the model. */
export const reportImageLimit = 4;
/** At most this many go with the orchestrator's reply. */
export const replyImageLimit = 6;

type EndImages = NonNullable<OrchestratorToolInputs["end_turn"]["images"]>;

type ReplyImage = NonNullable<EngineSessionStatus["lastReplyImages"]>[number];
/** An image's bytes, for one whose blob is in another engine's store. */
export type ImageBytes = (
  image: ReplyImage,
) => Promise<ToolContentBlock | undefined>;

/**
 * A story's report, with the screenshots of its last reply after it. One
 * from a story on the VM's engine goes as its bytes (`bytes`), read from
 * the account: a blob the orchestrator's engine lacks would fail its turn.
 * One that cannot be read yet is left out.
 */
export async function reportOutput(
  report: Record<string, unknown>,
  status: EngineSessionStatus | undefined,
  bytes?: ImageBytes,
  shown?: (ids: string[]) => Promise<void>,
): Promise<ToolOutput> {
  const images: Array<ReplyImage & { block: ToolContentBlock }> = [];
  for (const image of (status?.lastReplyImages ?? []).slice(
    0,
    reportImageLimit,
  )) {
    const block = bytes
      ? await bytes(image).catch(() => undefined)
      : ({ type: "image", blob: image.blob } as const);
    if (block) images.push({ ...image, block });
  }
  if (!images.length) return { json: report };
  await shown?.(images.map((image) => image.id));
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify({
          ...report,
          images: images.map(({ id, caption }) => ({
            ref: `screenshot:${id}`,
            caption,
          })),
        }),
      },
      ...images.map((image) => image.block),
    ],
  };
}

/** Kept with the epic: the screenshots a report showed the orchestrator. */
export function rememberShown(state: OrchestratorState, epicId: string) {
  return (ids: string[]) =>
    state.change(epicId, (entry) => {
      entry.shownImages = [
        ...new Set([...(entry.shownImages ?? []), ...ids]),
      ].slice(-48);
    });
}

const replicationDelays = [250, 750, 1500];

/** The image as the account keeps it (`/engine/blobs/<sha256>`), tried while it replicates. */
export function accountImage(connection: ApiConnection): ImageBytes {
  return async ({ blob }) => {
    const url = `${connection.url.replace(/\/$/u, "")}/engine/blobs/${blob.sha256}`;
    for (let attempt = 0; ; attempt += 1) {
      const response = await fetch(url, {
        headers: connection.token
          ? { Authorization: `Bearer ${connection.token}` }
          : {},
      });
      if (response.ok)
        return {
          type: "image",
          data: Buffer.from(await response.arrayBuffer()).toString("base64"),
          mediaType: blob.media_type,
        };
      const delay = replicationDelays[attempt];
      if (response.status !== 404 || delay === undefined) return undefined;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  };
}

/**
 * The images `end_turn` shows, each a screenshot one of the epic's stories
 * showed with its last reply; anything else is refused by name.
 */
export function replyImages(
  shown: readonly string[] | undefined,
  images: EndImages | undefined,
): EndImages | string {
  if (!images?.length) return [];
  if (images.length > replyImageLimit)
    return `At most ${replyImageLimit} images go with a reply; ${images.length} were given.`;
  // What a report showed it, a story merged since included: its own
  // conversation holds those images, so the reply can show them.
  const known = new Set((shown ?? []).map((id) => `screenshot:${id}`));
  const unknown = images.filter((image) => !known.has(image.ref));
  if (unknown.length)
    return `${unknown.map((image) => image.ref).join(", ")} is not a screenshot a story of the epic showed with its last reply (story_report lists them).`;
  return images.map((image) => ({
    ref: image.ref,
    caption: (image.caption ?? "").trim(),
  }));
}
