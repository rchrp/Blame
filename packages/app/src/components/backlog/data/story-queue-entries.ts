import type {
  StoryQueueState,
  StoryStartStep,
  StoryWaitReason,
} from "@blame/agent-runtime/engine-protocol"

/** What the queue says of one story. */
export type StoryQueueEntry = {
  wait?: StoryWaitReason
  starting: boolean
  /** What its start does now; an older host does not say. */
  step?: StoryStartStep
  /** When the step began, if it did while this was followed. */
  stepSince?: number
}

export type StoryQueueEntries = ReadonlyMap<string, StoryQueueEntry>

/**
 * The queue's next state, story by story. A story of which nothing changed
 * keeps its entry, and the whole map is kept when no story changed: only
 * what shows a story that moved is rendered again. A step under way when
 * the queue was first read has no beginning: it is not known.
 */
export function nextStoryQueueEntries(
  previous: StoryQueueEntries | undefined,
  queue: StoryQueueState,
  now: number
): StoryQueueEntries {
  const next = new Map<string, StoryQueueEntry>()
  const waits = new Map(queue.waiting.map((wait) => [wait.storyId, wait]))
  const starting = new Set(queue.starting)
  const steps = new Map(Object.entries(queue.steps ?? {}))
  for (const id of new Set([...waits.keys(), ...starting, ...steps.keys()])) {
    const before = previous?.get(id)
    const step = steps.get(id)
    const stepSince =
      step === undefined || !previous
        ? undefined
        : before?.step === step
          ? before.stepSince
          : now
    const wait = waits.get(id)?.reason
    const entry: StoryQueueEntry = {
      starting: starting.has(id),
      ...(wait ? { wait } : {}),
      ...(step ? { step } : {}),
      ...(stepSince === undefined ? {} : { stepSince }),
    }
    next.set(id, before && sameEntry(before, entry) ? before : entry)
  }
  const same =
    previous?.size === next.size &&
    [...next].every(([id, entry]) => previous.get(id) === entry)
  return same && previous ? previous : next
}

function sameEntry(left: StoryQueueEntry, right: StoryQueueEntry) {
  return (
    left.starting === right.starting &&
    left.step === right.step &&
    left.stepSince === right.stepSince &&
    JSON.stringify(left.wait) === JSON.stringify(right.wait)
  )
}
