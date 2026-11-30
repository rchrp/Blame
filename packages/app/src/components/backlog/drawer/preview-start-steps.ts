import type { PreviewLifecycleState } from "@blame/agent-runtime"

// The steps a preview start went through, for the waiting screen. A step is
// the runtime's own step when it reports one (local previews), else its
// lifecycle phase (cloud previews). A new start attempt starts a new list.

export type PreviewStartStep = {
  label: string
  /** Unknown for one already under way when its start was first followed. */
  startedAt?: number
}

export type PreviewStartHistory = {
  attempt?: string
  steps: PreviewStartStep[]
}

/** How long after its attempt began a first step is still known to be it. */
const freshMs = 3_000

export function nextPreviewStartHistory(
  history: PreviewStartHistory,
  attempt: string | undefined,
  label: string,
  now: number,
  began: {
    /** When the attempt began, when it is known. */
    attempt?: number
    /** When this very step began, when it is known. */
    step?: number
  } = {}
): PreviewStartHistory {
  const steps = history.attempt === attempt ? history.steps : []
  if (steps.at(-1)?.label === label) {
    return steps === history.steps ? history : { attempt, steps }
  }
  const startedAt =
    began.step ??
    (steps.length
      ? now
      : began.attempt !== undefined && now - began.attempt < freshMs
        ? began.attempt
        : undefined)
  return {
    attempt,
    steps: [
      ...steps,
      { label, ...(startedAt === undefined ? {} : { startedAt }) },
    ],
  }
}

/** How long a step took, or has taken so far, when both ends are known. */
export function previewStepDuration(
  steps: readonly PreviewStartStep[],
  index: number,
  now: number
) {
  const startedAt = steps[index]?.startedAt
  const endedAt = index < steps.length - 1 ? steps[index + 1]?.startedAt : now
  return startedAt === undefined || endedAt === undefined
    ? undefined
    : endedAt - startedAt
}

/** What a start does, when its runtime has no step of its own to tell. */
export function previewPhaseLabel(
  phase: PreviewLifecycleState["phase"] | undefined,
  managed: boolean
) {
  switch (phase) {
    case "provisioning":
      return managed ? "Creating the sandbox" : "Creating its environment"
    case "resuming":
      return managed ? "Waking the sandbox" : "Waking it"
    case "synchronizing":
      return "Sending the project"
    case "preparing":
      return "Preparing its containers"
    case "starting":
      return "Starting its services"
    case "loading":
      return "Checking its page"
    case "stopping":
    case "suspending":
      return "Stopping it first"
    default:
      return "Getting ready"
  }
}

export function formatStepDuration(milliseconds: number) {
  const seconds = Math.max(0, Math.round(milliseconds / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  return rest ? `${minutes} min ${rest}s` : `${minutes} min`
}
