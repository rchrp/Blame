import type { UserStory } from "@/components/backlog/data/backlog-data"
import { useBacklogSelector } from "@/components/backlog/data/backlog-store"
import { StoryProgressPanel } from "@/components/backlog/lifecycle/story-progress-view"
import { useStoryProgress } from "@/components/backlog/lifecycle/use-story-progress"

/** The open story's progress: what its card says, with the steps of its start. */
export function StoryDrawerProgress({ story }: { story: UserStory }) {
  const cleaning = useBacklogSelector((backlog) => backlog.storyCleanup(story))
  const progress = useStoryProgress(story, { cleaning })
  return <StoryProgressPanel progress={progress} story={story} />
}
