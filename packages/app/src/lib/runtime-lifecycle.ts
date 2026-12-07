import type {
  RuntimeOperationEvent,
  RuntimeOperationKind,
  RuntimeOperationState,
  RuntimePowerEvent,
  RuntimeProgress,
  RuntimeStatusReport,
} from "@/context/platform"
import {
  runtimeOperationPhase,
  runtimePhaseFromReport,
  type RuntimePhase,
} from "./blame-runtime-state.ts"

// The Blame Runtime's life cycle as one state machine: what a window knows
// of the runtime (its phase), the operation under way on this computer, and
// what the app does on its own. `reduceRuntimeLifecycle` is the only way the
// state changes; `automaticRuntimeOperation` is the only place that decides
// to install, update or resume without a click. The states, transitions and
// rules are written down in docs/runtime-lifecycle.md.

export type RuntimeLifecycle = {
  phase: RuntimePhase
  // False until the one check at start-up answered.
  checked: boolean
  report?: RuntimeStatusReport
  // The operation the desktop runs now, whichever window asked for it.
  operation?: RuntimeOperationKind
  progress?: RuntimeProgress
  // The last operation that did not succeed, with what went wrong. Only
  // the person retries it.
  failure?: { detail: string; operation: RuntimeOperationKind | "check" }
  // An operation the app quit under at its last launch, not resumed yet.
  interrupted?: RuntimeOperationKind
}

export type RuntimeLifecycleEvent =
  // The status check (at start-up, after an operation, or on request).
  | {
      type: "checked"
      report: RuntimeStatusReport
      operations?: RuntimeOperationState
    }
  | { type: "check-failed"; detail: string }
  // An operation of the desktop, heard by every window.
  | { type: "operation"; event: RuntimeOperationEvent }
  // The desktop started or stopped the runtime on its own.
  | { type: "power"; event: RuntimePowerEvent }

export function initialRuntimeLifecycle(available: boolean): RuntimeLifecycle {
  return available
    ? { checked: false, phase: "checking" }
    : { checked: true, phase: "unavailable" }
}

export function reduceRuntimeLifecycle(
  state: RuntimeLifecycle,
  event: RuntimeLifecycleEvent
): RuntimeLifecycle {
  if (state.phase === "unavailable") return state
  switch (event.type) {
    case "checked":
      return checked(state, event.report, event.operations)
    case "check-failed":
      // A failed check is said, never repaired on its own.
      if (state.operation) return state
      return {
        ...state,
        checked: true,
        failure: state.failure ?? { detail: event.detail, operation: "check" },
        phase: "needs-repair",
      }
    case "operation":
      return operation(state, event.event)
    case "power":
      return power(state, event.event)
  }
}

function checked(
  state: RuntimeLifecycle,
  report: RuntimeStatusReport,
  operations: RuntimeOperationState | undefined
): RuntimeLifecycle {
  const next: RuntimeLifecycle = { ...state, checked: true, report }
  // What the desktop says runs now wins over what this window believed:
  // a window opened during an install follows it.
  const running = operations?.running
  if (running && !state.operation)
    return {
      ...next,
      operation: running.operation,
      phase: runtimeOperationPhase(running.operation),
      progress: running.progress,
    }
  // An operation under way ends with its own event, never with a check
  // read half way through it.
  if (state.operation) return next
  const phase = runtimePhaseFromReport(report)
  // Working: nothing earlier matters any more.
  if (phase === "ready") return { checked: true, phase, report }
  const last = operations?.last
  return {
    ...next,
    phase,
    ...(last?.outcome === "interrupted" && !state.failure
      ? { interrupted: last.operation }
      : {}),
    ...(last?.outcome === "failed" && !state.failure
      ? {
          failure: {
            detail: last.error ?? "",
            operation: last.operation,
          },
        }
      : {}),
  }
}

