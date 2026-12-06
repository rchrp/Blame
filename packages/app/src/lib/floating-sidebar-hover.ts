// When a collapsed sidebar floats over the page. The edge asks for a short
// stay, the top left corner (where the window buttons were) opens at once.
// Once open the panel stays at least a moment, then closes a little after the
// pointer is seen well outside it. The page sees no pointer over a drag area
// and nothing once it left the window, so closing is decided on where the
// pointer is next seen and on an explicit leave.
export const floatingSidebarDwellMs = 90
export const floatingSidebarCloseMs = 320
export const floatingSidebarMinOpenMs = 700
// Where an open menu is asked about again.
export const floatingSidebarHoldRetryMs = 200
// How far right of the panel the pointer may drift without closing it.
export const floatingSidebarSlackPx = 24

export function createFloatingSidebarHover(input: {
  onChange: (open: boolean) => void
  // The panel's right edge, in the window's pixels.
  panelRight: () => number
  // True while something the panel opened (a menu) is still up.
  hold?: () => boolean
  now?: () => number
}) {
  const { onChange, panelRight, hold = () => false, now = Date.now } = input
  let open = false
  let openedAt = 0
  let opening: ReturnType<typeof setTimeout> | undefined
  let closing: ReturnType<typeof setTimeout> | undefined

  function cancelOpening() {
    clearTimeout(opening)
    opening = undefined
  }

  function cancelClosing() {
    clearTimeout(closing)
    closing = undefined
  }

  function show(next: boolean) {
    cancelOpening()
    cancelClosing()
    if (next === open) return
    open = next
    if (next) openedAt = now()
    onChange(next)
  }

  function scheduleClose() {
    if (closing) return
    const wait = Math.max(
      floatingSidebarCloseMs,
      floatingSidebarMinOpenMs - (now() - openedAt)
    )
    closing = setTimeout(function attempt() {
      if (hold()) {
        closing = setTimeout(attempt, floatingSidebarHoldRetryMs)
        return
      }
      show(false)
    }, wait)
  }

  return {
    enterCorner: () => show(true),
    // The edge is crossed on the way elsewhere: it waits.
    enterEdge() {
      if (open || opening) return
      opening = setTimeout(() => show(true), floatingSidebarDwellMs)
    },
    leaveEdge: cancelOpening,
    pointerAt(x: number) {
      if (!open) return
      if (x <= panelRight() + floatingSidebarSlackPx) cancelClosing()
      else scheduleClose()
    },
    // The pointer left the window.
    leaveWindow() {
      if (open) scheduleClose()
    },
    open: () => show(true),
    close: () => show(false),
    dispose() {
      cancelOpening()
      cancelClosing()
    },
  }
}
