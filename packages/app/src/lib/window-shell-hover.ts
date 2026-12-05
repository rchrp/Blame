// When the window buttons of Windows and Linux slide in and out. The page
// sees no pointer over a drag area, so the buttons close on where the pointer
// is next seen, never on a leave event.
export const windowShellHeightPx = 48
export const windowShellDwellMs = 120
export const windowShellCloseMs = 250
const slackPx = 4

export function createWindowShellHover(onChange: (open: boolean) => void) {
  let open = false
  let opening: ReturnType<typeof setTimeout> | undefined
  let closing: ReturnType<typeof setTimeout> | undefined

  function cancel() {
    clearTimeout(opening)
    clearTimeout(closing)
    opening = closing = undefined
  }

  function show(next: boolean) {
    cancel()
    if (next === open) return
    open = next
    onChange(next)
  }

  return {
    // The top right corner, where a pointer thrown at the close button lands.
    enterCorner: () => show(true),
    // The rest of the top edge is crossed on the way elsewhere: it waits.
    enterEdge() {
      if (open || opening) return
      opening = setTimeout(() => show(true), windowShellDwellMs)
    },
    leaveEdge() {
      clearTimeout(opening)
      opening = undefined
    },
    pointerAt(y: number) {
      if (!open) return
      if (y <= windowShellHeightPx + slackPx) {
        clearTimeout(closing)
        closing = undefined
        return
      }
      closing ??= setTimeout(() => show(false), windowShellCloseMs)
    },
    open: () => show(true),
    close: () => show(false),
    dispose: cancel,
  }
}
