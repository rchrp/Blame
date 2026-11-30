import assert from "node:assert/strict"
import test from "node:test"
import type { PreviewSessionView } from "@blame/preview-runtime"

import type { ProjectRunnerPendingOperation } from "../board/project-runner-types.ts"

import {
  acquireCloudPreviewControl,
  activeCloudPreviewControl,
  beginCloudPreviewControl,
  cachedCloudPreviewPendingOperation,
  cachedCloudPreviewSession,
  clearCloudPreviewSession,
  cloudPreviewSessionStorageId,
  publishCloudPreviewPendingOperation,
  noteSandboxClockShown,
  publishCloudPreviewSession,
  sandboxClock,
  subscribeCloudPreviewPendingOperation,
  subscribeCloudPreviewSession,
  subscribeSandboxClocks,
} from "./cloud-preview-session-store.ts"

test("serializes cloud controls across concurrently mounted runners", async () => {
  const first = beginCloudPreviewControl("story-control")
  const duplicate = beginCloudPreviewControl("story-control")

  assert.equal(first.acquired, true)
  assert.equal(duplicate.acquired, false)
  assert.equal(activeCloudPreviewControl("story-control"), first.completed)

  if (!first.acquired) throw new Error("Expected the first control lease")
  first.release()
  await duplicate.completed

  assert.equal(activeCloudPreviewControl("story-control"), undefined)
  const next = beginCloudPreviewControl("story-control")
  assert.equal(next.acquired, true)
  if (next.acquired) next.release()
})

test("waits for the active cloud control before acquiring the next lease", async () => {
  const first = beginCloudPreviewControl("story-queued-control")
  if (!first.acquired) throw new Error("Expected the first control lease")

  let acquired = false
  const queued = acquireCloudPreviewControl("story-queued-control").then(
    (lease) => {
      acquired = true
      return lease
    }
  )
  await Promise.resolve()
  assert.equal(acquired, false)

  first.release()
  const next = await queued
  assert.equal(acquired, true)
  assert.equal(
    activeCloudPreviewControl("story-queued-control"),
    next.completed
  )
  next.release()
})

