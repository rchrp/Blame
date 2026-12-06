import * as React from "react"

import { compactionSettings } from "@/components/model/context-limits"

// The context limit a story's next turns compact at, when the person picked
// one. Unset means smart compaction. Kept per story in local storage.

const storageKey = "blame.story-context-limit.v1"
const listeners = new Set<() => void>()
let limits: Record<string, number> = readLimits()

function readLimits(): Record<string, number> {
  try {
    const value: unknown = JSON.parse(
      globalThis.localStorage?.getItem(storageKey) ?? "{}"
    )
    if (!value || typeof value !== "object" || Array.isArray(value)) return {}
    return Object.fromEntries(
      Object.entries(value).filter(
        (entry): entry is [string, number] =>
          typeof entry[1] === "number" && entry[1] > 0
      )
    )
  } catch {
    return {}
  }
}

/** Every story's cap, for the story service (which starts the stories). */
export function storyContextLimits(): Record<string, number> {
  return limits
}

export function storyContextLimit(storyId: string | undefined) {
  return storyId ? limits[storyId] : undefined
}

export function saveStoryContextLimit(
  storyId: string,
  limit: number | undefined
) {
  const next = { ...limits }
  if (limit) next[storyId] = limit
  else delete next[storyId]
  limits = next
  try {
    globalThis.localStorage?.setItem(storageKey, JSON.stringify(limits))
  } catch {
    // Still used while the app stays open.
  }
  for (const listener of listeners) listener()
}

export function useStoryContextLimit(storyId: string | undefined) {
  const saved = React.useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    () => limits,
    () => limits
  )
  return storyId ? saved[storyId] : undefined
}

// How a conversation's next session compacts: at the limit picked for it,
// else smartly (`compactionSettings`).
export function storyCompactionSettings(
  storyId: string,
  model: Parameters<typeof compactionSettings>[1],
  providers: Parameters<typeof compactionSettings>[2]
) {
  return compactionSettings(storyContextLimit(storyId), model, providers)
}
