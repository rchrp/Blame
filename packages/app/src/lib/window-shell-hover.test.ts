import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"

import {
  createWindowShellHover,
  windowShellCloseMs,
  windowShellDwellMs,
} from "./window-shell-hover.ts"

function shell(context: TestContext) {
  context.mock.timers.enable({ apis: ["setTimeout"] })
  const changes: boolean[] = []
  const hover = createWindowShellHover((open) => changes.push(open))
  return { changes, hover, wait: (ms: number) => context.mock.timers.tick(ms) }
}

test("the corner opens the buttons at once", (context) => {
  const { changes, hover } = shell(context)
  hover.enterCorner()
  assert.deepEqual(changes, [true])
})

test("the top edge opens only once the pointer stays", (context) => {
  const { changes, hover, wait } = shell(context)
  hover.enterEdge()
  wait(windowShellDwellMs - 1)
  hover.leaveEdge()
  wait(windowShellDwellMs)
  assert.deepEqual(changes, [])
  hover.enterEdge()
  wait(windowShellDwellMs)
  assert.deepEqual(changes, [true])
})

test("closes shortly after the pointer is seen below", (context) => {
  const { changes, hover, wait } = shell(context)
  hover.open()
  hover.pointerAt(200)
  wait(windowShellCloseMs - 1)
  assert.deepEqual(changes, [true])
  wait(1)
  assert.deepEqual(changes, [true, false])
})

test("stays open when the pointer comes back in time", (context) => {
  const { changes, hover, wait } = shell(context)
  hover.open()
  hover.pointerAt(200)
  hover.pointerAt(20)
  wait(windowShellCloseMs * 2)
  assert.deepEqual(changes, [true])
})

test("a moving pointer below does not put the close off", (context) => {
  const { changes, hover, wait } = shell(context)
  hover.open()
  hover.pointerAt(200)
  wait(windowShellCloseMs / 2)
  hover.pointerAt(240)
  wait(windowShellCloseMs / 2)
  assert.deepEqual(changes, [true, false])
})
