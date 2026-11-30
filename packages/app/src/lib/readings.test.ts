import assert from "node:assert/strict"
import test from "node:test"
import { setTimeout as delay } from "node:timers/promises"

import { Readings } from "./readings.ts"

test("a failed read is told, tried again, and gone once it works", async () => {
  const readings = new Readings<string>([5])
  const seen: string[] = []
  readings.subscribe(() => seen.push(readings.get("a").status))
  let failures = 3
  const stop = readings.watch("a", async () => {
    if (failures-- > 0) throw new TypeError("Failed to fetch")
    return "setup"
  })
  assert.deepEqual(readings.get("a"), { status: "loading" })
  while (readings.get("a").status !== "read") await delay(2)
  assert.deepEqual(readings.get("a"), { status: "read", value: "setup" })
  assert.deepEqual(seen, ["failed", "read"], "told once, not at each try")
  stop()
})

test("what was read stays while it is read again, even when that fails", async () => {
  const readings = new Readings<string>([5])
  const answers: Array<string | Error> = ["first", new Error("down"), "second"]
  const load = async () => {
    const answer = answers.shift()!
    if (answer instanceof Error) throw answer
    return answer
  }
  const stop = readings.watch("a", load)
  const seen: unknown[] = []
  readings.subscribe(() => seen.push(readings.get("a")))
  await delay(1)
  readings.refresh("a")
  while (seen.length < 2) await delay(2)
  assert.deepEqual(seen, [
    { status: "read", value: "first" },
    { status: "read", value: "second" },
  ])
  stop()
})

test("several at once read it once, and no one left stops the tries", async () => {
  const readings = new Readings<string>([5])
  let reads = 0
  const load = async () => {
    reads += 1
    throw new Error("down")
  }
  const stops = [1, 2, 3].map(() => readings.watch("a", load))
  assert.equal(reads, 1)
  for (const stop of stops) {
    stop()
    stop()
  }
  await delay(30)
  assert.equal(reads, 1)
})

test("a change during a read is read after it", async () => {
  const readings = new Readings<number>()
  let value = 1
  let release = () => {}
  const stop = readings.watch("a", () => {
    const read = value
    return new Promise((resolve) => {
      release = () => resolve(read)
    })
  })
  value = 2
  readings.refresh("a")
  release()
  await delay(1)
  release()
  await delay(1)
  assert.deepEqual(readings.get("a"), { status: "read", value: 2 })
  stop()
})
