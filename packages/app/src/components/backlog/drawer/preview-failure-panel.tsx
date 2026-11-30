import { RotateCwIcon, TriangleAlertIcon, WrenchIcon } from "lucide-react"

import { runnerViewIcon } from "@/components/backlog/board/project-runner-controls"
import type { PreviewFailureReport } from "@/components/backlog/lifecycle/preview-failure"
import { Button } from "@/components/ui/button"

// The same icons as the runner's views.
const LogsIcon = runnerViewIcon("logs")
const VariablesIcon = runnerViewIcon("variables")

// A failed preview start stays explained in the preview itself, with the
// actions that can fix it, instead of only in a toast that disappears.

export function PreviewFailurePanel({
  onOpenLogs,
  onOpenVariables,
  onRestart,
  repair,
  report,
  restarting,
}: {
  onOpenLogs: () => void
  /** Shown when a variable the app needs is missing. */
  onOpenVariables?: () => void
  onRestart: () => void
  /** Shown only when the project's setup may be the cause. */
  repair?: { label: string; onClick: () => void }
  report: PreviewFailureReport
  restarting?: boolean
}) {
  // A missing variable is the person's to set.
  const setVariable = report.kind === "variable" ? onOpenVariables : undefined
  const repairSetup = report.repairable ? repair : undefined
  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden px-4 pt-16 pb-4">
      <div
        className="flex min-h-0 flex-1 flex-col items-center justify-center-safe gap-5 overflow-auto rounded-lg border bg-background p-8 text-center"
        data-preview-failure={report.kind}
        role="alert"
      >
        <TriangleAlertIcon
          aria-hidden="true"
          className="size-8 shrink-0 text-destructive"
        />
        <div className="w-full max-w-xl space-y-3">
          <h3 className="font-heading text-lg font-semibold">{report.title}</h3>
          {report.explanation ? (
            <>
              <p className="text-sm text-pretty text-muted-foreground">
                {report.explanation}
              </p>
              <p className="max-h-40 overflow-auto rounded-md bg-muted/50 px-3 py-2 text-left font-mono text-xs break-words whitespace-pre-wrap text-muted-foreground select-text">
                {report.detail}
              </p>
            </>
          ) : (
            <p className="text-sm break-words whitespace-pre-wrap text-muted-foreground select-text">
              {report.detail}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2">
          {setVariable && (
            <Button size="sm" onClick={setVariable}>
              <VariablesIcon />
              Open Variables
            </Button>
          )}
          {repairSetup && (
            <Button size="sm" onClick={repairSetup.onClick}>
              <WrenchIcon />
              {repairSetup.label}
            </Button>
          )}
          <Button
            disabled={restarting}
            size="sm"
            variant={repairSetup || setVariable ? "outline" : "default"}
            onClick={onRestart}
          >
            <RotateCwIcon />
            Restart
          </Button>
          <Button size="sm" variant="ghost" onClick={onOpenLogs}>
            <LogsIcon />
            Run logs
          </Button>
        </div>
      </div>
    </div>
  )
}
