import {
  runLogItemStopped,
  type RunLogItem,
} from "@/components/backlog/board/run-log-items"
import { RunLogPanel } from "@/components/backlog/board/run-log-panel"
import {
  useManagedPreviewLog,
  useProjectServiceLog,
} from "@/components/backlog/drawer/preview-service-logs"
import type { ProjectRunPreview } from "@/components/backlog/drawer/user-story-preview"
import type { PreviewState } from "@/components/backlog/lifecycle/preview-state"
import { serviceLogState } from "@/components/backlog/lifecycle/service-log-state"

// The logs of the project's own apps, run from the shared runner.
export function ProjectRunLogPanel({
  logs,
  notice,
}: {
  logs: ProjectRunPreview["logs"]
  notice?: React.ReactNode
}) {
  return (
    <RunLogPanel
      empty={logs.empty}
      items={logs.items}
      log={logs.log}
      notice={notice}
      placeholder="No apps to run yet"
      value={logs.selected}
      onValueChange={logs.onSelect}
    />
  )
}

// The logs of a story preview's services, one tab each, running first.
export function ServiceLogPanel({
  items,
  managed,
  previewSessionId,
  service,
  state,
  worktree,
  onServiceChange,
}: {
  /** Undefined until it is known which services there are. */
  items: RunLogItem[] | undefined
  managed: boolean
  previewSessionId?: string
  service: string
  state: PreviewState
  worktree?: string | null
  onServiceChange: (service: string) => void
}) {
  const local = useProjectServiceLog(managed ? undefined : worktree, service)
  const managedLog = useManagedPreviewLog(
    managed ? previewSessionId : undefined,
    service
  )
  const runtimeLog = managed ? managedLog : local
  const empty = serviceLogState({
    error: runtimeLog.error,
    loading: runtimeLog.loading,
    service,
    services: items?.length,
    state,
    stopped: runLogItemStopped(items?.find(({ id }) => id === service)),
  })
  return (
    <RunLogPanel
      empty={empty}
      items={items ?? []}
      loading={empty.loading}
      log={runtimeLog.log}
      value={service}
      onValueChange={onServiceChange}
    />
  )
}
