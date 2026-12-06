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
// A slide takes 200 ms: the buttons follow it for that long at least, and stop
// at the latest after the other.
const buttonsFollowMinMs = 260
const buttonsFollowMaxMs = 700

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

  // The window's buttons live in the sidebar's top row, and move with it:
  // each frame they take the panel's place, so they slide in and out with it
  // (macOS buttons cannot be animated from CSS). Shown while the sidebar is
  // beside the page or floating over it, hidden once it is gone.
  React.useLayoutEffect(() => {
    if (platform.platform !== "darwin" || !controls?.setButtonsVisible) return
    const target = !enabled || open
    const panel = document.querySelector<HTMLElement>(container)
    const row = panel?.querySelector<HTMLElement>("[data-window-buttons-row]")
    if (!panel || !row || !controls.setButtonsOffset) {
      controls.setButtonsVisible(target)
      return
    }
    const place = () => {
      const left = Math.min(0, Math.round(panel.getBoundingClientRect().left))
      const top = Math.round(parseFloat(getComputedStyle(row).paddingTop) || 0)
      controls.setButtonsOffset?.(left, top)
      return left
    }
    const start = performance.now()
    let frame = 0
    let still = 0
    place()
    if (target) controls.setButtonsVisible(true)
    const tick = () => {
      const left = place()
      const arrived = target ? left >= 0 : left <= 1 - panel.offsetWidth
      still = arrived ? still + 1 : 0
      const elapsed = performance.now() - start
      // The row's own padding moves for as long as the slide does.
      if (
        (still >= 2 && elapsed >= buttonsFollowMinMs) ||
        elapsed > buttonsFollowMaxMs
      ) {
        if (!target) controls.setButtonsVisible?.(false)
        return
      }
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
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
