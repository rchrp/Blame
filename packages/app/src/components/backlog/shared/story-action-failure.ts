import type { BacklogAction } from "@/components/backlog/data/backlog-data"
import type { DrawerAction } from "@/components/backlog/shared/backlog-types"
import { LateChangesError } from "../../../pages/backlog/story-request.ts"

/** What could not be done, for an action that failed. */
export function storyActionFailure(
  action: BacklogAction | DrawerAction,
  error?: unknown
) {
  // The story itself was sent.
  if (error instanceof LateChangesError) return "Your last changes weren't sent"
  switch (action) {
    case "Send to Dev Agent":
      return "Couldn't send the story to its agent"
    case "Save as Draft":
    case "Save Changes":
      return "Couldn't save the story"
    case "Discard":
      return "Couldn't discard the story"
    case "Delete Permanently":
      return "Couldn't delete the story"
    case "Open PR":
      return "Couldn't open the pull request"
    case "Approve & Merge":
    case "Approve, Merge & Push":
      return "Couldn't approve the story"
    default:
      return "Couldn't update the story"
  }
}
