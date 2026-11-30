import type { EnginePlatformClient } from "@blame/agent-runtime/engine-protocol"

import { parseUserStory } from "@/components/backlog/data/backlog-api"
import { reportError } from "@/lib/report-error"

const failures = {
  storyEnqueue: "Couldn't queue the story",
  storyDiscard: "Couldn't discard the story",
  storyToBacklog: "Couldn't move the story back to the backlog",
}

/**
 * Queues, discards or takes a story back. A refusal is said, then thrown:
 * the story stays where it was, and a click must never do nothing.
 */
export async function moveStory(
  engine: Pick<EnginePlatformClient, "call">,
  ...[method, input]:
    | ["storyEnqueue" | "storyToBacklog", { storyId: string }]
    | ["storyDiscard", { storyId: string; reason: string }]
) {
  try {
    return parseUserStory(await engine.call(method, input as never))
  } catch (error) {
    reportError(failures[method], error, { id: `story-move-${input.storyId}` })
    throw error
  }
}
