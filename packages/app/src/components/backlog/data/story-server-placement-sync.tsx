import * as React from "react"

import { useBacklogSelector } from "@/components/backlog/data/backlog-store"
import { unfinishedStories } from "@/components/backlog/data/unfinished-stories"
import { usePlatform } from "@/context/platform"
import { readRuntimePreference } from "@/lib/runtime-preference"

/**
 * Tells the desktop app which stories of the backlog run on a Blame server,
 * or in their own Cloud Sandbox, with their session and worktree: each call
 * about one then goes there, never to this computer's engine (reading a
 * session there would end its turn). Told once the backlog is loaded, even
 * with none.
 */
export function StoryServerPlacementSync() {
  const client = usePlatform().storyServers
  const placements = useBacklogSelector((backlog) =>
    backlog.loading
      ? undefined
      : JSON.stringify({
          projectId: backlog.projectId ?? null,
          stories: backlog.stories.flatMap((story) => {
            const cloud = story.runMode === "vercel-compose"
            const runnerId = cloud ? `cloud:${story.id}` : story.runnerId
            if (!runnerId) return []
            return [
              {
                storyId: story.id,
                projectId: story.projectId,
                runnerId,
                session: story.engineSessionId ?? null,
                worktree: story.worktree ?? null,
                targetBranch: story.targetBranch ?? null,
                ...(cloud
                  ? {
                      title: story.title,
                      branch: story.branch ?? null,
                      status: story.status,
                      agentStatus: story.agentStatus ?? null,
                      waitsFor: unfinishedStories(story, backlog.stories),
                    }
                  : {}),
              },
            ]
          }),
        })
  )
  React.useEffect(() => {
    if (!client || placements === undefined) return
    const { projectId, stories } = JSON.parse(placements) as {
      projectId: string | null
      stories: Parameters<typeof client.place>[0]
    }
    // Sending a project to the cloud is what the person agreed to once.
    const consentAt = readRuntimePreference().confirmedCloudUploadAt
    void client
      .place(
        stories.map((story) =>
          story.runnerId.startsWith("cloud:") && consentAt
            ? { ...story, consentAt }
            : story
        ),
        projectId
      )
      .catch(() => undefined)
  }, [client, placements])
  return null
}
