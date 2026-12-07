import assert from "node:assert/strict"
import test from "node:test"

import {
  runtimeBlocksNewRuns,
  runtimePhaseFromReport,
  runtimeProgressText,
  runtimeBusy,
  runtimeOperationTitle,
} from "./blame-runtime-state.ts"

const report = (
  status: "ready" | "missing" | "repairable" | "unsupported" | "broken",
  updateRequired = false
) => ({ issues: [], platform: "darwin", runtime: "BlameRuntime", status, updateRequired })

test("reads the runtime report as one phase", () => {
  assert.equal(runtimePhaseFromReport(report("ready")), "ready")
  assert.equal(runtimePhaseFromReport(report("missing")), "missing")
  assert.equal(runtimePhaseFromReport(report("repairable", true)), "update-pending")
  assert.equal(runtimePhaseFromReport(report("repairable")), "needs-repair")
  assert.equal(runtimePhaseFromReport(report("broken")), "needs-repair")
  assert.equal(runtimePhaseFromReport(report("unsupported")), "unsupported")
  assert.equal(runtimePhaseFromReport({ ...report("repairable"), startRequired: true }), "stopped")
})

test("leaves a stopped VM stopped until a story needs it", () => {
  assert.equal(runtimeOperationTitle("start"), "Starting Blame Runtime")
  assert.equal(runtimeBlocksNewRuns("stopped"), true)
  assert.equal(runtimeBlocksNewRuns("starting"), true)
  assert.equal(runtimeBusy("starting"), true)
})

test("holds new local stories while the runtime is busy", () => {
  assert.equal(runtimeBlocksNewRuns("updating"), true)
  assert.equal(runtimeBlocksNewRuns("update-pending"), true)
  assert.equal(runtimeBlocksNewRuns("ready"), false)
  assert.equal(runtimeBlocksNewRuns("missing"), false)
})

test("describes progress in plain words", () => {
  assert.equal(runtimeProgressText({ phase: "downloading", percent: 41.6 }), "Downloading 42%")
  assert.equal(runtimeProgressText({ phase: "starting" }), "Starting…")
  assert.equal(runtimeProgressText(undefined), "Getting ready…")
})
