import * as React from "react"
import { createPortal } from "react-dom"

import { WindowControls } from "@/components/layout/site-header"
import { useSidebar } from "@/components/ui/sidebar"
import { usePlatform } from "@/context/platform"
import { createWindowShellHover } from "@/lib/window-shell-hover"

// The window buttons of Windows and Linux, hidden above the page until the
// pointer reaches the top edge. They live on the body, over dialogs and
// drawers: the window can always be closed.
export function WindowShell({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const platform = usePlatform()
  const { isMobile, state } = useSidebar()
  const [hover] = React.useState(() => createWindowShellHover(onOpenChange))

  React.useEffect(() => hover.dispose, [hover])

  React.useEffect(() => {
    if (!open) return
    const move = (event: MouseEvent) => hover.pointerAt(event.clientY)
    window.addEventListener("mousemove", move)
    window.addEventListener("blur", hover.close)
    return () => {
      window.removeEventListener("mousemove", move)
      window.removeEventListener("blur", hover.close)
    }
  }, [hover, open])

  if (!platform.windowControls || platform.platform === "darwin") return null

  return createPortal(
    <div
      data-window-shell
      data-open={open}
      // The sidebar keeps its own drag area and project selector.
      data-beside-sidebar={!isMobile && state === "expanded"}
      // A click here is not a click outside the open dialog.
      onPointerDown={(event) => event.stopPropagation()}
    >
      {open ? (
        <div data-window-shell-drag />
      ) : (
        <>
          <div
            data-window-shell-trigger="edge"
            onMouseEnter={hover.enterEdge}
            onMouseLeave={hover.leaveEdge}
          />
          <div
            data-window-shell-trigger="corner"
            onMouseEnter={hover.enterCorner}
          />
        </>
      )}
      <div
        data-window-shell-controls
        // A click leaves the focus where it was; the keyboard still reaches.
        onMouseDown={(event) => event.preventDefault()}
        onFocus={hover.open}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) hover.close()
        }}
      >
        <WindowControls caption />
      </div>
    </div>,
    document.body
  )
}
