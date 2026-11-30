import type { RunLogEmpty } from "@/components/backlog/board/run-log-panel"
import { readableError } from "../../../lib/readable-error.ts"
import type { PreviewState } from "./preview-state.ts"

// What a story's run logs show while there is no output, the same in every
// mode: most precise first, and never a wait where there is none.

export type ServiceLogState = RunLogEmpty & {
  /** Its services are not known yet: their tabs' place is kept. */
  loading?: boolean
}

export function serviceLogState({
  error,
  loading,
  service,
  services,
  state,
  stopped,
}: {
  error?: string
  loading: boolean
  service: string
  /** Undefined until it is known which there are. */
  services: number | undefined
  state: Pick<PreviewState, "description" | "failure" | "stage" | "title">
  stopped: boolean
}): ServiceLogState {
  // What keeps its logs away, rather than that there are none.
  if (
    state.stage === "away" ||
    state.stage === "asleep" ||
    (!services &&
      (state.stage === "not-set-up" ||
        state.stage === "preparing" ||
        state.stage === "unreadable"))
  )
    return {
      title: state.title,
      description: state.failure
        ? readableError(state.failure)
        : state.description,
    }
  if (services === undefined) return { loading: true, title: "" }
  if (services === 0)
    return {
      title: "No services",
      description: "This preview runs nothing that writes logs.",
    }
  // Whether it runs is not known yet, whatever its setup says.
  if (state.stage === "loading") return { title: "Loading logs…" }
  if (stopped)
    return {
      title: "Service not started",
      description: `Start a run configuration that runs ${service} to see its logs.`,
    }
  if (error)
    return {
      title: "The logs couldn't be read",
      description: readableError(error),
    }
  if (loading) return { title: "Loading logs…" }
  return {
    title: "No logs yet",
    description: `${service} hasn't written anything yet.`,
  }
}
