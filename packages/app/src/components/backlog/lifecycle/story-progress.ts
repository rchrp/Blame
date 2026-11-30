import type {
  StoryStartStep,
  StoryWaitReason,
} from "@blame/agent-runtime/engine-protocol"

import type { UserStory } from "@/components/backlog/data/backlog-data"
import { readableError } from "../../../lib/readable-error.ts"
import { storyWaitText } from "../data/story-wait-text.ts"
import type { StoryQueueEntry } from "../data/story-queue-entries.ts"
import { placeWords, type StoryPlace, type StoryServer } from "./story-place.ts"

// What a story goes through, from the queue to the end of its review, the
// same wherever it runs. Its card and its drawer show this and nothing
// else: each mode only brings its data (story-place.ts).

export type StoryStage =
  | "draft"
  /** Sent to the queue from this window, not there yet. */
  | "queueing"
  /** Queued, and nothing more is known of it. */
  | "queued"
  /** Queued, and something it needs is not there yet. */
  | "waiting"
  | "starting"
  /** Its last start failed: Blame tries again on its own. */
  | "failed"
  | "working"
  | "paused"
  | "review"
  | "done"
  | "discarded"
  /** Being discarded, taken back, deleted or cleaned up. */
  | "leaving"

/** What the person just asked for, until it is done. */
export type StoryMove = "queue" | "backlog" | "discard" | "delete"

export type StoryProgressStep = {
  id: StoryStartStep
  label: string
  state: "done" | "current" | "next"
}

export type StoryProgress = {
  stage: StoryStage
  badge?: string
  /** What happens now, in a few words: none while its card says enough. */
  text?: string
  /** Something is at work on it now, as opposed to a wait. */
  busy: boolean
  /** The story waits for the person, or for a machine that is away. */
  attention: boolean
  /** Why the last start failed, kept while the next one is tried. */
  error?: string
  /** The steps of its start, when its host says which one it is at. */
  steps?: StoryProgressStep[]
  /** When this window saw the current step begin; never guessed. */
  since?: number
  /** Another try can be asked for now. */
  retry: boolean
}

export type StoryProgressInput = {
  story: Pick<UserStory, "agentLastError" | "agentStatus" | "status">
  place: StoryPlace
  /** The person's server it runs on; none when this computer has no such server. */
  server?: StoryServer
  /** What the queue says of it: nothing, or not read yet when not `queueKnown`. */
  queue?: StoryQueueEntry
  queueKnown: boolean
  move?: StoryMove
  cleaning?: boolean
}

export function storyProgress(input: StoryProgressInput): StoryProgress {
  const { move, place, server, story } = input
  if (move && move !== "queue") return plain("leaving", input, moveText(move))
  if (input.cleaning)
    return plain("leaving", input, placeWords(place, server).cleaning)
  switch (story.status) {
    case "ready":
      return queuedProgress(input)
    case "in-progress":
      return workingProgress(input)
    case "in-review":
      return away(plain("review", input), input)
    case "done":
      return plain("done", input)
    case "backlog":
      return move === "queue"
        ? plain("queueing", input, "Joining the queue")
        : plain("draft", input)
    case "discarded":
      return move === "queue"
        ? plain("queueing", input, "Joining the queue")
        : plain("discarded", input)
  }
}

function queuedProgress(input: StoryProgressInput): StoryProgress {
  const { place, queue, server } = input
  // What its server last said of it may be old: its link comes first.
  if (place === "server" && server?.state !== "connected") {
    if (server?.state === "connecting") return starting(input, "machine")
    return {
      ...plain("waiting", input),
      attention: true,
      text: server
        ? `${server.name} is not connected: the story starts once it answers`
        : "Its server is not set up on this computer",
    }
  }
  const wait = queue?.wait
  const error = startError(input)
  // Each try checks again what the story waits for: the wait stays until a
  // try gets past it, rather than come and go with each one.
  if (wait && waits(wait) && !pastCheck(wait, queue)) {
    return {
      ...plain("waiting", input),
      attention: needsThePerson(wait),
      busy: preparing(wait),
      text: storyWaitText(wait),
    }
  }
  if (queue?.step || queue?.starting || wait?.kind === "cloud-sandbox")
    return {
      ...starting(
        input,
        queue?.step ?? (wait?.kind === "cloud-sandbox" ? "machine" : undefined)
      ),
      ...(error ? { error } : {}),
    }
  if (error)
    return {
      ...plain("failed", input),
      error,
      retry: true,
      text: "Blame tries again on its own",
    }
  // A window that does not know the queue does not guess.
  return plain(
    "queued",
    input,
    input.queueKnown ? "Waiting to start" : undefined
  )
}

