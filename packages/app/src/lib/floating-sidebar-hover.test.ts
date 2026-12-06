import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"

import {
  createFloatingSidebarHover,
  floatingSidebarCloseMs,
  floatingSidebarDwellMs,
  floatingSidebarHoldRetryMs,
  floatingSidebarMinOpenMs,
  floatingSidebarSlackPx,
} from "./floating-sidebar-hover.ts"

const panelRight = 288

function sidebar(context: TestContext, held = { value: false }) {
  context.mock.timers.enable({ apis: ["setTimeout"] })
  let clock = 0
  const changes: boolean[] = []
  const hover = createFloatingSidebarHover({
    onChange: (open) => changes.push(open),
    panelRight: () => panelRight,
    hold: () => held.value,
    now: () => clock,
  })
  return {
    changes,
    held,
    hover,
    wait(ms: number) {
      clock += ms
      context.mock.timers.tick(ms)
    },
  }
}

test("the corner opens the panel at once", (context) => {
  const { changes, hover } = sidebar(context)
  hover.enterCorner()
  assert.deepEqual(changes, [true])
})

test("the edge opens only once the pointer stays", (context) => {
  const { changes, hover, wait } = sidebar(context)
  hover.enterEdge()
  wait(floatingSidebarDwellMs - 1)
  hover.leaveEdge()
  wait(floatingSidebarDwellMs)
  assert.deepEqual(changes, [])
  hover.enterEdge()
  wait(floatingSidebarDwellMs)
  assert.deepEqual(changes, [true])
})

test("drifting just right of the panel keeps it open", (context) => {
  const { changes, hover, wait } = sidebar(context)
  hover.open()
  wait(floatingSidebarMinOpenMs)
  hover.pointerAt(panelRight + floatingSidebarSlackPx)
  wait(floatingSidebarCloseMs * 3)
  assert.deepEqual(changes, [true])
})

test("closes a moment after the pointer is seen well outside", (context) => {
  const { changes, hover, wait } = sidebar(context)
  hover.open()
  wait(floatingSidebarMinOpenMs)
  hover.pointerAt(panelRight + floatingSidebarSlackPx + 1)
  wait(floatingSidebarCloseMs - 1)
  assert.deepEqual(changes, [true])
  wait(1)
  assert.deepEqual(changes, [true, false])
})

test("coming back before the end keeps it open", (context) => {
  const { changes, hover, wait } = sidebar(context)
  hover.open()
  wait(floatingSidebarMinOpenMs)
  hover.pointerAt(600)
  wait(floatingSidebarCloseMs - 1)
  hover.pointerAt(100)
  wait(floatingSidebarCloseMs * 2)
  assert.deepEqual(changes, [true])
})

test("stays open for a minimum time even if the pointer leaves at once", (context) => {
  const { changes, hover, wait } = sidebar(context)
  hover.open()
  hover.pointerAt(600)
  wait(floatingSidebarMinOpenMs - 1)
  assert.deepEqual(changes, [true])
  wait(1)
  assert.deepEqual(changes, [true, false])
})

test("an open menu holds the panel until it is gone", (context) => {
  const { changes, held, hover, wait } = sidebar(context)
  held.value = true
  hover.open()
  wait(floatingSidebarMinOpenMs)
  hover.pointerAt(600)
  wait(floatingSidebarCloseMs + floatingSidebarHoldRetryMs * 3)
  assert.deepEqual(changes, [true])
  held.value = false
  wait(floatingSidebarHoldRetryMs)
  assert.deepEqual(changes, [true, false])
})

test("leaving the window closes it like leaving the panel", (context) => {
  const { changes, hover, wait } = sidebar(context)
  hover.open()
  wait(floatingSidebarMinOpenMs)
  hover.leaveWindow()
  wait(floatingSidebarCloseMs)
  assert.deepEqual(changes, [true, false])
})

test("a pending open is dropped when the panel closes", (context) => {
  const { changes, hover, wait } = sidebar(context)
  hover.enterEdge()
  hover.close()
  wait(floatingSidebarDwellMs * 2)
  assert.deepEqual(changes, [])
})
