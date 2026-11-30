import type {
  UserStory,
  UserStoryUpdate,
} from "@/components/backlog/data/backlog-data"
import type { StoryQueueEntry } from "../../components/backlog/data/story-queue-entries.ts"
import type { StoryPlace } from "../../components/backlog/lifecycle/story-place.ts"
import type { KeptStoryTitle } from "./kept-story-titles.ts"

// A queued story with no title gets one written for it, with the run
// configuration its request is about. The story never waits for them: it is
// queued first, and they come once they can. Nothing is named after its run
// configuration, which is saved as soon as it is known; its title may wait
// (titleStillNames).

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
  | "agentStatus"
  | "runConfigurationId"
  | "status"
  | "summary"
  | "title"
  | "worktree"
>

/** Whether a story joining the queue needs a title or a run configuration. */
export function queuedStoryNeedsTitle(
  story: Pick<TitledStory, "runConfigurationId" | "title">,
  configurations: readonly { id: string }[]
) {
  return (
    missingUserStoryTitle(story.title) ||
    (configurations.length > 0 &&
      !configurations.some(({ id }) => id === story.runConfigurationId))
  )
}

/** Tells one request from another: what is written for one is not for the next. */
export function requestMark(summary: string) {
  const request = summary.trim()
  let hash = 0x811c9dc5
  for (let index = 0; index < request.length; index += 1)
    hash = Math.imul(hash ^ request.charCodeAt(index), 0x01000193)
  return `${request.length}:${(hash >>> 0).toString(36)}`
}

/**
 * What to write of what comes late, from the story as it is now: a title
 * typed, or a run configuration picked, meanwhile is the person's. The title
 * is left out while something may still be named after it, and the run
 * configuration once it was saved: the person may have changed it since.
 */
export function lateTitleUpdate(
  story: Pick<TitledStory, "runConfigurationId" | "summary" | "title">,
  kept: Pick<
    KeptStoryTitle,
    "configurations" | "configured" | "generated" | "request"
  >,
  named: boolean
): UserStoryUpdate | undefined {
  const { configurations, configured, generated, request } = kept
  if (!generated || requestMark(story.summary) !== request) return undefined
  const update: UserStoryUpdate = {}
  if (!named && missingUserStoryTitle(story.title))
    update.title = generated.title
  // With none to choose from, none was chosen: the story keeps its own.
  if (
    !configured &&
    configurations.length > 0 &&
    !configurations.includes(story.runConfigurationId ?? "")
  ) {
    const next = generated.runConfigurationId ?? null
    if (next !== (story.runConfigurationId ?? null))
      update.runConfigurationId = next
  }
  return Object.keys(update).length ? update : undefined
}

/**
 * The run configuration to prepare a story's preview with: its own, else the
 * one just chosen for it, which may not be on the story yet.
 */
export function preparedRunConfiguration(
  story: Pick<TitledStory, "runConfigurationId">,
  chosen: string | null | undefined,
  configurations: readonly { id: string }[]
) {
  const own = story.runConfigurationId
  return chosen === undefined || configurations.some(({ id }) => id === own)
    ? own
    : chosen
}

// The engine gives one up after two minutes: asked for longer ago, with no
// answer, the window that asked is gone.
const askedForMs = 130_000

/** What to do now for a story whose title was asked for. */
export function nextTitleStep(input: {
  kept: KeptStoryTitle
  /** None when its project, read again, no longer has it. */
  story: TitledStory | undefined
  place: StoryPlace
  queue: StoryQueueEntry | undefined
  /** This window asked, and waits for the answer. */
  asking: boolean
  now: number
}):
  | { do: "ask" | "forget" }
  /** Its title waits (`named`), or is saved with what is left to save. */
  | { do: "save"; named: boolean }
  | { do: "wait"; until?: number } {
  const { asking, kept, now, place, queue, story } = input
  const until = kept.askedAt + askedForMs
  // A story just created may not be listed yet.
  if (!story) return now < until ? { do: "wait", until } : { do: "forget" }
  if (kept.generated) {
    const named = titleStillNames({
      place,
      queue,
      story,
      tried: Boolean(kept.tried),
    })
    return named && kept.configured ? { do: "wait" } : { do: "save", named }
  }
  if (asking) return { do: "wait" }
  // Taken back, dropped or done since: sent again, it asks again.
  if (!["ready", "in-progress", "in-review"].includes(story.status))
    return { do: "forget" }
  return now < until ? { do: "wait", until } : { do: "ask" }
}

/**
 * Whether the title may still name something, so that it must not change
 * now. The first try to start a story on this computer or on a server names
 * its branch and its worktree after its title. The next tries keep them, but
 * a server with an older Blame names them again each time: changed between
 * two tries, its second one would make others and leave the first ones
 * behind. Direct works in the project folder and a sandbox names its branch
 * once, when the project gets there: neither waits. Once its agent works,
 * nothing is named after the title any more.
 */
export function titleStillNames(input: {
  story: Pick<TitledStory, "agentStatus" | "status" | "worktree">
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
