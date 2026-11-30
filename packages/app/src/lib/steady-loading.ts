// When a placeholder shows: not for a wait too short to notice, and then
// long enough to be seen, rather than a flash.

const showAfterMs = 200
const showForMs = 500

/** The placeholder's next change, if it has one. */
export function nextPlaceholder(input: {
  loading: boolean
  shownAt: number | undefined
  now: number
}): { after: number; shown: boolean } | undefined {
  const { loading, now, shownAt } = input
  if (loading === (shownAt !== undefined)) return undefined
  if (shownAt === undefined) return { after: showAfterMs, shown: true }
  return { after: Math.max(0, shownAt + showForMs - now), shown: false }
}
