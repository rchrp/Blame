import type {
  UserStory,
  UserStoryUpdate,
} from "@/components/backlog/data/backlog-data"
import { missingUserStoryTitle } from "./queued-story-title.ts"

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

type SentFields = Pick<
  UserStory,
  "codeSelectionAttachments" | "fileAttachments" | "summary" | "title"
>

/**
 * Whether edits sent with a story bring something that it does not have, as
 * another send made meanwhile left it. What that send gave a story that had
 * no title or description (storyRequest) is no edit.
 */
export function sendsMore(sent: SentFields, edits: UserStoryUpdate) {
  const { codeSelectionAttachments, fileAttachments, summary, title } = edits
  return (
    (title !== undefined &&
      !missingUserStoryTitle(title) &&
      title.trim() !== sent.title.trim()) ||
    (Boolean(summary?.trim()) && summary!.trim() !== sent.summary.trim()) ||
    differ(codeSelectionAttachments, sent.codeSelectionAttachments, (code) => [
      code.path,
      code.startLine,
      code.endLine,
      code.content,
    ]) ||
    differ(fileAttachments, sent.fileAttachments, (file) => [file.name])
  )
}

function differ<Item>(
  edited: readonly Item[] | null | undefined,
  sent: readonly Item[] | null | undefined,
  about: (item: Item) => unknown[]
) {
  if (edited === undefined) return false
  const told = (items: readonly Item[] | null | undefined) =>
    JSON.stringify((items ?? []).map(about))
  return told(edited) !== told(sent)
}

/** A story sent again with changes: it had left without them. */
export class LateChangesError extends Error {
  constructor() {
    super(
      "The story was already on its way to its agent. Move it back to the backlog, then send it again with them."
    )
  }
}

export const emptyStoryRequest =
  "Describe what the agent should do, or give the story a title, then send it again."

export const emptyStoryDraft =
  "Write a title or a description, or attach a file, then save it again."
