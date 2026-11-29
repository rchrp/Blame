import * as React from "react"

import { useBacklogSelector } from "@/components/backlog/data/backlog-store"
import { usePlatform } from "@/context/platform"

/**
 * Tells the desktop app which stories of the backlog run on a Blame server,
 * with their session and worktree: each call about one then goes to that
 * server, never to this computer's engine (reading a session there would
 * end its turn). Told once the backlog is loaded, even with none.
 */
export function StoryServerPlacementSync() {
  const client = usePlatform().storyServers
  const placements = useBacklogSelector((backlog) =>
    backlog.loading
      ? undefined
      : JSON.stringify({
          projectId: backlog.projectId ?? null,
          stories: backlog.stories.flatMap((story) =>
            story.runnerId
              ? [
                  {
                    storyId: story.id,
                    projectId: story.projectId,
                    runnerId: story.runnerId,
                    session: story.engineSessionId ?? null,
                    worktree: story.worktree ?? null,
                    targetBranch: story.targetBranch ?? null,
                  },
                ]
              : []
          ),
        })
  )
  React.useEffect(() => {
    if (!client || placements === undefined) return
    const { projectId, stories } = JSON.parse(placements) as {
      projectId: string | null
      stories: Parameters<typeof client.place>[0]
    }
    void client.place(stories, projectId).catch(() => undefined)
  }, [client, placements])
  return null
}
