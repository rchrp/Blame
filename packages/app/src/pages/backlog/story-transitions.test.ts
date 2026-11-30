import assert from "node:assert/strict"
import test from "node:test"

import { storiesInTransition, storyMove, storyTransitionKind, withStoryMove, withStoryTransition } from "./story-transitions.ts"

test("runs one action per story at a time", async () => {
  let release: () => void = () => undefined
  const first = withStoryTransition("s1", () => new Promise<string>((resolve) => { release = () => resolve("first") }))
  assert.equal(storiesInTransition().has("s1"), true)
  assert.equal(await withStoryTransition("s1", async () => "second"), undefined)
  assert.equal(await withStoryTransition("s2", async () => "other story"), "other story")
  release()
  assert.equal(await first, "first")
  assert.equal(storiesInTransition().has("s1"), false)
})

test("names a merge while it runs", async () => {
  let release: () => void = () => undefined
  const merge = withStoryTransition("s4", () => new Promise<void>((resolve) => { release = resolve }), "merge")
  assert.equal(storyTransitionKind("s4"), "merge")
  assert.equal(await withStoryTransition("s4", async () => "second merge", "merge"), undefined)
  release()
  await merge
  assert.equal(storyTransitionKind("s4"), undefined)
})

test("frees the story when the action fails", async () => {
  await assert.rejects(withStoryTransition("s3", async () => { throw new Error("boom") }))
  assert.equal(storiesInTransition().has("s3"), false)
})

test("shows what the person asked for until it is done, once for two clicks", async () => {
  let calls = 0
  let release: (value: string) => void = () => undefined
  const queue = () => {
    calls += 1
    return new Promise<string>((resolve) => { release = resolve })
  }
  const first = withStoryMove("m1", "queue", queue)
  const second = withStoryMove("m1", "queue", queue)
  assert.equal(storyMove("m1"), "queue")
  assert.equal(storyMove("m2"), undefined)
  // It holds nothing back: the story is not in a transition.
  assert.equal(storiesInTransition().has("m1"), false)
  release("queued")
  assert.deepEqual(await Promise.all([first, second]), ["queued", "queued"])
  assert.equal(calls, 1)
  assert.equal(storyMove("m1"), undefined)
})

test("a newer move replaces the one shown, and a failed one goes", async () => {
  let release: () => void = () => undefined
  const first = withStoryMove("m3", "queue", () => new Promise<void>((resolve) => { release = resolve }))
  const second = withStoryMove("m3", "discard", async () => { throw new Error("refused") })
  assert.equal(storyMove("m3"), "discard")
  await assert.rejects(second, /refused/)
  assert.equal(storyMove("m3"), undefined)
  release()
  await first
  assert.equal(storyMove("m3"), undefined)
})
