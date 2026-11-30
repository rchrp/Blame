import * as React from "react"

import type { UserStory } from "@/components/backlog/data/backlog-data"
import {
  useStoryQueueEntry,
  useStoryQueueKnown,
} from "@/components/backlog/data/story-queue-store"
import {
  storyPlace,
  type StoryServer,
} from "@/components/backlog/lifecycle/story-place"
import { storyProgress } from "@/components/backlog/lifecycle/story-progress"
import { usePlatform } from "@/context/platform"
import { readStoryRunMode } from "@/lib/runtime-preference"
import { useStoryServers } from "@/lib/story-servers"
import { useStoryMove } from "@/pages/backlog/story-transitions"

/** Where a story runs, with the person's server when it runs on one. */
export function useStoryPlace(
  story: Pick<UserStory, "runMode" | "runnerId" | "workspaceMode"> | undefined
) {
  const servers = useStoryServers(usePlatform().storyServers)
  const runnerId = story?.runnerId
  const server: StoryServer | undefined = runnerId
    ? servers.find((each) => each.runnerId === runnerId)
    : undefined
  return {
    place: story ? storyPlace(story, readStoryRunMode()) : ("local" as const),
    server,
  }
}

/** What a story goes through now, for its card and its drawer alike. */
export function useStoryProgress(
  story: UserStory,
  { cleaning }: { cleaning?: boolean } = {}
) {
  const { place, server } = useStoryPlace(story)
  const queue = useStoryQueueEntry(story.id)
  const queueKnown = useStoryQueueKnown()
  const move = useStoryMove(story.id)
  return React.useMemo(
    () =>
      storyProgress({
        cleaning,
        move,
        place,
        queue,
        queueKnown,
        server,
        story,
      }),
    [cleaning, move, place, queue, queueKnown, server, story]
  )
}
