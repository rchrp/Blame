import type { ProjectPreviewRuntimeState } from "@blame/agent-runtime"
import * as React from "react"

import {
  previewRuntimePollDelay,
  samePreviewRuntimeState,
  samePreviewWorktree,
} from "@/components/backlog/drawer/preview-runtime-poll"
import {
  storySetupFailure,
  type StorySetupRead,
} from "@/components/backlog/lifecycle/preview-setup"
import type { usePlatform } from "@/context/platform"
import { readableError } from "@/lib/readable-error"

type Workspace = ReturnType<typeof usePlatform>["workspace"]
type WorkspaceMode = "local-container" | "cloud-mirror"

export type StoryPreviewRuntime = {
  read: StorySetupRead
  /** As last read: kept while a later read is under way or fails. */
  runtime?: ProjectPreviewRuntimeState
  /** Read since the preview shows: what was kept may be old. */
  fresh: boolean
}

// What each story's preview was when last read: shown again at once when
// its drawer opens again, until it is read.
const lastRuntimes = new Map<string, ProjectPreviewRuntimeState>()
const lastRuntimesLimit = 30

const loading: StorySetupRead = { status: "loading" }

/**
 * A story's preview as its own files and its machine say, kept current
 * while it shows: read again when the desktop changes it or when its
 * machine is back, polled for what only Docker sees, and not at all while
 * the window is hidden. A read never wakes a cloud sandbox.
 */
export function useStoryPreviewRuntime({
  enabled,
  link,
  stopAfterConfigured,
  workspace,
  workspaceMode,
  worktree,
}: {
  enabled: boolean
  /** The state of the link to its machine: read again when it changes. */
  link?: string
  stopAfterConfigured: boolean
  workspace: Workspace
  workspaceMode: WorkspaceMode
  worktree: string | null | undefined
}) {
  const key = worktree ? `${workspaceMode}\n${worktree}` : ""
  const [state, setState] = React.useState({ ...remembered(key), enabled })
  // Hidden, then shown again: what it read before stays, and may be old.
  if (state.key !== key || state.enabled !== enabled)
    setState({
      ...(state.key === key ? state : remembered(key)),
      enabled,
      fresh: false,
    })
  const { fresh, read, runtime } =
    state.key === key ? state : { ...remembered(key), fresh: false }
  const polling = !(stopAfterConfigured && runtime?.configurations.length)

  const setRuntime = React.useCallback(
    (next: ProjectPreviewRuntimeState) => {
      remember(key, next)
      setState((current) =>
        current.key === key
          ? {
              ...current,
              fresh: true,
              read: { status: "read" },
              runtime: samePreviewRuntimeState(current.runtime, next)
                ? current.runtime
                : next,
            }
          : current
      )
    },
    [key]
  )

  React.useEffect(() => {
    if (!enabled || !worktree || !workspace?.projectPreviewRuntimeState) return
    const readState = workspace.projectPreviewRuntimeState
    let cancelled = false
    let reading = false
    let readAgain = false
    let timer: number | undefined
    const settle = (next: StorySetupRead) =>
      setState((current) =>
        current.key === key && !sameRead(current.read, next)
          ? { ...current, read: next }
          : current
      )
    // One read at a time; a change during a read is read once it answers.
    const refresh = () => {
      if (reading) {
        readAgain = true
        return
      }
      reading = true
      readAgain = false
      window.clearTimeout(timer)
      let latest: ProjectPreviewRuntimeState | undefined
      let failed = false
      void readState({
        workspaceMode,
        worktree,
        ...(workspaceMode === "cloud-mirror" ? { background: true } : {}),
      })
        .then(
          (next) => {
            latest = next
            if (cancelled) return
            if (next.configurations.length) setRuntime(next)
            else settle({ status: "missing" })
          },
          (error: unknown) => {
            failed = true
            if (!cancelled) settle(storySetupFailure(readableError(error)))
          }
        )
        .finally(() => {
          reading = false
          if (cancelled) return
          if (readAgain) return refresh()
          if (!polling) return
          const delay = previewRuntimePollDelay({
            failed,
            hidden: document.visibilityState === "hidden",
            runtime: latest,
          })
          if (delay !== undefined) timer = window.setTimeout(refresh, delay)
        })
    }
    const refreshWhenShown = () => {
      if (document.visibilityState === "hidden") window.clearTimeout(timer)
      else refresh()
    }
    const stopListening = workspace.onProjectPreviewRuntimeChanged?.(
      (change) => {
        if (samePreviewWorktree(change.worktree, worktree)) refresh()
      }
    )
    refresh()
    document.addEventListener("visibilitychange", refreshWhenShown)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
      stopListening?.()
      document.removeEventListener("visibilitychange", refreshWhenShown)
    }
  }, [
    enabled,
    key,
    link,
    polling,
    setRuntime,
    workspace,
    workspaceMode,
    worktree,
  ])

  return {
    fresh,
    read,
    setRuntime,
    ...(runtime ? { runtime } : {}),
  } satisfies StoryPreviewRuntime & { setRuntime: typeof setRuntime }
}

function remembered(key: string): StoryPreviewRuntime & { key: string } {
  const runtime = lastRuntimes.get(key)
  return { fresh: false, key, read: loading, ...(runtime ? { runtime } : {}) }
}

function remember(key: string, runtime: ProjectPreviewRuntimeState) {
  lastRuntimes.delete(key)
  lastRuntimes.set(key, runtime)
  const oldest = lastRuntimes.keys().next().value
  if (lastRuntimes.size > lastRuntimesLimit && oldest !== undefined)
    lastRuntimes.delete(oldest)
}

function sameRead(left: StorySetupRead, right: StorySetupRead) {
  return JSON.stringify(left) === JSON.stringify(right)
}