function workingProgress(input: StoryProgressInput): StoryProgress {
  const { queue, story } = input
  const agent = story.agentStatus
  if (agent !== "Paused" && (queue?.step || (queue?.starting && !agent)))
    return away(starting(input, queue.step), input)
  return away(plain(agent === "Paused" ? "paused" : "working", input), input)
}

function starting(
  input: StoryProgressInput,
  step: StoryStartStep | undefined
): StoryProgress {
  const { steps } = placeWords(input.place, input.server)
  const current = step ? stepOrder.indexOf(step) : -1
  const since =
    step && step === input.queue?.step ? input.queue.stepSince : undefined
  return {
    stage: "starting",
    badge: "Starting",
    attention: false,
    busy: true,
    retry: false,
    // An older host says that the story starts, never how far it is.
    text: step ? steps[step].doing : "Starting",
    ...(step
      ? {
          steps: stepOrder.map((id, index) => ({
            id,
            state:
              index < current ? "done" : index === current ? "current" : "next",
            label:
              steps[id][
                index < current ? "done" : index === current ? "doing" : "next"
              ],
          })),
        }
      : {}),
    ...(since === undefined ? {} : { since }),
  }
}

const stepOrder: readonly StoryStartStep[] = ["machine", "workspace", "agent"]

/** A story at work, or to review, on a server that does not answer. */
function away(
  progress: StoryProgress,
  { place, server }: StoryProgressInput
): StoryProgress {
  if (place !== "server" || server?.state === "connected") return progress
  if (server?.state === "connecting") return progress
  if (!server)
    return {
      ...progress,
      attention: true,
      busy: false,
      text: "Its server is not set up on this computer",
    }
  return {
    ...progress,
    attention: true,
    busy: false,
    text:
      progress.stage === "working" || progress.stage === "starting"
        ? `${server.name} is not connected: its agent goes on there`
        : `${server.name} is not connected`,
  }
}

function plain(
  stage: StoryStage,
  { story }: StoryProgressInput,
  text?: string
): StoryProgress {
  const badge = stageBadge(stage, story)
  return {
    stage,
    attention: false,
    // Only these say what Blame does right now.
    busy: stage === "queueing" || stage === "leaving",
    retry: false,
    ...(badge ? { badge } : {}),
    ...(text ? { text } : {}),
  }
}

function stageBadge(
  stage: StoryStage,
  story: StoryProgressInput["story"]
): string | undefined {
  switch (story.status) {
    case "backlog":
      return stage === "queueing" ? "Queued" : "Draft"
    case "ready":
      return "Queued"
    case "in-progress":
      return story.agentStatus ?? undefined
    case "in-review":
      return story.agentStatus ?? "Review"
    case "done":
      return "Merged"
    case "discarded":
      return "Rejected"
  }
}

function moveText(move: Exclude<StoryMove, "queue">) {
  if (move === "backlog") return "Moving back to the backlog"
  return move === "discard" ? "Discarding" : "Deleting"
}

/** Its last start's error, as the queue or the story itself keeps it. */
function startError({ queue, story }: StoryProgressInput) {
  const message =
    queue?.wait?.kind === "error" ? queue.wait.message : story.agentLastError
  if (!message) return undefined
  const detail = readableError(message).replace(/\s*\r?\n\s*/g, " ")
  return detail ? `Couldn't start: ${detail}` : undefined
}

// An error and a sandbox on its way are told as a failure and as a step.
function waits(wait: StoryWaitReason) {
  return wait.kind !== "error" && wait.kind !== "cloud-sandbox"
}

// Who commits is asked of Git in the project, which is there only once it
// was sent: that step comes before this check, the others after theirs.
function pastCheck(
  { kind }: StoryWaitReason,
  queue: StoryQueueEntry | undefined
) {
  return (
    queue?.step === "agent" ||
    (queue?.step === "workspace" && kind !== "git-identity")
  )
}

// Blame itself is at work on what these wait for.
function preparing({ kind }: StoryWaitReason) {
  return kind === "runtime" || kind === "initialization"
}

// Nothing happens until the person acts.
function needsThePerson(wait: StoryWaitReason) {
  switch (wait.kind) {
    case "dependency-dropped":
    case "no-model":
    case "signed-out":
    case "no-project":
    case "needs-runtime":
    case "cloud-without-premium":
    case "host-dependencies":
    case "git-identity":
      return true
    case "epic":
      return wait.hold !== "paused" && wait.hold !== "unknown"
    default:
      return false
  }
}
