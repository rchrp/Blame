import * as React from "react"
import { createPortal } from "react-dom"

import { useSidebar } from "@/components/ui/sidebar"
import { usePlatform } from "@/context/platform"
import { createFloatingSidebarHover } from "@/lib/floating-sidebar-hover"

const container = '[data-slot="sidebar-container"]'

// A menu the panel opened: its focus is outside the panel, which stays.
function menuIsUp() {
  return document.querySelector(`${container} [aria-expanded="true"]`) !== null
}
// The panel is mostly in place by then: the window buttons appear on it.
const buttonsAppearMs = 140

// macOS: with the sidebar collapsed, the window's buttons are hidden and the
// sidebar floats over the page when the pointer reaches the left edge (or the
// corner where the buttons were). The buttons show again on the floating
// panel. The panel itself is the sidebar: this draws the triggers and decides
// when it opens and closes.
export function FloatingSidebar({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const platform = usePlatform()
  const { isMobile, state } = useSidebar()
  const controls = platform.windowControls
  const enabled =
    platform.platform === "darwin" &&
    Boolean(controls?.setButtonsVisible) &&
    !isMobile &&
    state === "collapsed"

  const [hover] = React.useState(() =>
    createFloatingSidebarHover({
      onChange: onOpenChange,
      panelRight: () =>
        document.querySelector<HTMLElement>(container)?.offsetWidth ?? 288,
      // A menu opened from the panel sits outside it.
      hold: menuIsUp,
    })
  )

  React.useEffect(() => hover.dispose, [hover])

  // Expanding the sidebar, or leaving the desktop layout, ends the float.
  React.useEffect(() => {
    if (!enabled) hover.close()
  }, [enabled, hover])

  React.useEffect(() => {
    if (!open) return
    const move = (event: MouseEvent) => hover.pointerAt(event.clientX)
    const leave = () => hover.leaveWindow()
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) hover.close()
    }
    window.addEventListener("mousemove", move)
    window.addEventListener("blur", hover.close)
    window.addEventListener("keydown", escape)
    document.documentElement.addEventListener("mouseleave", leave)
    return () => {
      window.removeEventListener("mousemove", move)
      window.removeEventListener("blur", hover.close)
      window.removeEventListener("keydown", escape)
      document.documentElement.removeEventListener("mouseleave", leave)
    }
  }, [hover, open])

  // Tabbing into the collapsed sidebar brings it out. A focus a click or a
  // dialog gives back is not a request to open it.
  React.useEffect(() => {
    if (!enabled) return
    const focusIn = (event: FocusEvent) => {
      const target = event.target
      if (
        target instanceof Element &&
        target.closest(container) &&
        target.matches(":focus-visible")
      ) {
        hover.open()
      }
    }
    const focusOut = (event: FocusEvent) => {
      const next = event.relatedTarget
      const from = event.target
      if (
        from instanceof Element &&
        from.closest(container) &&
        !(next instanceof Element && next.closest(container)) &&
        !menuIsUp()
      ) {
        hover.close()
      }
    }
    document.addEventListener("focusin", focusIn)
    document.addEventListener("focusout", focusOut)
    return () => {
      document.removeEventListener("focusin", focusIn)
      document.removeEventListener("focusout", focusOut)
    }
  }, [enabled, hover])

  // The window's buttons live in the sidebar's top row: in view whenever that
  // row is. Hidden at once on the way out, shown once the panel has arrived.
  React.useLayoutEffect(() => {
    if (platform.platform !== "darwin" || !controls?.setButtonsVisible) return
    if (!enabled || !open) {
      controls.setButtonsVisible(!enabled)
      return
    }
    const timer = setTimeout(
      () => controls.setButtonsVisible?.(true),
      buttonsAppearMs
    )
    return () => clearTimeout(timer)
  }, [controls, enabled, open, platform.platform])

  React.useEffect(
    () => () => {
      if (platform.platform === "darwin") controls?.setButtonsVisible?.(true)
    },
    [controls, platform.platform]
  )

  if (!enabled) return null

  return createPortal(
    <div
      data-floating-sidebar-triggers
      // A click here is not a click outside an open dialog.
      onPointerDown={(event) => event.stopPropagation()}
    >
      {open ? null : (
        <>
          <div
            data-floating-sidebar-trigger="edge"
            onMouseEnter={hover.enterEdge}
            onMouseLeave={hover.leaveEdge}
          />
          <div
            data-floating-sidebar-trigger="corner"
            onMouseEnter={hover.enterCorner}
          />
        </>
      )}
    </div>,
    document.body
  )
}
