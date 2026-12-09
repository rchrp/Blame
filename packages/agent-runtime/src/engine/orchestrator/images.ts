// The screenshots of an epic's stories: what a story's agent showed with
// its finished turn reaches the orchestrator's model in `story_report`, and
// the orchestrator may show some of them with its own reply (`end_turn`).

import type { OrchestratorToolInputs } from "../orchestrator-protocol.js";
import type { EngineSessionStatus } from "../protocol.js";
import type { ToolContentBlock, ToolOutput } from "../tool.js";
import type { EpicReading } from "./reading.js";

/** At most this many screenshots of a report reach the model. */
export const reportImageLimit = 4;
/** At most this many go with the orchestrator's reply. */
export const replyImageLimit = 6;

type EndImages = NonNullable<OrchestratorToolInputs["end_turn"]["images"]>;

/** A story's report, with the screenshots of its last reply after it. */
export function reportOutput(
  report: Record<string, unknown>,
  status: EngineSessionStatus | undefined,
): ToolOutput {
  const images = (status?.lastReplyImages ?? []).slice(0, reportImageLimit);
  if (!images.length) return { json: report };
  const content: ToolContentBlock[] = [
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
  ];
  for (const { blob } of images) content.push({ type: "image", blob });
  return { content };
}

/**
 * The images `end_turn` shows, each a screenshot one of the epic's stories
 * showed with its last reply; anything else is refused by name.
 */
export async function replyImages(
  look: EpicReading,
  images: EndImages | undefined,
): Promise<EndImages | string> {
  if (!images?.length) return [];
  if (images.length > replyImageLimit)
    return `At most ${replyImageLimit} images go with a reply; ${images.length} were given.`;
  const known = new Set<string>();
  for (const story of look.epicStories()) {
    const status = await look.status(story.id);
    for (const image of status?.lastReplyImages ?? [])
      known.add(`screenshot:${image.id}`);
  }
  const unknown = images.filter((image) => !known.has(image.ref));
  if (unknown.length)
    return `${unknown.map((image) => image.ref).join(", ")} is not a screenshot a story of the epic showed with its last reply (story_report lists them).`;
  return images.map((image) => ({
    ref: image.ref,
    caption: (image.caption ?? "").trim(),
  }));
}
