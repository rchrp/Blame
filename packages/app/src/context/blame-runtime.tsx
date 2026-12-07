import * as React from "react"
import { toast } from "sonner"

import { RuntimeProgressBody } from "@/components/runtime/runtime-progress"
import {
  usePlatform,
  type RuntimeOperationEvent,
  type RuntimeOperationKind,
  type RuntimeOperationState,
  type RuntimePowerEvent,
  type RuntimeProgress,
  type RuntimeStatusReport,
} from "@/context/platform"
import {
  runtimeOperationDoneTitle,
  runtimeOperationFailedTitle,
  runtimeOperationTitle,
  runtimePhaseFromReport,
  type RuntimePhase,
} from "@/lib/blame-runtime-state"
import {
  automaticRuntimeOperation,
  initialRuntimeLifecycle,
  operationEventNeedsCheck,
  powerEventNeedsCheck,
  reduceRuntimeLifecycle,
  requestedRuntimeOperation,
  type RuntimeLifecycle,
} from "@/lib/runtime-lifecycle"
import {
  saveRuntimeInstallChoice,
  useRuntimeInstallChoice,
} from "@/lib/runtime-install-choice"
import {
  runtimeFailureDetail,
  runtimeReportFailure,
} from "@/pages/backlog/runtime-failure"

// One place that knows the state of the Blame Runtime (the sandbox that runs
// local container previews) and drives its install, updates and repairs.
// Everything else asks it instead of checking the runtime on its own.
//
// The state is the life cycle of lib/runtime-lifecycle.ts (written down in
// docs/runtime-lifecycle.md): one check at start-up, then the desktop's own
// events (operations from any window, starts and stops) move it. The only
// work started without a click is the one `automaticRuntimeOperation`
// names: the first-run install, an update once no local story runs, or
// resuming what the app quit under. A repair always waits for the person.

export type RuntimeInstallPrompt = {
  // Called when the person agrees to install or repair.
  onAccept?: () => void
  // Offered with a story waiting for the runtime: run just that story Direct.
  onRunDirect?: () => void
  storyTitle?: string
}

type BlameRuntimeContextValue = {
  canInstall: boolean
  // What installing downloads, when the release says ("953 MB").
  downloadBytes?: number
  // The last operation (or check) that did not succeed.
  failure?: RuntimeLifecycle["failure"]
  lastError?: string
  // The operation under way on this computer, whichever window asked.
  operation?: RuntimeOperationKind
  phase: RuntimePhase
  progress?: RuntimeProgress
  report?: RuntimeStatusReport
  // Installs a missing runtime or repairs one, in the background; the
  // person asked for it.
  install(): Promise<boolean>
  // The person does not want the runtime: stops a first install under way
  // and never installs on its own again.
  declineInstall(): Promise<void>
  // Starts a stopped runtime for a local story about to need it.
  start(): Promise<boolean>
  reset(): Promise<boolean>
  refresh(): Promise<RuntimePhase>
  // Opens the one dialog that explains the runtime and offers to install it.
  promptInstall(prompt?: RuntimeInstallPrompt): void
  // How many local container stories are running right now; updates wait
  // for this to reach zero.
  setLocalRunsActive(count: number): void
  // A screen that shows the progress itself (onboarding) holds the toast.
  showProgressInline(): () => void
  prompt?: RuntimeInstallPrompt
  closePrompt(): void
}

const BlameRuntimeContext = React.createContext<BlameRuntimeContextValue | null>(null)
const toastId = "blame-runtime"

