import assert from "node:assert/strict"
import test from "node:test"

import type { StoryPlace } from "../../components/backlog/lifecycle/story-place.ts"
import type { KeptStoryTitle } from "./kept-story-titles.ts"
import {
  lateTitleUpdate,
  nextTitleStep,
  preparedRunConfiguration,
  queuedStoryNeedsTitle,
  requestMark,
  startWasTried,
  titleStillNames,
} from "./queued-story-title.ts"

const configurations = [{ id: "web" }, { id: "api" }]
const generated = { title: "Fix the login", runConfigurationId: "web" }
const queued = {
  status: "ready",
  summary: "The login fails on Safari",
  title: "Untitled user story",
} as const
const asked: KeptStoryTitle = {
  askedAt: 1_000,
  configurations: configurations.map(({ id }) => id),
  projectId: "p",
  request: requestMark(queued.summary),
}
const answered: KeptStoryTitle = { ...asked, generated }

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
  assert.deepEqual(lateTitleUpdate(queued, answered, false), {
    runConfigurationId: "web",
    title: "Fix the login",
  })
  assert.deepEqual(
    lateTitleUpdate({ ...queued, title: "Mine" }, answered, false),
    { runConfigurationId: "web" }
  )
  assert.deepEqual(
    lateTitleUpdate({ ...queued, runConfigurationId: "api" }, answered, false),
    { title: "Fix the login" }
  )
  const mine = { ...queued, title: "Mine" }
  assert.equal(
    lateTitleUpdate({ ...mine, runConfigurationId: "api" }, answered, false),
    undefined
  )
  // One that no longer exists goes; none is left alone.
  const none = { ...asked, generated: { title: "Fix the login" } }
  assert.deepEqual(
    lateTitleUpdate({ ...mine, runConfigurationId: "gone" }, none, false),
    { runConfigurationId: null }
  )
  assert.equal(lateTitleUpdate(mine, none, false), undefined)
  // None to choose from (its project's are not known): its own stays.
  assert.equal(
    lateTitleUpdate(
      { ...mine, runConfigurationId: "api" },
      { ...none, configurations: [] },
      false
    ),
    undefined
  )
  // Nothing is saved before there is something to save.
  assert.equal(lateTitleUpdate(queued, asked, false), undefined)
})

test("a run configuration is saved while the title must still wait, and only once", () => {
  assert.deepEqual(lateTitleUpdate(queued, answered, true), {
    runConfigurationId: "web",
  })
  // Saved, then taken away or changed by the person: the title's own save
  // does not bring it back.
  const configured = { ...answered, configured: true }
  for (const runConfigurationId of [null, "gone"])
    assert.deepEqual(
      lateTitleUpdate({ ...queued, runConfigurationId }, configured, false),
      { title: "Fix the login" }
    )
  assert.equal(lateTitleUpdate(queued, configured, true), undefined)
})

test("what was written for one request is never saved for another", () => {
  const rewritten = { ...queued, summary: "Add a dark theme" }
  assert.equal(lateTitleUpdate(rewritten, answered, false), undefined)
  assert.equal(lateTitleUpdate(rewritten, answered, true), undefined)
  assert.notEqual(requestMark("ab"), requestMark("ba"))
  assert.equal(requestMark(" The login fails on Safari\n"), asked.request)
})

test("each step of a title that was asked for", () => {
  const at = 2_000
  const step = (
    kept: KeptStoryTitle,
    input: Partial<Parameters<typeof nextTitleStep>[0]> = {}
  ) =>
    nextTitleStep({
      asking: false,
      kept,
      now: at,
      place: "local",
      queue: undefined,
      story: queued,
      ...input,
    })
  // Asked for here: its answer comes, or fails.
  assert.deepEqual(step(asked, { asking: true, now: at + 1e9 }), { do: "wait" })
  // Asked for by a window that may still be there, then by none.
  const later = step(asked)
  assert.ok(later.do === "wait" && later.until! > at + 120_000)
  assert.deepEqual(step(asked, { now: later.until! }), { do: "ask" })
  for (const status of ["in-progress", "in-review"] as const)
    assert.deepEqual(
      step(asked, { now: later.until!, story: { ...queued, status } }),
      { do: "ask" }
    )
  // Sent again, it asks again: not while it is no one's work.
  for (const status of ["backlog", "done", "discarded"] as const)
    assert.deepEqual(step(asked, { story: { ...queued, status } }), {
      do: "forget",
    })
  // Just created, it may not be listed yet; later, it is gone.
  assert.equal(step(asked, { story: undefined }).do, "wait")
  assert.deepEqual(step(answered, { now: later.until!, story: undefined }), {
    do: "forget",
  })
  // Its run configuration first, its title once nothing is named after it.
  assert.deepEqual(step(answered), { do: "save", named: true })
  assert.deepEqual(step({ ...answered, configured: true }), { do: "wait" })
  const working = {
    ...queued,
    agentStatus: "Running",
    status: "in-progress",
  } as const
  for (const configured of [false, true])
    assert.deepEqual(step({ ...answered, configured }, { story: working }), {
      do: "save",
      named: false,
    })
  for (const place of ["direct", "cloud"] as StoryPlace[])
    assert.deepEqual(step(answered, { place }), { do: "save", named: false })
  // What was seen of a start before a quit still counts.
  const waiting = {
    queue: {
      starting: false,
      wait: { kind: "runtime", phase: "starting" },
    },
  } as const
  assert.deepEqual(step(answered, waiting), { do: "save", named: false })
  assert.deepEqual(step({ ...answered, tried: true }, waiting), {
    do: "save",
    named: true,
  })
})

test("a preview is prepared with the story's own configuration, else the one just chosen", () => {
  const prepared = (
    runConfigurationId: string | null | undefined,
    chosen: string | null | undefined
  ) => preparedRunConfiguration({ runConfigurationId }, chosen, configurations)
  assert.equal(prepared(null, "web"), "web")
  assert.equal(prepared(undefined, "web"), "web")
  assert.equal(prepared("gone", "web"), "web")
  assert.equal(prepared("api", "web"), "api", "the person's")
  assert.equal(prepared("api", null), "api")
  assert.equal(prepared("gone", null), null, "none fits")
  // Nothing was chosen for it: as it is.
  for (const own of [undefined, null, "api"])
    assert.equal(prepared(own, undefined), own)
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
