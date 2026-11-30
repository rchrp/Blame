import * as React from "react"
import type {
  StoryQueueState,
  StoryWaitReason,
} from "@blame/agent-runtime/engine-protocol"

import {
  nextStoryQueueEntries,
  type StoryQueueEntries,
} from "@/components/backlog/data/story-queue-entries"

// What the queue says of each story, as the story service in the engine
// host tells it: why it waits, or what its start does now.

let entries: StoryQueueEntries | undefined
let waits: ReadonlyMap<string, StoryWaitReason> = new Map()
const listeners = new Set<() => void>()

export function publishStoryQueue(queue: StoryQueueState) {
  const next = nextStoryQueueEntries(entries, queue, Date.now())
  if (next === entries) return
  entries = next
  const nextWaits = new Map(
    [...next].flatMap(([id, { wait }]) => (wait ? [[id, wait] as const] : []))
  )
  if (JSON.stringify([...waits]) !== JSON.stringify([...nextWaits]))
    waits = nextWaits
  for (const listener of listeners) listener()
}

/** What the queue says of a story now. */
export function storyQueueEntry(storyId: string) {
  return entries?.get(storyId)
}

export function subscribeStoryQueue(listener: () => void) {
  return subscribe(listener)
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useStoryQueueEntry(storyId: string | undefined) {
  return React.useSyncExternalStore(
    subscribe,
    () => (storyId ? entries?.get(storyId) : undefined),
    () => undefined
  )
}

/** Whether this window was told the queue: the small status one is not. */
export function useStoryQueueKnown() {
  return React.useSyncExternalStore(
    subscribe,
    () => entries !== undefined,
    () => false
  )
}

/** Every queued story's wait: a new map each time one changes. */
export function useStoryWaits(): ReadonlyMap<string, StoryWaitReason> {
  return React.useSyncExternalStore(
    subscribe,
    () => waits,
    () => waits
  )
}
