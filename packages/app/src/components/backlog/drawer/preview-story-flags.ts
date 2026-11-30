import * as React from "react"

// What this window remembers of a story's preview between its drawer's
// openings: the person stopped it, the story is being deleted, the creation
// of its managed session to ask for again.

const deletedStories = new Set<string>()
const stoppedListeners = new Set<() => void>()

/** A preview the person stopped stays stopped until they start it again. */
export function markPreviewStopped(storyId: string) {
  localStorage.setItem(stoppedKey(storyId), "1")
  stoppedListeners.forEach((listener) => listener())
}

export function clearPreviewStopped(storyId: string) {
  localStorage.removeItem(stoppedKey(storyId))
  stoppedListeners.forEach((listener) => listener())
}

export function usePreviewStopped(storyId: string | undefined) {
  return React.useSyncExternalStore(
    (listener) => {
      stoppedListeners.add(listener)
      return () => {
        stoppedListeners.delete(listener)
      }
    },
    () => Boolean(storyId && previewStopped(storyId))
  )
}

/** Whether nothing may start this story's preview by itself. */
export function isPreviewAutoStartDisabled(storyId: string) {
  return previewBeingDeleted(storyId) || previewStopped(storyId)
}

export function previewStopped(storyId: string) {
  return localStorage.getItem(stoppedKey(storyId)) === "1"
}

export function previewBeingDeleted(storyId: string) {
  return deletedStories.has(storyId)
}

export function markPreviewBeingDeleted(storyId: string, deleted: boolean) {
  if (deleted) deletedStories.add(storyId)
  else deletedStories.delete(storyId)
}

export function forgetPendingCreation(storyId: string) {
  localStorage.removeItem(creationKey(storyId))
}

/** The id of the session's creation: the same one until it is created. */
export async function pendingCreationOperation(
  storyId: string,
  profile: string,
  manifestText: string
) {
  const fingerprint = await crypto.subtle
    .digest("SHA-256", new TextEncoder().encode(`${profile}\0${manifestText}`))
    .then((value) =>
      Array.from(new Uint8Array(value), (byte) =>
        byte.toString(16).padStart(2, "0")
      ).join("")
    )
  try {
    const pending = JSON.parse(
      localStorage.getItem(creationKey(storyId)) ?? "null"
    ) as { fingerprint?: unknown; operationId?: unknown } | null
    if (
      pending?.fingerprint === fingerprint &&
      typeof pending.operationId === "string"
    )
      return pending.operationId
  } catch {
    forgetPendingCreation(storyId)
  }
  const operationId = crypto.randomUUID()
  localStorage.setItem(
    creationKey(storyId),
    JSON.stringify({ fingerprint, operationId })
  )
  return operationId
}

function stoppedKey(storyId: string) {
  return `blame.preview-auto-start-disabled.${storyId}`
}

function creationKey(storyId: string) {
  return `blame.preview-create-operation.${storyId}`
}
