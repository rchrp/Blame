import assert from "node:assert/strict"
import test from "node:test"

import { nextPlaceholder } from "./steady-loading.ts"

test("a placeholder shows after a moment, then long enough to be seen", () => {
  const next = (loading: boolean, shownAt: number | undefined, now = 1_000) =>
    nextPlaceholder({ loading, now, shownAt })
  assert.equal(next(false, undefined), undefined)
  assert.deepEqual(next(true, undefined), { after: 200, shown: true })
  assert.equal(next(true, 900), undefined)
  assert.deepEqual(next(false, 900), { after: 400, shown: false })
  assert.deepEqual(next(false, 100), { after: 0, shown: false })
})
