import type {
  UserStory,
  UserStoryUpdate,
} from "@/components/backlog/data/backlog-data"
import type { StoryQueueEntry } from "../../components/backlog/data/story-queue-entries.ts"
import type { StoryPlace } from "../../components/backlog/lifecycle/story-place.ts"

// A queued story with no title gets one written for it, with the run
// configuration its request is about. The story never waits for them: it is
// queued first, and they come once they can.

const untitledUserStoryTitle = "Untitled user story"

export function missingUserStoryTitle(title: string) {
  const value = title.trim()
  return !value || value.toLowerCase() === untitledUserStoryTitle.toLowerCase()
}

export type GeneratedStoryTitle = {
  title: string
  runConfigurationId?: string | null
}

type TitledStory = Pick<
  UserStory,
  "agentStatus" | "runConfigurationId" | "status" | "title" | "worktree"
>

/** Whether a story joining the queue needs a title or a run configuration. */
export function queuedStoryNeedsTitle(
  story: Pick<TitledStory, "runConfigurationId" | "title">,
  configurations: readonly { id: string }[]
) {
  return (
    missingUserStoryTitle(story.title) ||
    (configurations.length > 0 && !knownConfiguration(story, configurations))
  )
}

/**
 * What to write of a title that comes late, from the story as it is now: a
 * title typed, or a run configuration picked, meanwhile is the person's.
 */
export function lateTitleUpdate(
  story: Pick<TitledStory, "runConfigurationId" | "title">,
  generated: GeneratedStoryTitle,
  configurations: readonly { id: string }[]
): UserStoryUpdate | undefined {
  const update: UserStoryUpdate = {}
  if (missingUserStoryTitle(story.title)) update.title = generated.title
  if (!knownConfiguration(story, configurations)) {
    const next = generated.runConfigurationId ?? null
    if (next !== (story.runConfigurationId ?? null))
      update.runConfigurationId = next
  }
  return Object.keys(update).length ? update : undefined
}

/**
 * Whether the title may still name something, so that it must not change
 * now. Each try to start a story on this computer or on a server names its
 * branch and its worktree after its title: changed between two tries, the
 * second one would make others and leave the first ones behind. Direct works
 * in the project folder and a sandbox names its branch once, when the
 * project gets there: neither waits. Once its agent works, nothing is named
 * after the title any more.
 */
export function titleStillNames(input: {
  story: TitledStory
  place: StoryPlace
  queue: StoryQueueEntry | undefined
  /** A try was seen to go far enough to have made its worktree. */
  tried: boolean
}) {
  const { place, queue, story, tried } = input
  if (place === "direct" || place === "cloud") return false
  if (story.status === "in-review" || story.status === "done") return false
  if (story.status === "in-progress") return !story.agentStatus
  // A try that failed recorded its worktree, or may have made it.
  if (story.worktree || tried) return true
  if (story.status !== "ready") return false
  // Waiting for something else, no try has got to its worktree. With
  // nothing said of it, one may begin at any time.
  return (
    !queue?.wait ||
    queue.wait.kind === "error" ||
    queue.starting ||
    queue.step !== undefined
  )
}

/** Whether the queue says that a try may have made the story's worktree. */
export function startWasTried(queue: StoryQueueEntry | undefined) {
  return (
    queue?.wait?.kind === "error" ||
    queue?.step === "workspace" ||
    queue?.step === "agent"
  )
}

function knownConfiguration(
  story: Pick<TitledStory, "runConfigurationId">,
  configurations: readonly { id: string }[]
) {
  return configurations.some(({ id }) => id === story.runConfigurationId)
}