function operation(
  state: RuntimeLifecycle,
  event: RuntimeOperationEvent
): RuntimeLifecycle {
  if (event.state === "running")
    return {
      ...state,
      failure: undefined,
      interrupted: undefined,
      operation: event.operation,
      phase: runtimeOperationPhase(event.operation),
      progress: event.progress ?? (state.operation ? state.progress : undefined),
    }
  const rest: RuntimeLifecycle = { ...state, operation: undefined, progress: undefined }
  if (event.state !== "failed")
    return event.state === "succeeded"
      ? { ...rest, failure: undefined, phase: "ready" }
      : // A check follows: it says what the cancelled install left.
        { ...rest, phase: "checking" }
  return {
    ...rest,
    failure: { detail: event.error, operation: event.operation },
    phase: "checking",
  }
}

function power(state: RuntimeLifecycle, event: RuntimePowerEvent): RuntimeLifecycle {
  // The operation's own events say how it goes.
  if (state.operation) return state
  if (event.state === "starting")
    return { ...state, phase: "starting", progress: event.progress }
  if (event.state === "running") return { ...state, progress: undefined }
  if (event.state === "stopping") return state
  if (event.error)
    return {
      ...state,
      failure: { detail: event.error, operation: "start" },
      phase: "checking",
      progress: undefined,
    }
  return { ...state, phase: "stopped", progress: undefined }
}

// Whether a power change calls for a new status check.
export function powerEventNeedsCheck(event: RuntimePowerEvent) {
  return event.state === "running" || (event.state === "stopped" && Boolean(event.error))
}

// Whether an operation's end calls for a new status check.
export function operationEventNeedsCheck(event: RuntimeOperationEvent) {
  return event.state !== "running"
}

/**
 * How the person stands on installing the runtime: `auto` from the first
 * run on (installs in the background), `declined` after "Don't install",
 * `done` once installed (a later uninstall is not undone on its own).
 */
export type RuntimeInstallChoice = "auto" | "declined" | "done" | undefined

/**
 * The work the app starts without a click, at most once per window for each
 * kind (`attempted`); the desktop joins the same work asked by two windows.
 * A repair is never automatic: a runtime that needs one is repaired when the
 * person asks, or when a story needs it and they agree.
 */
export function automaticRuntimeOperation(input: {
  attempted: ReadonlySet<RuntimeOperationKind>
  canInstall: boolean
  choice: RuntimeInstallChoice
  localRunsActive: number
  state: RuntimeLifecycle
}): RuntimeOperationKind | undefined {
  const { attempted, state } = input
  if (!input.canInstall || !state.checked || state.operation) return undefined
  const { phase } = state
  if (
    phase === "ready" ||
    phase === "unsupported" ||
    phase === "unavailable" ||
    phase === "checking" ||
    phase === "starting"
  )
    return undefined
  // What failed waits for the person: no loop on a failure.
  if (state.failure) return undefined
  // Finish what the app quit under, once, unless the person said no to it.
  if (state.interrupted) {
    const resume = resumedOperation(state.interrupted, phase)
    if (resume === "install" && input.choice === "declined") return undefined
    return attempted.has(resume) ? undefined : resume
  }
  // Updating restarts the runtime: wait until no local story is using it.
  if (phase === "update-pending")
    return input.localRunsActive === 0 && !attempted.has("update")
      ? "update"
      : undefined
  if (phase === "missing" && input.choice === "auto" && !attempted.has("install"))
    return "install"
  return undefined
}

function resumedOperation(
  interrupted: RuntimeOperationKind,
  phase: RuntimePhase
): RuntimeOperationKind {
  if (phase === "missing") return "install"
  if (interrupted === "update") return "update"
  if (interrupted === "install") return "install"
  return "repair"
}

// What the person's install or repair button does for this phase.
export function requestedRuntimeOperation(phase: RuntimePhase): RuntimeOperationKind {
  return phase === "missing" ? "install" : "repair"
}

/** Windows without WSL turned on: turning it on needs an administrator and a restart. */
export function runtimeNeedsWsl(report: RuntimeStatusReport | undefined) {
  return Boolean(
    report?.platform === "win32" &&
      report.status === "unsupported" &&
      report.issues.some((issue) => issue.check === "wsl")
  )
}

/** "950 MB", "1.2 GB": what installing downloads, from the release's own figure. */
export function runtimeDownloadSize(bytes: number | undefined) {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return undefined
  if (bytes >= 1_000_000_000) return `${(bytes / 1_000_000_000).toFixed(1)} GB`
  return `${Math.round(bytes / 1_000_000)} MB`
}