test("notifies an already-mounted preview when auto-start creates its session", () => {
  const storage = new Map<string, string>()
  const storageId = cloudPreviewSessionStorageId("story", "vercel-compose")
  const received: PreviewSessionView[] = []
  const unsubscribe = subscribeCloudPreviewSession(storageId, (session) => {
    received.push(session)
  })
  const value = {
    id: "preview_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  } as PreviewSessionView

  publishCloudPreviewSession(
    { setItem: (key, item) => storage.set(key, item) },
    storageId,
    value
  )

  assert.equal(storage.get(storageId), value.id)
  assert.equal(cachedCloudPreviewSession(storageId), value)
  assert.deepEqual(received, [value])
  unsubscribe()
})

test("shares an auto-start pending operation with the mounted preview", () => {
  const storageId = cloudPreviewSessionStorageId("pending", "vercel-compose")
  const received: Array<ProjectRunnerPendingOperation | undefined> = []
  const unsubscribe = subscribeCloudPreviewPendingOperation(
    storageId,
    (operation) => received.push(operation)
  )
  const operation = { action: "start", configurationId: "web" } as const

  publishCloudPreviewPendingOperation(storageId, operation)
  assert.equal(cachedCloudPreviewPendingOperation(storageId), operation)
  publishCloudPreviewPendingOperation(storageId, undefined)

  assert.deepEqual(received, [operation, undefined])
  assert.equal(cachedCloudPreviewPendingOperation(storageId), undefined)
  unsubscribe()
})

test("clears stale persisted and in-memory session state", () => {
  const storage = new Map<string, string>()
  const storageId = cloudPreviewSessionStorageId("deleted", "vercel-compose")
  const received: Array<PreviewSessionView | undefined> = []
  const unsubscribe = subscribeCloudPreviewSession(storageId, (session) =>
    received.push(session)
  )
  const value = {
    id: "preview_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  } as PreviewSessionView
  publishCloudPreviewSession(
    { setItem: (key, item) => storage.set(key, item) },
    storageId,
    value
  )

  clearCloudPreviewSession(
    { removeItem: (key) => storage.delete(key) },
    storageId
  )

  assert.equal(cachedCloudPreviewSession(storageId), undefined)
  assert.equal(storage.has(storageId), false)
  assert.deepEqual(received, [value, undefined])
  unsubscribe()
})

test("keeps the sandbox's time when its drawer closes and opens again", () => {
  const storage = new Map<string, string>()
  const storageId = cloudPreviewSessionStorageId("usage", "vercel-compose")
  const writer = {
    setItem: (key: string, item: string) => storage.set(key, item),
  }
  let told = 0
  const stopClock = subscribeSandboxClocks(() => {
    told += 1
  })
  const first = usageSession("2026-08-10T10:00:00.000Z", 40)
  const close = subscribeCloudPreviewSession(storageId, () => undefined)
  publishCloudPreviewSession(writer, storageId, first)
  noteSandboxClockShown(first.id, 43)
  close()

  assert.equal(
    cachedCloudPreviewSession(storageId),
    first,
    "opened again, its preview shows as it was"
  )
  publishCloudPreviewSession(
    writer,
    storageId,
    usageSession("2026-08-10T10:00:02.000Z", 42)
  )
  const clock = sandboxClock(first.id)!
  assert.equal(clock.seconds, 42, "the API's total, with nothing added")
  assert.equal(clock.shown, 43, "what was shown does not go back")
  assert.equal(told, 2)
  // One that comes late changes nothing of it.
  publishCloudPreviewSession(
    writer,
    storageId,
    usageSession("2026-08-10T10:00:01.000Z", 41)
  )
  assert.equal(sandboxClock(first.id)?.seconds, 42)
  assert.equal(sandboxClock("another"), undefined)
  stopClock()
})

test("a poll that only brings time renders no preview again", () => {
  const storage = new Map<string, string>()
  const storageId = cloudPreviewSessionStorageId("time", "vercel-compose")
  const received: Array<PreviewSessionView | undefined> = []
  const unsubscribe = subscribeCloudPreviewSession(storageId, (session) =>
    received.push(session)
  )
  const writer = {
    setItem: (key: string, item: string) => storage.set(key, item),
  }
  for (const second of [0, 2, 4])
    publishCloudPreviewSession(
      writer,
      storageId,
      usageSession(`2026-08-10T11:00:0${second}.000Z`, 100 + second)
    )
  assert.equal(received.length, 1)
  publishCloudPreviewSession(writer, storageId, {
    ...usageSession("2026-08-10T11:00:06.000Z", 106),
    state: { host: "suspended" },
  } as PreviewSessionView)
  assert.equal(received.length, 2)
  unsubscribe()
})

test("keeps the published session when a poll brings nothing new", () => {
  const storage = new Map<string, string>()
  const storageId = cloudPreviewSessionStorageId("same", "vercel-compose")
  const received: Array<PreviewSessionView | undefined> = []
  const unsubscribe = subscribeCloudPreviewSession(storageId, (session) =>
    received.push(session)
  )
  const writer = {
    setItem: (key: string, item: string) => storage.set(key, item),
  }
  const first = publishCloudPreviewSession(
    writer,
    storageId,
    usageSession("2026-08-10T10:00:00.000Z", 5)
  )
  const again = publishCloudPreviewSession(
    writer,
    storageId,
    usageSession("2026-08-10T10:00:00.000Z", 5)
  )

  assert.equal(again, first)
  assert.deepEqual(received, [first])
  unsubscribe()
})

function usageSession(observedAt: string, activeSeconds: number) {
  return {
    id: "preview_usageusageusageusageusageusage",
    state: { host: "running" },
    usage: { activeSeconds, estimatedCostUsd: 0, observedAt },
  } as PreviewSessionView
}
