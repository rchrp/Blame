import assert from "node:assert/strict"
import test from "node:test"

import type { StoryPlace } from "../../components/backlog/lifecycle/story-place.ts"
import {
  lateTitleUpdate,
  queuedStoryNeedsTitle,
  startWasTried,
  titleStillNames,
} from "./queued-story-title.ts"

const configurations = [{ id: "web" }, { id: "api" }]
const generated = { title: "Fix the login", runConfigurationId: "web" }
const queued = { status: "ready", title: "Untitled user story" } as const

test("only a story with no title or no known run configuration asks for one", () => {
  assert.equal(queuedStoryNeedsTitle({ title: " " }, []), true)
  assert.equal(
    queuedStoryNeedsTitle({ title: "untitled USER story" }, []),
    true
  )
  assert.equal(queuedStoryNeedsTitle({ title: "Mine" }, []), false)
  assert.equal(queuedStoryNeedsTitle({ title: "Mine" }, configurations), true)
  assert.equal(
    queuedStoryNeedsTitle(
      { runConfigurationId: "api", title: "Mine" },
      configurations
    ),
    false
  )
})

test("a late title never replaces what the person typed or picked", () => {
  assert.deepEqual(lateTitleUpdate(queued, generated, configurations), {
    runConfigurationId: "web",
    title: "Fix the login",
  })
  assert.deepEqual(
    lateTitleUpdate({ ...queued, title: "Mine" }, generated, configurations),
    { runConfigurationId: "web" }
  )
  assert.deepEqual(
    lateTitleUpdate(
      { ...queued, runConfigurationId: "api" },
      generated,
      configurations
    ),
    { title: "Fix the login" }
  )
  assert.equal(
    lateTitleUpdate(
      { runConfigurationId: "api", title: "Mine" },
      generated,
      configurations
    ),
    undefined
  )
  // One that no longer exists goes; none is left alone.
  assert.deepEqual(
    lateTitleUpdate(
      { runConfigurationId: "gone", title: "Mine" },
      { title: "Fix the login" },
      configurations
    ),
    { runConfigurationId: null }
  )
  assert.equal(
    lateTitleUpdate({ title: "Mine" }, { title: "x" }, configurations),
    undefined
  )
})

test("the title waits while a start may name its worktree after it", () => {
  const held = (input: Partial<Parameters<typeof titleStillNames>[0]>) =>
    titleStillNames({
      place: "local",
      queue: undefined,
      story: queued,
      tried: false,
      ...input,
    })
  for (const place of ["local", "server"] as StoryPlace[]) {
    assert.equal(held({ place }), true, "a try may begin now")
    assert.equal(held({ place, queue: { starting: true } }), true)
    for (const step of ["machine", "workspace", "agent"] as const)
      assert.equal(held({ place, queue: { starting: true, step } }), true)
    assert.equal(
      held({
        place,
        queue: { starting: false, wait: { kind: "error", message: "x" } },
      }),
      true,
      "the next try must find the same names"
    )
    const wait = { kind: "runtime", phase: "starting" } as const
    assert.equal(held({ place, queue: { starting: false, wait } }), false)
    assert.equal(held({ place, queue: { starting: true, wait } }), true)
    assert.equal(
      held({ place, queue: { starting: false, wait }, tried: true }),
      true,
      "an earlier try may have made its worktree"
    )
    assert.equal(
      held({
        place,
        queue: { starting: false, wait },
        story: { ...queued, worktree: "/w" },
      }),
      true
    )
    const started = {
      ...queued,
      status: "in-progress",
      worktree: "/w",
    } as const
    assert.equal(held({ place, story: started }), true, "its start can fail")
    assert.equal(
      held({ place, story: { ...started, agentStatus: "Running" } }),
      false
    )
    assert.equal(
      held({ place, story: { ...started, status: "in-review" }, tried: true }),
      false
    )
    assert.equal(
      held({ place, story: { ...queued, status: "backlog" } }),
      false
    )
    assert.equal(
      held({
        place,
        story: { ...queued, status: "backlog", worktree: "/w" },
      }),
      true,
      "taken back after a failed try: its worktree is still there"
    )
  }
})

test("nothing is named after the title in the project folder or a sandbox", () => {
  for (const place of ["direct", "cloud"] as StoryPlace[])
    for (const queue of [
      undefined,
      { starting: true, step: "workspace" } as const,
    ])
      assert.equal(
        titleStillNames({ place, queue, story: queued, tried: true }),
        false
      )
})

test("a try counts once it may have made the worktree", () => {
  assert.equal(startWasTried(undefined), false)
  assert.equal(startWasTried({ starting: true, step: "machine" }), false)
  assert.equal(startWasTried({ starting: true, step: "workspace" }), true)
  assert.equal(
    startWasTried({ starting: false, wait: { kind: "error", message: "x" } }),
    true
  )
})
