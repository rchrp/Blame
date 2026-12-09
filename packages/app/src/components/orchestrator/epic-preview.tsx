import * as React from "react"
import { MonitorPlayIcon } from "lucide-react"

import { RunnerPanel } from "@/components/backlog/board/project-runner-button"
import { UserStoryPreview } from "@/components/backlog/drawer/user-story-preview"
import type { Epic } from "@/components/orchestrator/data/epic-data"
import { Button } from "@/components/ui/button"
import { usePlatform } from "@/context/platform"
import { readableError } from "@/lib/readable-error"

// The epic's preview (docs/orchestrator.md, "The epic's preview"): its
// branch, with every story approved so far, running in the runtime VM as a
// story's preview does. Opening it asks the host for the worktree, made the
// first time and moved to the branch's last commit since; each approval
// moves it too.

type Opened =
  | { state: "opening" }
  | { state: "open"; worktree: string }
  | { state: "failed"; message: string }

export function EpicPreviewButton({ epic }: { epic: Epic }) {
  const platform = usePlatform()
  const [open, setOpen] = React.useState(false)
  const [opened, setOpened] = React.useState<Opened>()
  const engine = platform.engine
  const openPreview = async () => {
    setOpen(true)
    if (!engine) return
    if (opened?.state !== "open") setOpened({ state: "opening" })
    try {
      const { worktree } = await engine.call("epicPreview", {
        epicId: epic.id,
      })
      setOpened({ state: "open", worktree })
    } catch (error) {
      setOpened({
        state: "failed",
        message: readableError(error),
      })
    }
  }
  if (
    !epic.branch ||
    epic.status === "completed" ||
    epic.status === "discarded"
  )
    return null
  return (
    <>
      <div data-project-runner="">
        <Button
          size="sm"
          variant="outline"
          className="w-full justify-start"
          disabled={!engine}
          onClick={() => (open ? setOpen(false) : void openPreview())}
        >
          <MonitorPlayIcon />
          {open ? "Hide the epic's preview" : "Preview the epic"}
        </Button>
      </div>
      <RunnerPanel
        open={open}
        title={`Preview of ${epic.title}`}
        onClose={() => setOpen(false)}
      >
        {opened?.state === "open" ? (
          <UserStoryPreview
            previewSessionKey={`epic:${epic.id}`}
            previewTitle={epic.title}
            visible={open}
            workspaceMode="local-container"
            worktree={opened.worktree}
          />
        ) : (
          <div
            className="flex h-full items-center justify-center p-8 text-center text-sm text-muted-foreground"
            role={opened?.state === "failed" ? "alert" : "status"}
          >
            {opened?.state === "failed"
              ? `The epic's preview could not be prepared: ${opened.message}`
              : "Preparing the epic's branch for its preview…"}
          </div>
        )}
      </RunnerPanel>
    </>
  )
}
