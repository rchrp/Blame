/**
 * What a queued story asks its agent, which reads its description only:
 * that, else its title, else the files that come with it. None when there is
 * nothing to work on.
 */
export function storyRequest(story: {
  attachments: boolean
  summary: string
  title: string
  untitled: boolean
}) {
  if (story.summary.trim()) return story.summary
  if (story.title.trim() && !story.untitled) return story.title.trim()
  return story.attachments ? "See the attached files." : undefined
}

export const emptyStoryRequest =
  "Describe what the agent should do, or give the story a title, then send it again."

export const emptyStoryDraft =
  "Write a title or a description, or attach a file, then save it again."
