import * as React from "react"

import type { StoryMove } from "@/components/backlog/lifecycle/story-progress"

// Stories being paused, resumed, sent a comment, started or merged right now.
// A second action on the same story waits for the first to finish (no double
// resume or merge), and automatic recovery leaves these stories alone. The
// store lives outside the backlog page, so the card and the drawer show the
// same state and an action keeps running wherever the person navigates.
export type StoryTransitionKind = "merge" | "pull-request" | "other"

const busy = new Set<string>()
const kinds = new Map<string, StoryTransitionKind>()
const listeners = new Set<() => void>()

function emit() {
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function storiesInTransition(): ReadonlySet<string> {
  return busy
}

// Runs the action unless the story is already in a transition; returns
// undefined when it was skipped.
export async function withStoryTransition<T>(
  storyId: string,
  action: () => Promise<T>,
  kind: StoryTransitionKind = "other"
): Promise<T | undefined> {
  if (busy.has(storyId)) return undefined
  busy.add(storyId)
  kinds.set(storyId, kind)
  emit()
  try {
    return await action()
  } finally {
    busy.delete(storyId)
    kinds.delete(storyId)
    emit()
  }
}

export function useStoryInTransition(storyId: string | undefined) {
  return React.useSyncExternalStore(
    subscribe,
    () => Boolean(storyId && busy.has(storyId)),
    () => false
  )
}

export function useStoryTransitionKind(storyId: string | undefined) {
  return React.useSyncExternalStore(
    subscribe,
    () => (storyId ? kinds.get(storyId) : undefined),
    () => undefined
  )
}

export function storyTransitionKind(storyId: string) {
  return kinds.get(storyId)
}

// What the person just asked for a story (queued, taken back, discarded,
// deleted), until it is done. Unlike a transition, it holds no other action
// back: its card and its drawer say at once that it was heard.
const moves = new Map<string, { move: StoryMove; done: Promise<unknown> }>()

/**
 * Shows the move until it is done. Asked again meanwhile, it is the same one.
 * One that brings something of its own says with `joined` what it makes of
 * what the first one did, and is tried itself if that one failed.
 */
export function withStoryMove<T>(
  storyId: string,
  move: StoryMove,
  action: () => Promise<T>,
  joined?: (done: T) => T
): Promise<T> {
  const current = moves.get(storyId)
  if (current?.move === move) {
    const done = current.done as Promise<T>
    return joined
      ? done.then(joined, () => withStoryMove(storyId, move, action, joined))
      : done
  }
  const done = action().finally(() => {
    if (moves.get(storyId)?.done !== done) return
    moves.delete(storyId)
    emit()
  })
  moves.set(storyId, { move, done })
  emit()
  return done
}

export function storyMove(storyId: string) {
  return moves.get(storyId)?.move
}

export function useStoryMove(storyId: string | undefined) {
  return React.useSyncExternalStore(
    subscribe,
    () => (storyId ? storyMove(storyId) : undefined),
    () => undefined
  )
}
