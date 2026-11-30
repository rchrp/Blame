import * as React from "react"

import { nextPlaceholder } from "@/lib/steady-loading"

/**
 * Whether to show a placeholder: while it loads, but never as a flash. It
 * may still show for a moment once it is loaded.
 */
export function useSteadyLoading(loading: boolean) {
  const [shownAt, setShownAt] = React.useState<number>()
  React.useEffect(() => {
    const next = nextPlaceholder({ loading, now: Date.now(), shownAt })
    if (!next) return
    const timer = window.setTimeout(
      () => setShownAt(next.shown ? Date.now() : undefined),
      next.after
    )
    return () => window.clearTimeout(timer)
  }, [loading, shownAt])
  return shownAt !== undefined
}
