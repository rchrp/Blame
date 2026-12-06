import * as React from "react"

import { usePlatform, type CloneProgressEvent } from "@/context/platform"
import type { CloneTarget } from "@/components/clone/clone-model"
import type { createCloudApi } from "@/lib/cloud-api"
import { readableError } from "@/lib/readable-error"

export type CloneState =
  | { phase: "idle" }
  | {
      phase: "cloning" | "cancelling"
      label: string
      progress: CloneProgressEvent
      path: string
    }

/**
 * Runs one clone: asks for a one-repository token when the repository is
 * private, starts Git on this computer, follows its progress, and can stop it.
 */
export function useCloneRepository(input: {
  api: ReturnType<typeof createCloudApi>
  onCloned(path: string): void | Promise<void>
}) {
  const { api, onCloned } = input
  const workspace = usePlatform().workspace
  const [state, setState] = React.useState<CloneState>({ phase: "idle" })
  const [error, setError] = React.useState<string>()
  const runId = React.useRef<string | undefined>(undefined)
  const cancelled = React.useRef(false)
  const available = Boolean(workspace?.cloneRepository)

  const start = React.useCallback(
    async (target: CloneTarget, parentPath: string, folderName: string) => {
      if (!workspace?.cloneRepository || runId.current) return
      const id = crypto.randomUUID()
      runId.current = id
      cancelled.current = false
      setError(undefined)
      setState({
        phase: "cloning",
        label: target.label,
        path: joinPath(parentPath, folderName),
        progress: { label: "Connecting", percent: 0 },
      })
      const stopListening = workspace.onCloneEvent?.(id, (progress) =>
        setState((current) =>
          current.phase === "idle" ? current : { ...current, progress }
        )
      )
      try {
        const token = target.github
          ? (
              await api.githubCloneToken(
                target.github.installationId,
                target.github.name
              )
            ).token
          : undefined
        if (cancelled.current) throw new Error("The clone was cancelled.")
        const { path } = await workspace.cloneRepository({
          runId: id,
          url: target.url,
          parentPath,
          folderName,
          token,
        })
        runId.current = undefined
        setState({ phase: "idle" })
        await onCloned(path)
      } catch (cause) {
        runId.current = undefined
        setState({ phase: "idle" })
        if (!cancelled.current)
          setError(
            readableError(cause) || "The repository could not be cloned."
          )
      } finally {
        stopListening?.()
      }
    },
    [api, onCloned, workspace]
  )

  const cancel = React.useCallback(() => {
    const id = runId.current
    if (!id) return
    cancelled.current = true
    setState((current) =>
      current.phase === "cloning"
        ? { ...current, phase: "cancelling" }
        : current
    )
    void workspace?.cancelRepositoryClone({ runId: id })
  }, [workspace])

  return {
    available,
    cancel,
    clearError: () => setError(undefined),
    error,
    start,
    state,
  }
}

function joinPath(parent: string, name: string) {
  const separator = parent.includes("\\") ? "\\" : "/"
  return `${parent.replace(/[\\/]+$/, "")}${separator}${name}`
}
