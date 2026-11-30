import type { UserStory } from "../../components/backlog/data/backlog-data.ts"

type RecoveredStory = UserStory & { worktree: string }

export function activePreviewStory(story: UserStory): story is RecoveredStory {
  return (
    (story.status === "in-progress" || story.status === "in-review") &&
    Boolean(story.worktree) &&
    Boolean(story.previewUrl || story.runConfigurationId) &&
    !inCloudSandbox(story)
  )
}

// Its preview is its sandbox's own. A question about its folder goes to its
// sandbox (story-server-placement-sync.tsx), which it wakes, and that costs
// the person money: recovery, which nobody asked for, has none for it.
function inCloudSandbox({ runMode, workspaceMode }: UserStory) {
  return workspaceMode === "cloud-mirror" || runMode === "vercel-compose"
}

/**
 * Whether the preview's containers run in this computer's Blame Runtime: a
 * server has its own Docker.
 */
export function usesBlameRuntime({
  runnerId,
  workspaceMode,
}: Pick<UserStory, "runnerId" | "workspaceMode">) {
  return workspaceMode === "local-container" && !runnerId
}

// Recovery restarts a story's preview that went down. While the window is
// hidden only the agents at work use previews: only theirs are kept up,
// the others recover once the window shows again.
export function previewRecoveryStories(stories: UserStory[], hidden: boolean) {
  return stories
    .filter(activePreviewStory)
    .filter((story) => !hidden || story.agentStatus === "Running")
}

// What preview recovery looks at: it runs again when this changes.
export function previewRecoveryStateKey(stories: UserStory[]) {
  return stories
    .filter(activePreviewStory)
    .map((story) =>
      [
        story.id,
        story.status,
        story.worktree,
        story.workspaceMode,
        story.previewUrl,
        story.runConfigurationId,
      ].join("\0")
    )
    .sort()
    .join("\n")
}
