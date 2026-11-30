import assert from "node:assert/strict"
import test from "node:test"

import {
  formatSandboxCost,
  formatSandboxTime,
  nextSandboxClock,
  sandboxClockSeconds,
  type SandboxClock,
} from "./sandbox-clock.ts"

const start = Date.parse("2026-11-30T10:00:00.000Z")
const at = (seconds: number) => start + seconds * 1000

// What the API answers and what is on screen, second after second.
class Screen {
  clock: SandboxClock | undefined
  shown: number[] = []

  answer(
    second: number,
    activeSeconds: number,
    running = true,
    estimatedCostUsd = 0
  ) {
    this.clock = nextSandboxClock(
      this.clock,
      {
        activeSeconds,
        estimatedCostUsd,
        observedAt: new Date(at(second)).toISOString(),
      },
      running
    )
    return this.show(second)
  }

  show(second: number) {
    const seconds = sandboxClockSeconds(this.clock!, at(second))
    this.clock = { ...this.clock!, shown: seconds }
    this.shown.push(seconds)
    return seconds
  }

  neverWentBack() {
    for (const [index, seconds] of this.shown.entries())
      assert.ok(
        index === 0 || seconds >= this.shown[index - 1]!,
        `${this.shown}`
      )
  }
}

test("shows the API's total, and the time since it was read while it runs", () => {
  const screen = new Screen()
  assert.equal(screen.answer(0, 120), 120)
  assert.equal(screen.show(1), 121)
  assert.equal(screen.answer(2, 122), 122)
  assert.equal(screen.show(10), 130)
  assert.equal(screen.answer(10, 130, false), 130)
  assert.equal(screen.show(60), 130, "asleep, it stops")
  assert.equal(screen.answer(70, 130), 130)
  assert.equal(screen.show(75), 135, "awake again, it goes on from there")
  screen.neverWentBack()
})

test("the total holds when the drawer closes and opens again", () => {
  const screen = new Screen()
  screen.answer(0, 100)
  assert.equal(screen.show(5), 105)
  // Closed for half an hour, of which the sandbox slept all but a minute:
  // what it would have been is never shown.
  assert.equal(screen.answer(1_800, 165), 165)
  assert.equal(screen.show(1_801), 166)
  screen.neverWentBack()
})

test("the app opened again starts from the API's total, not from zero", () => {
  const restarted = new Screen()
  assert.equal(restarted.answer(3_600, 3_725), 3_725)
  assert.equal(restarted.show(3_605), 3_730)
})

test("an answer a little behind holds the time, and is never added to", () => {
  const screen = new Screen()
  screen.answer(0, 60)
  assert.equal(screen.show(5), 65)
  // This computer's clock was ahead: the real total is lower.
  for (const second of [6, 8, 10]) screen.answer(second, 57 + second)
  assert.equal(screen.show(10), 67)
  assert.equal(screen.clock?.seconds, 67, "the API's own total, once")
  // An older answer that comes late changes nothing.
  const { clock } = screen
  screen.answer(9, 66)
  assert.equal(screen.clock?.seconds, clock?.seconds)
  screen.neverWentBack()
})

test("an API that leaves the current run out still counts on", () => {
  const screen = new Screen()
  // It answers 0 while the sandbox runs, read now each time.
  for (let second = 0; second <= 60; second += 2) screen.answer(second, 0)
  assert.equal(screen.show(60), 60)
  // Closed and opened again: not from zero.
  assert.equal(screen.answer(90, 0), 90)
  assert.equal(screen.clock?.leavesOutRun, true)
  // Asleep, it tells the run's real length; awake again, zero once more.
  assert.equal(screen.answer(100, 102, false), 102)
  assert.equal(screen.answer(200, 0), 102)
  assert.equal(screen.answer(204, 0), 106)
  // Updated meanwhile: its total, which now moves, is the one that counts.
  assert.equal(screen.answer(206, 108), 108)
  assert.equal(screen.clock?.leavesOutRun, false)
  assert.equal(screen.answer(300, 150), 150)
  screen.neverWentBack()
})

test("the same answer read twice is not an older API's", () => {
  const screen = new Screen()
  screen.answer(0, 40)
  screen.answer(0, 40)
  assert.equal(screen.clock?.leavesOutRun, false)
  assert.equal(screen.show(3), 43)
  // An answer with no date says nothing.
  const { clock } = screen
  assert.equal(
    nextSandboxClock(
      clock,
      { activeSeconds: 0, estimatedCostUsd: 0, observedAt: "" },
      true
    ),
    clock
  )
})

test("time and cost are rounded to what is worth reading", () => {
  assert.deepEqual([0, 42, 60, 725, 3_600, 7_505].map(formatSandboxTime), [
    "0s",
    "42s",
    "1m 00s",
    "12m 05s",
    "1h 00m",
    "2h 05m",
  ])
  assert.deepEqual(
    [0, Number.NaN, 0.000001, 0.0099, 0.01, 1.236].map(formatSandboxCost),
    [undefined, undefined, "<$0.01", "<$0.01", "$0.01", "$1.24"]
  )
  const screen = new Screen()
  screen.answer(0, 1, true, 0.12)
  screen.answer(5, 6, true, 0.000001)
  assert.equal(screen.clock?.costUsd, 0.12)
})
