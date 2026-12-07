import assert from "node:assert/strict"
import test from "node:test"

import type { RuntimeStatusReport } from "@/context/platform"
import {
  automaticRuntimeOperation,
  initialRuntimeLifecycle,
  reduceRuntimeLifecycle,
  runtimeDownloadSize,
  runtimeNeedsWsl,
  type RuntimeLifecycle,
  type RuntimeLifecycleEvent,
} from "./runtime-lifecycle.ts"

const report = (
  status: RuntimeStatusReport["status"],
  extra: Partial<RuntimeStatusReport> = {}
): RuntimeStatusReport => ({
  issues: [],
  platform: "darwin",
  runtime: "BlameRuntime",
  status,
  updateRequired: false,
  ...extra,
})

function run(...events: RuntimeLifecycleEvent[]) {
  return events.reduce(reduceRuntimeLifecycle, initialRuntimeLifecycle(true))
}

const checked = (
  status: RuntimeStatusReport["status"],
  extra: Partial<Extract<RuntimeLifecycleEvent, { type: "checked" }>> = {},
  reportExtra: Partial<RuntimeStatusReport> = {}
): RuntimeLifecycleEvent => ({ type: "checked", report: report(status, reportExtra), ...extra })

function auto(
  state: RuntimeLifecycle,
  input: Partial<Parameters<typeof automaticRuntimeOperation>[0]> = {}
) {
  return automaticRuntimeOperation({
    attempted: new Set(),
    canInstall: true,
    choice: undefined,
    localRunsActive: 0,
    state,
    ...input,
  })
}

test("starts checking, and does nothing on its own before the one check answers", () => {
  const state = initialRuntimeLifecycle(true)
  assert.equal(state.phase, "checking")
  assert.equal(auto(state, { choice: "auto" }), undefined)
  assert.deepEqual(initialRuntimeLifecycle(false), { checked: true, phase: "unavailable" })
})

test("first run: a missing runtime installs on its own once the person is on the default", () => {
  const state = run(checked("missing"))
  assert.equal(state.phase, "missing")
  assert.equal(auto(state, { choice: undefined }), undefined)
  assert.equal(auto(state, { choice: "auto" }), "install")
  assert.equal(auto(state, { choice: "declined" }), undefined)
  // Installed once, uninstalled later: not reinstalled behind their back.
  assert.equal(auto(state, { choice: "done" }), undefined)
  // Never twice from one window.
  assert.equal(auto(state, { attempted: new Set(["install"]), choice: "auto" }), undefined)
  // Linux has no managed runtime to install.
  assert.equal(auto(state, { canInstall: false, choice: "auto" }), undefined)
})

test("an install runs to ready; checks read half way through never change its phase", () => {
  let state = run(
    checked("missing"),
    { type: "operation", event: { operation: "install", state: "running" } },
    {
      type: "operation",
      event: { operation: "install", progress: { phase: "downloading", percent: 40 }, state: "running" },
    },
    checked("repairable")
  )
  assert.equal(state.phase, "installing")
  assert.deepEqual(state.progress, { phase: "downloading", percent: 40 })
  assert.equal(auto(state, { choice: "auto" }), undefined)
  state = reduceRuntimeLifecycle(state, {
    type: "operation",
    event: { operation: "install", state: "succeeded" },
  })
  assert.equal(state.phase, "ready")
  assert.equal(state.operation, undefined)
  assert.equal(state.progress, undefined)
})

test("a failed install says what failed, stays failed after its check, and is never retried alone", () => {
  let state = run(
    checked("missing"),
    { type: "operation", event: { operation: "install", state: "running" } },
    { type: "operation", event: { error: "Could not download the image.", operation: "install", state: "failed" } }
  )
  assert.equal(state.phase, "checking")
  state = reduceRuntimeLifecycle(state, checked("missing"))
  assert.equal(state.phase, "missing")
  assert.deepEqual(state.failure, { detail: "Could not download the image.", operation: "install" })
  assert.equal(auto(state, { choice: "auto" }), undefined)
  // The person retries: the failure clears as the operation starts.
  state = reduceRuntimeLifecycle(state, {
    type: "operation",
    event: { operation: "install", state: "running" },
  })
  assert.equal(state.failure, undefined)
  assert.equal(state.phase, "installing")
})

test("a failure another window or the last launch had is heard, so this window does not retry it", () => {
  const state = run(
    checked("missing", {
      operations: { last: { error: "offline", operation: "install", outcome: "failed" } },
    })
  )
  assert.deepEqual(state.failure, { detail: "offline", operation: "install" })
  assert.equal(auto(state, { choice: "auto" }), undefined)
})

test("an install the app quit under resumes once on the next launch", () => {
  const state = run(
    checked("missing", { operations: { last: { operation: "install", outcome: "interrupted" } } })
  )
  assert.equal(state.interrupted, "install")
  assert.equal(auto(state), "install")
  assert.equal(auto(state, { attempted: new Set(["install"]) }), undefined)
  // Unless the person had said no to it.
  assert.equal(auto(state, { choice: "declined" }), undefined)
})

