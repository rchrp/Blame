import type { PreviewSessionView } from "@blame/preview-runtime"

import type { ProjectRunnerPendingOperation } from "@/components/backlog/board/project-runner-types"
import {
  nextSandboxClock,
  type SandboxClock,
} from "../lifecycle/sandbox-clock.ts"

type SessionListener = (session: PreviewSessionView | undefined) => void
type PendingOperationListener = (
  operation: ProjectRunnerPendingOperation | undefined
) => void

const sessions = new Map<string, PreviewSessionView>()
const listeners = new Map<string, Set<SessionListener>>()
const pendingOperations = new Map<string, ProjectRunnerPendingOperation>()
const pendingOperationListeners = new Map<
  string,
  Set<PendingOperationListener>
>()
const controlOperations = new Map<string, Promise<void>>()
// How long each session's sandbox has run: kept when its drawer closes.
const clocks = new Map<string, SandboxClock>()
const clockListeners = new Set<() => void>()

export type CloudPreviewControlLease =
  | { acquired: false; completed: Promise<void> }
  | { acquired: true; completed: Promise<void>; release: () => void }

export function beginCloudPreviewControl(
  userStoryId: string
): CloudPreviewControlLease {
  const active = controlOperations.get(userStoryId)
  if (active) return { acquired: false, completed: active }
  let settle!: () => void
  const completed = new Promise<void>((resolve) => {
    settle = resolve
  })
  let released = false
  const release = () => {
    if (released) return
    released = true
    settle()
    if (controlOperations.get(userStoryId) === completed) {
      controlOperations.delete(userStoryId)
    }
  }
  controlOperations.set(userStoryId, completed)
  return { acquired: true, completed, release }
}

export function activeCloudPreviewControl(userStoryId: string) {
  return controlOperations.get(userStoryId)
}

export async function acquireCloudPreviewControl(userStoryId: string) {
  while (true) {
    const lease = beginCloudPreviewControl(userStoryId)
    if (lease.acquired) return lease
    await lease.completed
  }
}

export function cloudPreviewSessionStorageId(
  userStoryId: string,
  profile: string
) {
  return `blame.preview-session.${profile}.${userStoryId}`
}

export function cachedCloudPreviewSession(storageId: string | undefined) {
  return storageId ? sessions.get(storageId) : undefined
}

export function publishCloudPreviewSession(
  storage: Pick<Storage, "setItem">,
  storageId: string,
  session: PreviewSessionView
) {
  const previous = sessions.get(storageId)
  publishSandboxClock(session)
  // A poll that brings nothing new, but for the time its sandbox has run,
  // keeps the session its listeners have.
  if (previous && sameSession(previous, session)) return previous
  sessions.set(storageId, session)
  if (previous?.id !== session.id) storage.setItem(storageId, session.id)
  listeners.get(storageId)?.forEach((listener) => listener(session))
  return session
}

export function sandboxClock(sessionId: string | undefined) {
  return sessionId ? clocks.get(sessionId) : undefined
}

export function subscribeSandboxClocks(listener: () => void) {
  clockListeners.add(listener)
  return () => {
    clockListeners.delete(listener)
  }
}

/** What is on screen: the time shown never goes back from it. */
export function noteSandboxClockShown(sessionId: string, seconds: number) {
  const clock = clocks.get(sessionId)
  // Not told: what shows it is what says it.
  if (clock && seconds > clock.shown) clock.shown = seconds
}

function publishSandboxClock(session: PreviewSessionView) {
  if (!session.usage) return
  const previous = clocks.get(session.id)
  const next = nextSandboxClock(
    previous,
    session.usage,
    session.state.host === "running",
    Date.now()
  )
  if (!next || next === previous) return
  clocks.set(session.id, next)
  clockListeners.forEach((listener) => listener())
}

function sameSession(left: PreviewSessionView, right: PreviewSessionView) {
  return (
    JSON.stringify({ ...left, usage: undefined }) ===
    JSON.stringify({ ...right, usage: undefined })
  )
}

export function clearCloudPreviewSession(
  storage: Pick<Storage, "removeItem">,
  storageId: string
) {
  sessions.delete(storageId)
  pendingOperations.delete(storageId)
  storage.removeItem(storageId)
  listeners.get(storageId)?.forEach((listener) => listener(undefined))
  pendingOperationListeners
    .get(storageId)
    ?.forEach((listener) => listener(undefined))
}

export function subscribeCloudPreviewSession(
  storageId: string,
  listener: SessionListener
) {
  const current = listeners.get(storageId) ?? new Set<SessionListener>()
  current.add(listener)
  listeners.set(storageId, current)
  return () => {
    current.delete(listener)
    // The session itself stays: opened again, its preview shows as it was.
    if (!current.size) listeners.delete(storageId)
  }
}

export function cachedCloudPreviewPendingOperation(
  storageId: string | undefined
) {
  return storageId ? pendingOperations.get(storageId) : undefined
}

export function publishCloudPreviewPendingOperation(
  storageId: string,
  operation: ProjectRunnerPendingOperation | undefined
) {
  if (operation) pendingOperations.set(storageId, operation)
  else pendingOperations.delete(storageId)
  pendingOperationListeners
    .get(storageId)
    ?.forEach((listener) => listener(operation))
}

export function subscribeCloudPreviewPendingOperation(
  storageId: string,
  listener: PendingOperationListener
) {
  const current =
    pendingOperationListeners.get(storageId) ??
    new Set<PendingOperationListener>()
  current.add(listener)
  pendingOperationListeners.set(storageId, current)
  return () => {
    current.delete(listener)
    if (!current.size) pendingOperationListeners.delete(storageId)
  }
}
