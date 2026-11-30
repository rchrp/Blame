import * as React from "react"

// Apps without a hot reload client keep showing the old page after the
// agent changes their files, so the preview reloads itself once changes
// land: after a cloud sync, or when the agent's run ends for previews that
// see the worktree directly. The delay lets a server framework restart.

const reloadDelayMilliseconds = 2000

export function useReloadAfterChanges(input: {
  enabled: boolean
  syncSequence?: number
  agentRunning: boolean
  setReloadKey: React.Dispatch<React.SetStateAction<number>>
}) {
  const { enabled, syncSequence, agentRunning, setReloadKey } = input
  const previous = React.useRef({ syncSequence, agentRunning })
  React.useEffect(() => {
    const before = previous.current
    previous.current = { syncSequence, agentRunning }
    if (!enabled) return
    const synced =
      syncSequence !== undefined &&
      before.syncSequence !== undefined &&
      syncSequence > before.syncSequence
    const agentFinished = before.agentRunning && !agentRunning
    if (!synced && !agentFinished) return
    const timer = window.setTimeout(
      () => setReloadKey((current) => current + 1),
      reloadDelayMilliseconds
    )
    return () => window.clearTimeout(timer)
  }, [agentRunning, enabled, setReloadKey, syncSequence])
}
