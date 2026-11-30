import assert from "node:assert/strict"
import test from "node:test"

import {
  chosenRunConfiguration,
  createKeptStoryTitles,
  type KeptStoryTitle,
} from "./kept-story-titles.ts"

const now = Date.now()
const asked: KeptStoryTitle = {
  askedAt: now,
  configurations: ["web", "desktop"],
  projectId: "p",
  request: "3:abc",
}
const generated = { title: "Fix the login", runConfigurationId: "desktop" }

function device(refuses = false) {
  const values = new Map<string, string>()
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem(key: string, value: string) {
      if (refuses) throw new Error("QuotaExceededError")
      values.set(key, value)
    },
  }
}

test("what was asked for a story outlives its window, until it is saved", () => {
  const storage = device()
  const before = createKeptStoryTitles(() => storage)
  before.set("one", asked)
  before.set("two", { ...asked, projectId: "another" })
  before.update("one", { tried: true })
  before.update("one", { generated })
  before.update("gone", { generated })

  const after = createKeptStoryTitles(() => storage)
  assert.deepEqual(after.get("one"), { ...asked, generated, tried: true })
  assert.deepEqual(
    after.entries().map(([id]) => id),
    ["one", "two"]
  )
  after.forget("one")
  assert.equal(before.get("one"), undefined)
  assert.equal(before.get("two")?.projectId, "another")
})

test("it is kept as long as the window when the device cannot, and let go after a month", () => {
  const titles = createKeptStoryTitles(() => device(true))
  titles.set("one", asked)
  titles.update("one", { generated })
  assert.deepEqual(titles.get("one"), { ...asked, generated })

  const storage = device()
  const month = createKeptStoryTitles(() => storage)
  month.set("old", { ...asked, askedAt: now - 31 * 24 * 60 * 60 * 1000 })
  month.set("new", asked)
  assert.deepEqual(
    month.entries().map(([id]) => id),
    ["new"]
  )
})

test("what is not a title that was asked for is left out", () => {
  const storage = device()
  const titles = createKeptStoryTitles(() => storage)
  for (const value of ["{", "null", "[]", '"text"', '{"one":null,"two":3}']) {
    storage.values.set("blame.queued-story-titles.v1", value)
    assert.deepEqual(titles.entries(), [], value)
  }
  titles.set("one", asked)
  const [key] = storage.values.keys()
  storage.values.set(
    key!,
    JSON.stringify({ one: asked, two: { ...asked, generated: {} } })
  )
  assert.deepEqual(
    titles.entries().map(([id]) => id),
    ["one"]
  )
})

test("a preview's preparation waits for the run configuration being chosen, no longer than it takes", async () => {
  const titles = createKeptStoryTitles(() => device(true))
  assert.equal(await chosenRunConfiguration(titles, "one"), undefined)

  titles.set("one", asked)
  const settled: unknown[] = []
  const choosing = chosenRunConfiguration(titles, "one").then((value) => {
    settled.push(value)
    return value
  })
  // Another story's, or a start seen: not what it waits for.
  titles.set("two", { ...asked, generated })
  titles.update("one", { tried: true })
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.deepEqual(settled, [])
  titles.update("one", { generated })
  // Saved at once, before anything reads it: what was chosen still counts.
  titles.forget("one")
  assert.equal(await choosing, "desktop")

  assert.equal(await chosenRunConfiguration(titles, "two"), "desktop")
  titles.update("two", { generated: { title: "Fix the login" } })
  assert.equal(await chosenRunConfiguration(titles, "two"), null, "none fits")

  // It could not be written, or takes too long: nothing waits for it.
  titles.set("three", asked)
  const failed = chosenRunConfiguration(titles, "three")
  titles.forget("three")
  assert.equal(await failed, undefined)
  titles.set("four", asked)
  const started = Date.now()
  assert.equal(
    await chosenRunConfiguration(titles, "four", now + 29_950),
    undefined
  )
  assert.ok(Date.now() - started < 1_000)
})