export function BlameRuntimeProvider({
  children,
  enabled = true,
}: {
  children: React.ReactNode
  // Off in secondary windows (the status window) so only the main windows
  // check and drive the runtime.
  enabled?: boolean
}) {
  const platform = usePlatform()
  const workspace = platform.workspace
  const available =
    enabled && Boolean(workspace?.runtimeStatus && workspace.ensureRuntimeReady)
  const canInstall =
    available && (platform.platform === "darwin" || platform.platform === "win32")
  const [state, dispatch] = React.useReducer(
    reduceRuntimeLifecycle,
    available,
    initialRuntimeLifecycle
  )
  const [prompt, setPrompt] = React.useState<RuntimeInstallPrompt>()
  const [localRunsActive, setLocalRunsActive] = React.useState(0)
  const [inlineViews, setInlineViews] = React.useState(0)
  const choice = useRuntimeInstallChoice()
  // What this window started on its own: each kind at most once.
  const attempted = React.useRef(new Set<RuntimeOperationKind>())
  const running = React.useRef<Promise<boolean> | undefined>(undefined)
  const checking = React.useRef<Promise<RuntimePhase> | undefined>(undefined)
  const stateRef = React.useRef(state)
  React.useEffect(() => {
    stateRef.current = state
  }, [state])

  // The status, and what the desktop runs now. Checks never overlap.
  const check = React.useCallback((): Promise<RuntimePhase> => {
    if (!workspace?.runtimeStatus) return Promise.resolve("unavailable")
    checking.current ??= (async () => {
      try {
        const [report, operations] = await Promise.all([
          workspace.runtimeStatus!(),
          workspace.runtimeOperationState?.().catch(
            (): RuntimeOperationState => ({})
          ) ?? Promise.resolve<RuntimeOperationState>({}),
        ])
        dispatch({ type: "checked", report, operations })
        return operations.running ? stateRef.current.phase : runtimePhaseFromReport(report)
      } catch (error) {
        dispatch({ type: "check-failed", detail: runtimeFailureDetail(error) })
        return "needs-repair" as const
      } finally {
        checking.current = undefined
      }
    })()
    return checking.current
  }, [workspace])

  const run = React.useCallback(
    (operation: RuntimeOperationKind): Promise<boolean> => {
      if (running.current) return running.current
      const action =
        operation === "reset"
          ? workspace?.resetRuntime
          : operation === "repair"
            ? (workspace?.repairRuntime ?? workspace?.ensureRuntimeReady)
            : workspace?.ensureRuntimeReady
      if (!action) return Promise.resolve(false)
      dispatch({ type: "operation", event: { operation, state: "running" } })
      const task = (async () => {
        try {
          const result = await action(
            (progress) =>
              dispatch({
                type: "operation",
                event: { operation, progress, state: "running" },
              }),
            operation
          )
          const failure = runtimeReportFailure(result)
          if (failure) throw new Error(failure)
          dispatch({ type: "operation", event: { operation, state: "succeeded" } })
          return true
        } catch (error) {
          const detail = runtimeFailureDetail(error)
          dispatch({
            type: "operation",
            event: cancelled(detail)
              ? { operation, state: "cancelled" }
              : { error: detail, operation, state: "failed" },
          })
          return false
        } finally {
          running.current = undefined
          void check()
        }
      })()
      running.current = task
      return task
    },
    [check, workspace]
  )

  // The one check at start-up. Later changes come from the desktop's
  // events, not from looking again on every focus.
  React.useEffect(() => {
    if (!available) return
    const timer = window.setTimeout(() => void check(), 0)
    return () => window.clearTimeout(timer)
  }, [available, check])

  // Operations of every window (and of the host-dependencies dialog).
  React.useEffect(() => {
    if (!available || !workspace?.onRuntimeOperation) return
    return workspace.onRuntimeOperation((event: RuntimeOperationEvent) => {
      dispatch({
        type: "operation",
        event:
          event.state === "failed"
            ? { ...event, error: runtimeFailureDetail(event.error) }
            : event,
      })
      // This window's own operation checks when it returns.
      if (operationEventNeedsCheck(event) && !running.current) void check()
    })
  }, [available, check, workspace])

  // Starts and stops the desktop decided on.
  React.useEffect(() => {
    if (!available || !workspace?.onRuntimePowerChange) return
    return workspace.onRuntimePowerChange((event: RuntimePowerEvent) => {
      dispatch({ type: "power", event })
      if (powerEventNeedsCheck(event)) void check()
    })
  }, [available, check, workspace])

  // Once it works, it is installed: an uninstall later is not undone.
  React.useEffect(() => {
    if (state.phase === "ready" && choice !== "done" && choice !== "declined")
      saveRuntimeInstallChoice("done")
  }, [choice, state.phase])

  // The work the life cycle starts on its own.
  React.useEffect(() => {
    const operation = automaticRuntimeOperation({
      attempted: attempted.current,
      canInstall,
      choice,
      localRunsActive,
      state,
    })
    if (!operation) return
    attempted.current.add(operation)
    void run(operation)
  }, [canInstall, choice, localRunsActive, run, state])

  // Progress bottom right, unless a screen shows it itself.
  useRuntimeToasts(state, inlineViews > 0, () => setPrompt({}))

  const install = React.useCallback(() => {
    const operation = requestedRuntimeOperation(stateRef.current.phase)
    if (operation === "install") saveRuntimeInstallChoice("auto")
    return run(operation)
  }, [run])
  const declineInstall = React.useCallback(async () => {
    saveRuntimeInstallChoice("declined")
    if (stateRef.current.operation === "install")
      await workspace?.cancelRuntimeInstall?.().catch(() => false)
  }, [workspace])
  const reset = React.useCallback(() => run("reset"), [run])
  const start = React.useCallback(() => {
    const { operation, phase } = stateRef.current
    if (phase === "ready") return Promise.resolve(true)
    if (operation) return running.current ?? Promise.resolve(false)
    if (phase !== "stopped") return Promise.resolve(false)
    return run("start")
  }, [run])
  const refresh = React.useCallback(() => {
    if (stateRef.current.operation) return Promise.resolve(stateRef.current.phase)
    return check()
  }, [check])
  const promptInstall = React.useCallback(
    (next: RuntimeInstallPrompt = {}) => setPrompt(next),
    []
  )
  const closePrompt = React.useCallback(() => setPrompt(undefined), [])
  const showProgressInline = React.useCallback(() => {
    setInlineViews((count) => count + 1)
    return () => setInlineViews((count) => count - 1)
  }, [])

  const value = React.useMemo<BlameRuntimeContextValue>(
    () => ({
      canInstall,
      closePrompt,
      declineInstall,
      downloadBytes: state.report?.downloadBytes,
      failure: state.failure,
      install,
      lastError: state.failure?.detail,
      operation: state.operation,
      phase: state.phase,
      progress: state.progress,
      prompt,
      promptInstall,
      refresh,
      report: state.report,
      reset,
      setLocalRunsActive,
      showProgressInline,
      start,
    }),
    [
      canInstall,
      closePrompt,
      declineInstall,
      install,
      prompt,
      promptInstall,
      refresh,
      reset,
      showProgressInline,
      start,
      state,
    ]
  )

  return (
    <BlameRuntimeContext.Provider value={value}>{children}</BlameRuntimeContext.Provider>
  )
}

