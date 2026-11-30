import assert from "node:assert/strict"
import test from "node:test"
import type { PreviewSessionView } from "@blame/preview-runtime"

import {
  CloudPreviewUnavailable,
  errorAfterLookup,
  nextReach,
  sessionToControl,
  unknownReach,
  type CloudPreviewLookup,
} from "./cloud-preview-lookup.ts"

const session = { id: "session" } as PreviewSessionView
const failed: CloudPreviewLookup = {
  status: "failed",
  cause: new Error("Cloud preview request failed (503): restarting"),
}

test("a sandbox is gone only when the API says that there is none", () => {
  assert.equal(sessionToControl({ status: "found", session }, true), session)
  // Not in its own sandbox, its preview can be made from its files here.
  assert.equal(sessionToControl({ status: "none" }, false), undefined)
  assert.throws(
    () => sessionToControl({ status: "none" }, true),
    (error) =>
      error instanceof CloudPreviewUnavailable &&
      /sandbox is gone/.test(error.message) &&
      error.until === "found"
  )
  // It could not say: nothing is made in its place, and nothing is gone.
  for (const sandboxed of [false, true])
    assert.throws(
      () => sessionToControl(failed, sandboxed),
      (error) =>
        error instanceof CloudPreviewUnavailable &&
        error.message === "Cloud preview request failed (503): restarting" &&
        error.until === "answered"
    )
})

test("an API that restarts changes nothing shown, until it fails again", () => {
  const known = nextReach(unknownReach, "found")
  assert.deepEqual(known, { state: "known", failures: 0 })
  assert.equal(nextReach(known, "found"), known)
  assert.equal(nextReach(known, "none"), known)
  // Neither said nor unsaid by one failure, before its first answer or after.
  assert.equal(nextReach(unknownReach, "failed").state, "unknown")
  const once = nextReach(known, "failed")
  assert.equal(once.state, "known")
  assert.equal(once.failures, 1)
  assert.deepEqual(nextReach(once, "none"), known)
  const lost = nextReach(once, "failed")
  assert.equal(lost.state, "lost")
  assert.equal(nextReach(lost, "failed").state, "lost")
  assert.deepEqual(nextReach(lost, "found"), known)
  // One that says nothing for long is out of reach at once.
  assert.equal(nextReach(known, "silent").state, "lost")
})

test("an error goes with what caused it", () => {
  const gone = { message: "gone", until: "found" } as const
  const refused = { message: "503", until: "answered" } as const
  const app = { message: "The app stopped." }
  for (const error of [gone, refused, app])
    assert.equal(errorAfterLookup(error, "failed"), error)
  assert.equal(errorAfterLookup(gone, "none"), gone)
  assert.equal(errorAfterLookup(gone, "found"), undefined)
  for (const answer of ["none", "found"] as const) {
    assert.equal(errorAfterLookup(refused, answer), undefined)
    assert.equal(errorAfterLookup(app, answer), app)
    assert.equal(errorAfterLookup(undefined, answer), undefined)
  }
})
