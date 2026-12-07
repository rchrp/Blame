// What the desktop reports while it installs, updates or starts the Blame
// Runtime.
export type RuntimeProgress = {
  completedBytes?: number
  percent?: number
  phase:
    | "checking"
    | "configuring"
    | "downloading"
    | "installing"
    | "starting"
    | "verifying"
  totalBytes?: number
}

// The desktop starts the Blame Runtime when something needs it and stops it
// once unused; every window hears each change.
export type RuntimePowerEvent = {
  // Why a start failed.
  error?: string
  progress?: RuntimeProgress
  state: "starting" | "running" | "stopping" | "stopped"
}

// Install, update, repair, reset and explicit starts of the Blame Runtime.
// The desktop runs one at a time for every window. `install` is an `ensure`
// started from a runtime that is not installed: the only one a person can
// cancel.
export type RuntimeOperationKind = "install" | "start" | "update" | "repair" | "reset"

// Every window hears each operation, whichever window asked for it.
export type RuntimeOperationEvent =
  | { operation: RuntimeOperationKind; progress?: RuntimeProgress; state: "running" }
  | { operation: RuntimeOperationKind; state: "succeeded" | "cancelled" }
  | { error: string; operation: RuntimeOperationKind; state: "failed" }

// What runs now, and how the last operation ended when it did not succeed:
// `interrupted` when the app quit under it (the next launch resumes it),
// `failed` when it failed (only the person retries it).
export type RuntimeOperationState = {
  last?: {
    error?: string
    operation: RuntimeOperationKind
    outcome: "failed" | "interrupted"
  }
  running?: { operation: RuntimeOperationKind; progress?: RuntimeProgress }
}
