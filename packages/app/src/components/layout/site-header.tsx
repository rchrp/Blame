import * as React from "react"
import { CopyIcon, MinusIcon, SquareIcon, XIcon } from "lucide-react"

import { usePlatform, type WindowControlsClient } from "@/context/platform"
import { Button } from "@/components/ui/button"
import { SidebarTrigger } from "@/components/ui/sidebar"
import { cn } from "@/lib/utils"
import { ProjectRunnerButton } from "@/components/backlog/board/project-runner-button"

const captionButton = "h-12 w-12 rounded-none"

export function SiteHeader({ title }: { title: React.ReactNode }) {
  return (
    <header className="app-page-header-fade pointer-events-none absolute inset-x-0 top-0 z-20">
      <div
        data-window-drag
        className="pointer-events-auto relative flex h-(--header-height) items-center gap-2 transition-[width,height] ease-linear group-has-data-[collapsible=icon]/sidebar-wrapper:h-(--header-height)"
      >
        {/* The runner keeps as much room on its right as above it. */}
        <div
          data-window-header-row
          className="flex min-w-0 flex-1 items-center gap-3 pr-[calc((var(--header-height)-2.375rem)/2)] pl-4 lg:gap-4 lg:pl-6"
        >
          <SidebarTrigger className="-ml-1 size-8 rounded-lg border border-foreground/8 bg-popover/75 text-muted-foreground hover:border-foreground/12 hover:text-foreground" />
          <h1 className="min-w-0 flex-1 truncate text-sm font-semibold">
            {title}
          </h1>
          <div className="ml-auto shrink-0">
            <ProjectRunnerButton />
          </div>
        </div>
      </div>
    </header>
  )
}

// The buttons the page draws. macOS has its own, over the page.
export function WindowControls({
  className,
  caption = false,
  showMaximize = true,
}: {
  className?: string
  // Full-height buttons that reach the window's corner.
  caption?: boolean
  showMaximize?: boolean
}) {
  const platform = usePlatform()

  if (!platform.windowControls || platform.platform === "darwin") return null

  return (
    <WindowControlsButtons
      className={className}
      caption={caption}
      controls={platform.windowControls}
      showMaximize={showMaximize}
    />
  )
}

function WindowControlsButtons({
  className,
  caption,
  controls,
  showMaximize,
}: {
  className?: string
  caption: boolean
  controls: WindowControlsClient
  showMaximize: boolean
}) {
  const [maximized, setMaximized] = React.useState(false)

  React.useEffect(() => {
    let mounted = true
    void controls.isMaximized().then((value) => {
      if (mounted) setMaximized(value)
    })
    const removeListener = controls.onMaximized(setMaximized)
    return () => {
      mounted = false
      removeListener()
    }
  }, [controls])

  return (
    <div className={cn("flex items-center", !caption && "gap-1", className)}>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className={cn(caption && captionButton)}
        title="Minimize"
        aria-label="Minimize"
        onClick={() => void controls.minimize()}
      >
        <MinusIcon />
      </Button>
      {showMaximize ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className={cn(caption && captionButton)}
          title={maximized ? "Restore" : "Maximize"}
          aria-label={maximized ? "Restore" : "Maximize"}
          onClick={() => void controls.toggleMaximize()}
        >
          {maximized ? <CopyIcon /> : <SquareIcon />}
        </Button>
      ) : null}
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className={cn(
          caption && captionButton,
          caption && "hover:bg-[#c42b1c] hover:text-white dark:hover:bg-[#c42b1c]"
        )}
        title="Close"
        aria-label="Close"
        // Never hand the bridge the click event: it cannot be copied across,
        // and the call throws before it reaches the window.
        onClick={() => controls.close()}
      >
        <XIcon />
      </Button>
    </div>
  )
}
