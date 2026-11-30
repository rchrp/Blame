import type { StoryDependency } from "@blame/agent-runtime/engine-protocol"

import type { UserStory } from "@/components/backlog/data/backlog-data"

type Story = Pick<
  UserStory,
  "id" | "startsAfter" | "status" | "storyNumber" | "title"
>

/**
 * The stories a story starts after that are not done, as its card names
 * them; a deleted one by its id alone.
 */
export function unfinishedStories(
  story: Pick<Story, "startsAfter">,
  stories: readonly Story[]
): StoryDependency[] {
  return (story.startsAfter ?? []).flatMap((id) => {
    const found = stories.find((each) => each.id === id)
    if (!found) return [{ id }]
    if (found.status === "done") return []
    const { status, storyNumber, title } = found
    return [{ id, status, storyNumber, title }]
  })
}