function cancelled(detail: string) {
  return /install was cancelled/i.test(detail)
}

// The toast follows the life cycle: progress while an operation runs, then
// how it ended. A start shows only when it takes a while to say so.
function useRuntimeToasts(
  state: RuntimeLifecycle,
  inline: boolean,
  details: () => void
) {
  const shown = React.useRef<RuntimeOperationKind | "power-start" | undefined>(undefined)
  const showDetails = React.useEffectEvent(details)
  const { failure, operation, phase, progress } = state
  React.useEffect(() => {
    const current = operation ?? (phase === "starting" ? "power-start" : undefined)
    if (current) {
      if (inline) {
        if (shown.current) toast.dismiss(toastId)
        shown.current = undefined
        return
      }
      shown.current = current
      showRuntimeProgress(current === "power-start" ? "start" : current, progress)
      return
    }
    const ended = shown.current
    if (!ended || phase === "checking") return
    shown.current = undefined
    const kind = ended === "power-start" ? "start" : ended
    if (failure && failure.operation !== "check")
      showRuntimeFailure(failure.operation, failure.detail, () => showDetails())
    else if (phase === "ready") showRuntimeDone(kind)
    else toast.dismiss(toastId)
  }, [failure, inline, operation, phase, progress])
}

function showRuntimeProgress(operation: RuntimeOperationKind, progress?: RuntimeProgress) {
  toast.loading(runtimeOperationTitle(operation), {
    className: "progress-notification-toast",
    description: <RuntimeProgressBody progress={progress} />,
    duration: Infinity,
    id: toastId,
    position: "bottom-right",
  })
}

function showRuntimeDone(operation: RuntimeOperationKind) {
  toast.success(runtimeOperationDoneTitle(operation), {
    description:
      operation === "update"
        ? "Queued stories start again."
        : "Local container previews are ready to use.",
    duration: 5_000,
    id: toastId,
    position: "bottom-right",
  })
}

function showRuntimeFailure(operation: RuntimeOperationKind, detail: string, details: () => void) {
  toast.error(runtimeOperationFailedTitle(operation), {
    action: { label: "Details", onClick: details },
    description: detail.split("\n").at(-1),
    duration: 10_000,
    id: toastId,
    position: "bottom-right",
  })
}

export function useBlameRuntime() {
  const value = React.useContext(BlameRuntimeContext)
  if (!value) throw new Error("useBlameRuntime must be used inside BlameRuntimeProvider")
  return value
}

// Starts a stopped runtime once when a screen shows the user is about to
// need it (writing a Local Container story), not again after an idle stop.
export function useRuntimeWarmup(intended: boolean) {
  const runtime = React.useContext(BlameRuntimeContext)
  const start = React.useEffectEvent(() => void runtime?.start())
  React.useEffect(() => {
    if (intended) start()
  }, [intended])
}

// Lets screens rendered outside the provider (tests, harnesses) opt out.
export function useOptionalBlameRuntime() {
  return React.useContext(BlameRuntimeContext)
}

// The onboarding shows the install's progress itself.
export function useRuntimeProgressInline(active = true) {
  const runtime = React.useContext(BlameRuntimeContext)
  const hold = runtime?.showProgressInline
  React.useEffect(() => {
    if (active && hold) return hold()
  }, [active, hold])
}

