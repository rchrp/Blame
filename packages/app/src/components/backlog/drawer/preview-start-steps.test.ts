import assert from "node:assert/strict"
import test from "node:test"

import {
  formatStepDuration,
  nextPreviewStartHistory,
  previewPhaseLabel,
  previewStepDuration,
} from "./preview-start-steps.ts"

test("records each new step of a start attempt once", () => {
  const began = { attempt: 0 }
  let history = nextPreviewStartHistory(
    { steps: [] },
    "a",
    "Installing",
    0,
    began
  )
  history = nextPreviewStartHistory(history, "a", "Installing", 500, began)
  history = nextPreviewStartHistory(
    history,
    "a",
    "Starting the app",
    4000,
    began
  )
  assert.deepEqual(history, {
    attempt: "a",
    steps: [
      { label: "Installing", startedAt: 0 },
      { label: "Starting the app", startedAt: 4000 },
    ],
  })
  const same = nextPreviewStartHistory(history, "a", "Starting the app", 5000)
  assert.equal(same, history)
  assert.equal(previewStepDuration(history.steps, 0, 9000), 4000)
  assert.equal(previewStepDuration(history.steps, 1, 9000), 5000)
})

test("a new start attempt starts a new list", () => {
  const first = nextPreviewStartHistory({ steps: [] }, "a", "Installing", 0)
  assert.deepEqual(
    nextPreviewStartHistory(first, "b", "Installing", 9000, { attempt: 8500 }),
    {
      attempt: "b",
      steps: [{ label: "Installing", startedAt: 8500 }],
    }
  )
})

test("a step under way when the drawer opens has no made-up duration", () => {
  const opened = nextPreviewStartHistory(
    { steps: [] },
    "a",
    "Starting the app",
    60_000,
    { attempt: 1_000 }
  )
  assert.deepEqual(opened.steps, [{ label: "Starting the app" }])
  assert.equal(previewStepDuration(opened.steps, 0, 61_000), undefined)
  const next = nextPreviewStartHistory(opened, "a", "Opening the page", 65_000)
  assert.equal(previewStepDuration(next.steps, 0, 66_000), undefined)
  assert.equal(previewStepDuration(next.steps, 1, 66_000), 1_000)
  // A managed session says when its phase began, whenever it is opened.
  const managed = nextPreviewStartHistory(
    { steps: [] },
    "start",
    "Preparing its containers",
    60_000,
    { step: 48_000 }
  )
  assert.equal(previewStepDuration(managed.steps, 0, 60_000), 12_000)
})

test("each phase of a start is named, whatever runs it", () => {
  const phases = [
    "provisioning",
    "resuming",
    "synchronizing",
    "preparing",
    "starting",
    "loading",
  ] as const
  for (const managed of [true, false]) {
    const labels = phases.map((phase) => previewPhaseLabel(phase, managed))
    assert.equal(new Set(labels).size, phases.length)
    assert.equal(previewPhaseLabel(undefined, managed), "Getting ready")
  }
  assert.equal(previewPhaseLabel("resuming", true), "Waking the sandbox")
})

test("formats step durations for people", () => {
  assert.equal(formatStepDuration(4200), "4s")
  assert.equal(formatStepDuration(72_000), "1 min 12s")
  assert.equal(formatStepDuration(120_000), "2 min")
})
