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

// What the API answers and what is on screen, second after second. This
// computer's clock may be `ahead` of the API's, or behind.
class Screen {
  clock: SandboxClock | undefined
  shown: number[] = []
  ahead: number

  constructor(ahead = 0) {
    this.ahead = ahead
  }

  private now(second: number) {
    return at(second + this.ahead)
  }

  answer(
    second: number,
    activeSeconds: number,
    running = true,
    estimatedCostUsd = 0
  ) {
    return this.answerAt(
      second,
      second,
      activeSeconds,
      running,
      estimatedCostUsd
    )
  }

  /** An answer read later than it was observed. */
  answerAt(
    observed: number,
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
        observedAt: new Date(at(observed)).toISOString(),
      },
      running,
      this.now(second)
    )
    return this.show(second)
  }

  /** The same answer, read again later: its sandbox may have woken. */
  again(second: number, running: boolean) {
    const { activeSeconds, observedAt } = this.clock!.answer
    this.clock = nextSandboxClock(
      this.clock,
      {
        activeSeconds,
        estimatedCostUsd: 0,
        observedAt: new Date(observedAt).toISOString(),
      },
      running,
      this.now(second)
    )
    return this.show(second)
  }

  show(second: number) {
    const seconds = sandboxClockSeconds(this.clock!, this.now(second))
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
  // Closed for half an hour, of which the sandbox slept all but a minute.
  // Opened again, it shows before its first answer: not what it would have
  // been, which would then be held.
  assert.equal(screen.show(1_800), 115)
  assert.equal(screen.answer(1_800, 165), 165)
  assert.equal(screen.show(1_801), 166)
  screen.neverWentBack()
})

test("waking up never counts the time it slept", () => {
  const screen = new Screen()
  screen.answer(0, 754, false)
  assert.equal(screen.show(7_200), 754)
  // Awake two hours later, with the total from before it slept.
  assert.equal(screen.again(7_200, true), 754)
  assert.equal(screen.again(7_202, true), 756, "it runs from when it woke")
  assert.equal(screen.show(7_205), 759)
  assert.equal(screen.answer(7_206, 760), 760)
  screen.neverWentBack()
})

test("followed all along, it counts on from a total that is not renewed", () => {
  const screen = new Screen()
  screen.answer(0, 60)
  // The provider does not answer the API for five minutes: its sandbox is
  // still read as running every few seconds.
  for (let second = 2; second <= 300; second += 2) screen.again(second, true)
  assert.equal(screen.show(300), 360)
  assert.equal(screen.answer(302, 362), 362, "and there is nothing to catch up")
  screen.neverWentBack()
})

test("a total from long ago never makes the time run ahead", () => {
  const screen = new Screen()
  // First seen awake, with a total from two hours ago.
  assert.equal(screen.answerAt(0, 7_200, 754), 754)
  assert.equal(screen.show(7_201), 755, "counted from now only")
  assert.equal(screen.answer(7_202, 800), 800, "then what it really is")
  assert.equal(screen.show(7_203), 801)
  screen.neverWentBack()
})

test("a clock ahead of the API's, or behind, adds nothing and holds nothing back", () => {
  for (const ahead of [300, 40, 3, -3, -40, -300]) {
    const screen = new Screen(ahead)
    assert.equal(screen.answer(0, 120), 120)
    for (let second = 1; second <= 20; second += 1) {
      assert.equal(screen.show(second), 120 + second, `${ahead}, ${second}`)
      if (second % 2 === 0) screen.answer(second, 120 + second)
    }
    // Its drawer closed, then opened again.
    assert.equal(screen.answer(600, 720), 720, `${ahead}`)
    assert.equal(screen.show(603), 723)
    // An older API, whose total leaves this run out.
    const older = new Screen(ahead)
    for (let second = 0; second <= 20; second += 2) older.answer(second, 0)
    assert.equal(older.show(21), 21, `${ahead}`)
    screen.neverWentBack()
    older.neverWentBack()
  }
})

test("the time since a total counts, as soon as a fresher one tells the clocks apart", () => {
  for (const ahead of [300, 0, -300]) {
    const screen = new Screen(ahead)
    screen.answer(0, 60)
    // Counted two seconds before it was read: it is not two seconds late.
    assert.equal(screen.answerAt(4, 6, 64), 66, `${ahead}`)
    assert.equal(screen.answerAt(6, 8, 66), 68, `${ahead}`)
    assert.equal(screen.show(9), 69)
  }
})

test("a clock set while its time shows is learned again", () => {
  for (const change of [300, 12, -12, -300]) {
    const screen = new Screen()
    for (let second = 0; second <= 10; second += 2)
      screen.answer(second, 60 + second)
    screen.ahead = change
    for (let second = 12; second <= 40; second += 2)
      screen.answer(second, 60 + second)
    const extra = screen.show(41) - 101
    // At most what was followed when it was set, and never twice.
    assert.ok(extra >= 0 && extra <= 15, `${change}: ${extra}`)
    for (let second = 42; second <= 80; second += 2)
      screen.answer(second, 60 + second)
    assert.equal(screen.show(81), 141, `${change}`)
    screen.neverWentBack()
  }
})

test("a silent API stops the time rather than let it be guessed", () => {
  const screen = new Screen()
  screen.answer(0, 10)
  assert.equal(screen.show(15), 25)
  assert.equal(screen.show(600), 25, "it may have slept meanwhile")
  assert.equal(screen.answer(601, 611), 611, "it had not")
  assert.equal(screen.show(603), 613)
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
      true,
      at(3)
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
