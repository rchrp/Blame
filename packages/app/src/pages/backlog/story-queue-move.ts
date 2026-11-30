import type { EnginePlatformClient } from "@blame/agent-runtime/engine-protocol"

import { parseUserStory } from "@/components/backlog/data/backlog-api"

/**
 * Queues, discards or takes a story back. A refusal is thrown, and told
 * where it was asked for: the story stays where it was, and a click must
 * never do nothing.
 */
export async function moveStory(
  engine: Pick<EnginePlatformClient, "call">,
  ...[method, input]:
    | ["storyEnqueue" | "storyToBacklog", { storyId: string }]
    | ["storyDiscard", { storyId: string; reason: string }]
) {
  return parseUserStory(await engine.call(method, input as never))
}
