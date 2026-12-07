import * as React from "react"
import {
  AlertTriangleIcon,
  BoxIcon,
  ExternalLinkIcon,
  RefreshCwIcon,
  WrenchIcon,
} from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { useBlameRuntime } from "@/context/blame-runtime"
import { usePlatform } from "@/context/platform"
import { runtimeOperationFailedTitle } from "@/lib/blame-runtime-state"
import { runtimeDownloadSize, runtimeNeedsWsl } from "@/lib/runtime-lifecycle"
import { runtimeFailureTitle } from "@/pages/backlog/runtime-failure"

// The one dialog about the Blame Runtime. It opens when a story needs the
// runtime and it is not ready, when someone picks Local Container without
// it, or when they ask for details after a failure. It always asks: install
// or repair (in the background, progress bottom right), or run just this
// story Direct. Nothing switches on its own.
export function RuntimeInstallDialog() {
  const runtime = useBlameRuntime()
  const platform = usePlatform()
  const open = Boolean(runtime.prompt)
  const { failure, phase } = runtime
  const failed = Boolean(failure && failure.operation !== "check")
  const repair = phase === "needs-repair"
  const unsupported = phase === "unsupported"
  const wsl = runtimeNeedsWsl(runtime.report)
  const linux = !runtime.canInstall && platform.platform === "linux"
  const storyTitle = runtime.prompt?.storyTitle
  const runDirect = runtime.prompt?.onRunDirect
  const size = runtimeDownloadSize(runtime.downloadBytes)

  // Nothing to say any more once it works.
  React.useEffect(() => {
    if (open && phase === "ready") runtime.closePrompt()
  }, [open, phase, runtime])

  function start(action: () => Promise<boolean>) {
    runtime.prompt?.onAccept?.()
    runtime.closePrompt()
    void action()
  }

  const title = unsupported
    ? wsl
      ? "Turn on WSL to run stories in a Local Container"
      : "Local containers aren't available on this computer"
    : failed && failure
      ? runtimeOperationFailedTitle(failure.operation === "check" ? "start" : failure.operation)
      : repair
        ? "Blame Runtime needs a repair"
        : storyTitle
          ? "This story needs Blame Runtime"
          : "Install Blame Runtime"
  const description = unsupported
    ? wsl
      ? "Blame Runtime runs in WSL 2, which is off on this PC. Turning it on needs an administrator and a restart: in an administrator terminal, run “wsl --install --no-distribution”, restart, then try again."
      : "Blame Runtime needs WSL 2 on Windows or macOS 13 or later. You can still run stories in the cloud or directly in your project."
    : failed
      ? "Here is what went wrong. Trying again picks up where it stopped; your projects are not touched."
      : repair
        ? "Something in Blame Runtime is broken. Repairing reinstalls the broken parts; your projects are not touched."
        : `Local Container runs each story and its preview in an isolated sandbox on this computer. It installs once in the background${size ? ` (a ${size} download)` : ""}, takes a few minutes, and keeps itself up to date.`

  return (
    <Dialog open={open} onOpenChange={(next) => !next && runtime.closePrompt()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <div className="mb-1 flex size-10 items-center justify-center rounded-xl bg-primary/10 text-primary dark:bg-primary/30 dark:text-blue-300">
            {failed ? (
              <AlertTriangleIcon className="size-5" />
            ) : repair ? (
              <WrenchIcon className="size-5" />
            ) : (
              <BoxIcon className="size-5" />
            )}
          </div>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="text-pretty">{description}</DialogDescription>
        </DialogHeader>
        {storyTitle ? (
          <p className="rounded-lg bg-muted/50 px-3 py-2 text-sm">
            <span className="text-muted-foreground">Waiting for it: </span>
            {storyTitle}
          </p>
        ) : null}
        {(failed || repair) && runtime.lastError ? (
          <pre className="max-h-32 overflow-auto rounded-lg bg-muted/50 p-3 text-xs whitespace-pre-wrap text-muted-foreground">
            {runtime.lastError}
          </pre>
        ) : null}
        {linux ? (
          <p className="text-sm text-muted-foreground">
            On Linux, Blame uses Docker Engine and Docker Compose from your
            system. Install them, then check again.
          </p>
        ) : null}
        <DialogFooter className="gap-2 sm:justify-between">
          {repair && runtime.canInstall && !storyTitle ? (
            <Button
              type="button"
              variant="ghost"
              className="text-muted-foreground"
              onClick={() => start(runtime.reset)}
            >
              Start over
            </Button>
          ) : failed && runtime.lastError && platform.reportIssue ? (
            <Button
              type="button"
              variant="ghost"
              className="text-muted-foreground"
              onClick={() =>
                void platform.reportIssue?.({
                  error: runtime.lastError ?? "",
                  title: runtimeFailureTitle(repair ? "repair" : "ensure"),
                })
              }
            >
              Report on GitHub
            </Button>
          ) : (
            <span />
          )}
          <div className="flex flex-col-reverse gap-2 sm:flex-row">
            {runDirect ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  runDirect()
                  runtime.closePrompt()
                }}
              >
                Run this story Direct
              </Button>
            ) : (
              <Button type="button" variant="outline" onClick={runtime.closePrompt}>
                Not now
              </Button>
            )}
            {linux || (unsupported && wsl) ? (
              <>
                {linux ? (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() =>
                      platform.openExternalLink?.("https://docs.docker.com/engine/install/")
                    }
                  >
                    <ExternalLinkIcon /> Docker
                  </Button>
                ) : null}
                <Button type="button" onClick={() => void runtime.refresh()}>
                  <RefreshCwIcon /> Check again
                </Button>
              </>
            ) : runtime.canInstall && !unsupported ? (
              <Button type="button" autoFocus onClick={() => start(runtime.install)}>
                {failed ? "Try again" : repair ? "Repair" : "Install in the background"}
              </Button>
            ) : null}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
