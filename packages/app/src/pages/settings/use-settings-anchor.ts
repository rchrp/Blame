import * as React from "react"

import type { SettingsItemId, SettingsSectionId } from "./settings-section"

const highlight = [
  "outline-2",
  "outline-offset-4",
  "outline-primary/50",
  "rounded-md",
]

/**
 * Opens a section on one of its settings: scrolls the row (or group) whose
 * `data-setting-id` is `item` into view and marks it for a moment. Rows that
 * appear after a load are waited for, briefly; without an item the section
 * opens at its top.
 */
export function useSettingsAnchor(
  scroller: React.RefObject<HTMLElement | null>,
  section: SettingsSectionId,
  item: SettingsItemId | undefined
) {
  React.useEffect(() => {
    const container = scroller.current
    if (!container) return
    container.scrollTo({ top: 0 })
    if (!item) return
    let frame = 0
    let unmark: number | undefined
    const started = performance.now()
    const find = () => {
      const target = container.querySelector<HTMLElement>(
        `[data-setting-id="${CSS.escape(item)}"]`
      )
      if (!target) {
        if (performance.now() - started < 1500)
          frame = requestAnimationFrame(find)
        return
      }
      target.scrollIntoView({ block: "start", behavior: "smooth" })
      target.classList.add(...highlight)
      unmark = window.setTimeout(
        () => target.classList.remove(...highlight),
        1600
      )
    }
    frame = requestAnimationFrame(find)
    return () => {
      cancelAnimationFrame(frame)
      if (unmark) window.clearTimeout(unmark)
    }
  }, [item, scroller, section])
}
