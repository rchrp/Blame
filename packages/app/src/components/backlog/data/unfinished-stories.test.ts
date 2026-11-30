import assert from "node:assert/strict"
import test from "node:test"

import { unfinishedStories } from "./unfinished-stories.ts"

test("a story waits for what is not done, a deleted story named by its id alone", () => {
  const story = (id: string, status: string, storyNumber: number) =>
    ({ id, status, storyNumber, title: id, startsAfter: [] }) as never
  const stories = [
    story("merged", "done", 1),
    story("working", "in-progress", 2),
    story("rejected", "discarded", 3),
  ]
  assert.deepEqual(unfinishedStories({ startsAfter: null }, stories), [])
  assert.deepEqual(unfinishedStories({ startsAfter: ["merged"] }, stories), [])
  assert.deepEqual(
    unfinishedStories(
      { startsAfter: ["merged", "working", "rejected", "deleted"] },
      stories
    ),
    [
      { id: "working", status: "in-progress", storyNumber: 2, title: "working" },
      {
        id: "rejected",
        status: "discarded",
        storyNumber: 3,
        title: "rejected",
      },
      { id: "deleted" },
    ]
  )
})