test("a provisioning the app quit under resumes as what it was, even on a stopped VM", () => {
  const repair = run(
    checked("repairable", { operations: { last: { operation: "repair", outcome: "interrupted" } } })
  )
  assert.equal(auto(repair), "repair")
  const install = run(
    checked(
      "repairable",
      { operations: { last: { operation: "install", outcome: "interrupted" } } },
      { startRequired: true }
    )
  )
  assert.equal(install.phase, "stopped")
  assert.equal(auto(install), "install")
  const reset = run(
    checked("missing", { operations: { last: { operation: "reset", outcome: "interrupted" } } })
  )
  assert.equal(auto(reset), "install")
})

test("an interruption found ready after all is forgotten", () => {
  const state = run(
    checked("ready", { operations: { last: { operation: "install", outcome: "interrupted" } } })
  )
  assert.deepEqual(state, { checked: true, phase: "ready", report: report("ready") })
  assert.equal(auto(state), undefined)
})

test("a window opened during an install follows it instead of starting another", () => {
  const state = run(
    checked("missing", {
      operations: { running: { operation: "install", progress: { phase: "downloading" } } },
    })
  )
  assert.equal(state.phase, "installing")
  assert.equal(state.operation, "install")
  assert.equal(auto(state, { choice: "auto" }), undefined)
})

test("a runtime that needs a repair is never repaired on its own", () => {
  const state = run(checked("broken"))
  assert.equal(state.phase, "needs-repair")
  assert.equal(auto(state, { choice: "auto" }), undefined)
  assert.equal(auto(state, { choice: "done" }), undefined)
})

test("a failed check is said, not repaired", () => {
  const state = run({ type: "check-failed", detail: "timed out" })
  assert.equal(state.phase, "needs-repair")
  assert.deepEqual(state.failure, { detail: "timed out", operation: "check" })
  assert.equal(auto(state, { choice: "auto" }), undefined)
})

test("a working runtime is never reinstalled; an update waits for local stories", () => {
  const ready = run(checked("ready"))
  assert.equal(auto(ready, { choice: "auto" }), undefined)
  const outdated = run(checked("repairable", {}, { updateRequired: true }))
  assert.equal(outdated.phase, "update-pending")
  assert.equal(auto(outdated, { localRunsActive: 2 }), undefined)
  assert.equal(auto(outdated), "update")
  // A failed update is not retried in a loop.
  const failed = reduceRuntimeLifecycle(
    reduceRuntimeLifecycle(outdated, {
      type: "operation",
      event: { error: "apt failed", operation: "update", state: "failed" },
    }),
    checked("repairable", {}, { updateRequired: true })
  )
  assert.equal(auto(failed), undefined)
  assert.equal(auto(outdated, { attempted: new Set(["update"]) }), undefined)
})

test("a cancelled install is checked again and not restarted once declined", () => {
  let state = run(
    checked("missing"),
    { type: "operation", event: { operation: "install", state: "running" } },
    { type: "operation", event: { operation: "install", state: "cancelled" } }
  )
  assert.equal(state.phase, "checking")
  state = reduceRuntimeLifecycle(state, checked("missing"))
  assert.equal(state.failure, undefined)
  assert.equal(auto(state, { choice: "declined" }), undefined)
})

test("follows the desktop's own starts and stops, and a failed start waits for the person", () => {
  let state = run(checked("repairable", {}, { startRequired: true }))
  assert.equal(state.phase, "stopped")
  assert.equal(auto(state), undefined)
  state = reduceRuntimeLifecycle(state, { type: "power", event: { state: "starting" } })
  assert.equal(state.phase, "starting")
  state = reduceRuntimeLifecycle(state, {
    type: "power",
    event: { error: "vz: out of memory", state: "stopped" },
  })
  assert.deepEqual(state.failure, { detail: "vz: out of memory", operation: "start" })
  state = reduceRuntimeLifecycle(state, checked("repairable", {}, { startRequired: true }))
  assert.equal(state.phase, "stopped")
  // An idle stop is no failure.
  const idle = reduceRuntimeLifecycle(run(checked("ready")), {
    type: "power",
    event: { state: "stopped" },
  })
  assert.equal(idle.phase, "stopped")
  assert.equal(idle.failure, undefined)
})

test("power events never cut into an operation under way", () => {
  const state = run(
    checked("missing"),
    { type: "operation", event: { operation: "install", state: "running" } },
    { type: "power", event: { state: "stopped" } }
  )
  assert.equal(state.phase, "installing")
})

test("Windows without WSL is told apart from a computer that cannot run it", () => {
  assert.equal(
    runtimeNeedsWsl(
      report("unsupported", {
        issues: [{ check: "wsl", name: "blame-runtime", status: "unsupported" }],
        platform: "win32",
      })
    ),
    true
  )
  assert.equal(
    runtimeNeedsWsl(
      report("unsupported", {
        issues: [{ check: "wsl2", name: "blame-runtime", status: "unsupported" }],
        platform: "win32",
      })
    ),
    false
  )
  assert.equal(runtimeNeedsWsl(report("unsupported")), false)
})

test("says the download size from the release's figure, never a guess", () => {
  assert.equal(runtimeDownloadSize(952631296), "953 MB")
  assert.equal(runtimeDownloadSize(1_180_000_000), "1.2 GB")
  assert.equal(runtimeDownloadSize(undefined), undefined)
  assert.equal(runtimeDownloadSize(0), undefined)
})
