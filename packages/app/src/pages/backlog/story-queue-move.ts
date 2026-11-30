import type { EnginePlatformClient } from "@blame/agent-runtime/engine-protocol"
import { toast } from "sonner"

import { parseUserStory } from "@/components/backlog/data/backlog-api"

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
    toast.error(failures[method], {
      description: moveFailure(error),
      id: `story-move-${input.storyId}`,
      position: "bottom-right",
    })
    throw error
  }
}

/** Why, without what the desktop's IPC adds before it. */
export function moveFailure(error: unknown) {
  return (error instanceof Error ? error.message : String(error)).replace(
    /^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i,
    ""
  )
}
