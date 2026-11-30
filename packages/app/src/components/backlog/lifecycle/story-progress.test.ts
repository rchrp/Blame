import assert from "node:assert/strict"
import test from "node:test"

import type { StoryWaitReason } from "@blame/agent-runtime/engine-protocol"

import { nextStoryQueueEntries } from "../data/story-queue-entries.ts"
import {
  storyPlace,
  storyServerOf,
  type StoryPlace,
  type StoryServer,
} from "./story-place.ts"
import { storyProgress, type StoryProgressInput } from "./story-progress.ts"

const places: StoryPlace[] = ["direct", "local", "server", "cloud"]
const vps: StoryServer = { name: "my-vps", state: "connected" }

function progress(
  place: StoryPlace,
  input: Partial<Omit<StoryProgressInput, "place" | "story">> & {
    story?: Partial<StoryProgressInput["story"]>
  } = {}
) {
  return storyProgress({
    queueKnown: true,
    ...(place === "server" ? { server: vps } : {}),
    ...input,
    place,
    story: { status: "ready", ...input.story },
  })
}

test("a story's place follows its server, then where it started, then its choice", () => {
  assert.equal(storyPlace({ runMode: "direct" }), "direct")
  assert.equal(storyPlace({ runMode: "local-container" }), "local")
  assert.equal(storyPlace({ runMode: "vercel-compose" }), "cloud")
  assert.equal(storyPlace({ workspaceMode: "cloud-mirror" }), "cloud")
  assert.equal(
    storyPlace({ runMode: "local-container", workspaceMode: "direct" }),
    "direct",
    "one that fell back to Direct ran there"
  )
  assert.equal(
    storyPlace({ runMode: "local-container", runnerId: "server:abc" }),
    "server"
  )
  assert.equal(storyPlace({}), "local")
  assert.equal(storyPlace({}, "direct"), "direct")
})

test("every place goes through the same three steps, in its own words", () => {
  const doing = Object.fromEntries(
    places.map((place) => [
      place,
      (["machine", "workspace", "agent"] as const).map(
        (step) => progress(place, { queue: { starting: true, step } }).text
      ),
    ])
  )
  assert.deepEqual(doing, {
    direct: [
      "Checking this computer",
      "Opening the project folder",
      "Starting its agent",
    ],
    local: [
      "Starting Blame Runtime",
      "Creating its worktree",
      "Starting its agent",
    ],
    server: [
      "Connecting to my-vps",
      "Sending the project to my-vps",
      "Starting its agent",
    ],
    cloud: [
      "Starting its sandbox",
      "Sending the project to its sandbox",
      "Starting its agent",
    ],
  })
  for (const place of places) {
    const shown = progress(place, {
      queue: { starting: true, step: "workspace", stepSince: 1_000 },
    })
    assert.equal(shown.stage, "starting")
    assert.equal(shown.badge, "Starting")
    assert.equal(shown.busy, true)
    assert.equal(shown.since, 1_000)
    assert.deepEqual(
      shown.steps?.map(({ id, state }) => [id, state]),
      [
        ["machine", "done"],
        ["workspace", "current"],
        ["agent", "next"],
      ]
    )
  }
})

test("the start goes on past the queue, until the agent's first request", () => {
  for (const place of places) {
    const agent = { starting: true, step: "agent" } as const
    for (const agentStatus of [null, "Running"] as const)
      assert.equal(
        progress(place, {
          queue: agent,
          story: { agentStatus, status: "in-progress" },
        }).stage,
        "starting"
      )
    const working = progress(place, {
      story: { agentStatus: "Running", status: "in-progress" },
    })
    assert.equal(working.stage, "working")
    assert.equal(working.badge, "Running")
    assert.equal(working.text, undefined)
    const paused = progress(place, {
      queue: agent,
      story: { agentStatus: "Paused", status: "in-progress" },
    })
    assert.equal(paused.stage, "paused")
    assert.equal(paused.badge, "Paused")
  }
})

test("an older host says that a story starts, not how far it is", () => {
  for (const place of places) {
    for (const status of ["ready", "in-progress"] as const) {
      const shown = progress(place, {
        queue: { starting: true },
        story: { status },
      })
      assert.equal(shown.stage, "starting")
      assert.equal(shown.text, "Starting")
      assert.equal(shown.steps, undefined)
      assert.equal(shown.since, undefined)
    }
    assert.equal(
      progress(place, {
        queue: { starting: true },
        story: { agentStatus: "Running", status: "in-progress" },
      }).stage,
      "working",
      "its agent already works"
    )
  }
})

test("a sandbox on its way is a step, with or without its host's steps", () => {
  const wait = { kind: "cloud-sandbox" } as const
  const early = progress("cloud", { queue: { starting: false, wait } })
  assert.equal(early.stage, "starting")
  assert.equal(early.text, "Starting its sandbox")
  assert.equal(early.since, undefined, "its beginning is not known")
  const told = progress("cloud", {
    queue: { starting: true, step: "workspace", wait },
  })
  assert.equal(told.text, "Sending the project to its sandbox")
})

test("a wait stays until a try gets past its checks", () => {
  const wait: StoryWaitReason = { kind: "runtime", phase: "starting" }
  for (const queue of [
    { starting: false, wait },
    { starting: true, wait },
    { starting: true, step: "machine", wait },
  ] as const) {
    const shown = progress("local", { queue })
    assert.equal(shown.stage, "waiting")
    assert.equal(shown.text, "Waits for Blame Runtime")
    assert.equal(shown.busy, true)
    assert.equal(shown.attention, false)
  }
  assert.equal(
    progress("local", { queue: { starting: true, step: "workspace", wait } })
      .text,
    "Creating its worktree"
  )
})

test("a missing Git name and email never comes and goes with each try", () => {
  const wait: StoryWaitReason = { kind: "git-identity" }
  for (const place of ["direct", "local", "server"] as const) {
    const queues = [
      { starting: false, wait },
      { starting: true, step: "machine", wait },
      // On a server, for as long as the project takes to be sent.
      { starting: true, step: "workspace", wait },
    ] as const
    for (const queue of queues) {
      const shown = progress(place, { queue })
      assert.equal(shown.stage, "waiting", `${place} ${JSON.stringify(queue)}`)
      assert.equal(shown.text, "Git needs your name and email")
      assert.equal(shown.attention, true)
    }
    // Given since: its start goes on.
    assert.equal(
      progress(place, { queue: { starting: true, step: "agent", wait } }).stage,
      "starting"
    )
  }
})

test("every known wait is told, and says when it is the person's turn", () => {
  const waits: Array<[StoryWaitReason, string, boolean]> = [
    [
      {
        kind: "dependencies",
        storyIds: ["a"],
        stories: [{ id: "a", storyNumber: 4, title: "Base" }],
      },
      "Starts after US-004 Base",
      false,
    ],
    [
      { kind: "dependency-dropped", storyIds: ["a"], stories: [{ id: "a" }] },
      "Will not start: a deleted story was discarded or deleted",
      true,
    ],
    [
      { kind: "no-project" },
      "Open its project on this computer to start it",
      true,
    ],
    [{ kind: "no-model" }, "Choose a model to start it", true],
    [{ kind: "signed-out" }, "Sign in to start it", true],
    [
      { kind: "initialization" },
      "Waits for the project's preview environment",
      false,
    ],
    [
      { kind: "needs-runtime", phase: "missing" },
      "Install or repair Blame Runtime to start it",
      true,
    ],
    [
      { kind: "cloud-without-premium" },
      "Cloud Sandbox needs Blame Cloud",
      true,
    ],
    [{ kind: "git-identity" }, "Git needs your name and email", true],
    [
      {
        kind: "host-dependencies",
        report: {},
        runtimeProfile: "local-container",
        workspaceMode: "direct",
      },
      "A tool it needs is missing on this computer",
      true,
    ],
    [
      { kind: "epic", epicId: "e", hold: "paused" },
      "Its epic is paused",
      false,
    ],
    [
      { kind: "epic", epicId: "e", hold: "budget" },
      "Its epic's budget is spent",
      true,
    ],
  ]
  for (const place of places)
    for (const [wait, text, attention] of waits) {
      const shown = progress(place, { queue: { starting: false, wait } })
      assert.equal(shown.stage, "waiting", `${place} ${wait.kind}`)
      assert.equal(shown.text, text)
      assert.equal(shown.attention, attention, wait.kind)
      assert.equal(shown.badge, "Queued")
    }
})

test("a failed start stays told while the next one is tried", () => {
  const message =
    "Error invoking remote method 'engine:call': Error: The engine is unavailable.\n  Connection closed\n"
  const error = "Couldn't start: The engine is unavailable. Connection closed"
  const wait = { kind: "error", message } as const
  for (const place of places) {
    const failed = progress(place, { queue: { starting: false, wait } })
    assert.equal(failed.stage, "failed")
    assert.equal(failed.error, error)
    assert.equal(failed.text, "Blame tries again on its own")
    assert.equal(failed.retry, true)
    const retried = progress(place, {
      queue: { starting: true, step: "machine", wait },
    })
    assert.equal(retried.stage, "starting")
    assert.equal(retried.error, error)
    assert.equal(retried.retry, false)
    // The story keeps it too: the queue may not say it yet.
    assert.equal(
      progress(place, { story: { agentLastError: message } }).error,
      error
    )
  }
  assert.equal(
    progress("local", { story: { agentLastError: " \n " } }).stage,
    "queued"
  )
  assert.equal(
    progress("local", {
      story: { agentLastError: "Run failed", status: "in-progress" },
    }).error,
    undefined,
    "only a queued story's error is a start's"
  )
})

test("a story on a server tells when the server is away", () => {
  const away = { ...vps, reason: "closed", state: "unreachable" } as const
  // What its server last said no longer holds.
  const stale = { starting: true, step: "workspace" } as const
  const waiting = progress("server", { queue: stale, server: away })
  assert.equal(waiting.stage, "waiting")
  assert.equal(waiting.attention, true)
  assert.equal(
    waiting.text,
    "my-vps is not connected: the story starts once it answers"
  )
  const connecting = progress("server", {
    server: { ...vps, state: "connecting" },
  })
  assert.equal(connecting.stage, "starting")
  assert.equal(connecting.text, "Connecting to my-vps")
  const working = { agentStatus: "Running", status: "in-progress" } as const
  assert.equal(
    progress("server", { server: away, story: working }).text,
    "my-vps is not connected: its agent goes on there"
  )
  assert.equal(
    progress("server", { server: away, story: { status: "in-review" } }).text,
    "my-vps is not connected"
  )
  // Back: the last notice goes, whatever the stage.
  assert.equal(progress("server", { story: working }).text, undefined)
  assert.equal(progress("server", { queue: stale }).stage, "starting")
  // Short reconnections of a story at work show nothing.
  assert.equal(
    progress("server", {
      server: { ...vps, state: "connecting" },
      story: working,
    }).text,
    undefined
  )
})

test("a story on a server this computer does not have says so", () => {
  for (const status of ["ready", "in-progress", "in-review"] as const) {
    const shown = storyProgress({
      place: "server",
      queueKnown: true,
      story: { status },
    })
    assert.equal(shown.attention, true)
    assert.equal(shown.text, "Its server is not set up on this computer")
  }
})

test("a server is only missing once this window knows its servers", () => {
  const servers = [{ ...vps, runnerId: "server:a" }]
  assert.equal(storyServerOf("server:a", servers, true), servers[0])
  assert.equal(storyServerOf("server:b", servers, true), undefined)
  assert.equal(storyServerOf(null, servers, false), undefined)
  const unknown = storyServerOf("server:a", [], false)
  for (const status of ["ready", "in-progress", "in-review"] as const) {
    const shown = progress("server", { server: unknown, story: { status } })
    assert.equal(shown.attention, false, status)
    assert.notEqual(shown.text, "Its server is not set up on this computer")
  }
  assert.equal(
    progress("server", {
      queue: { starting: true, step: "machine" },
      server: unknown,
    }).text,
    "Connecting to its server"
  )
})

test("what the person asks for shows at once, until it is done", () => {
  for (const place of places) {
    const queueing = progress(place, {
      move: "queue",
      story: { status: "backlog" },
    })
    assert.equal(queueing.stage, "queueing")
    assert.equal(queueing.badge, "Queued")
    assert.equal(queueing.busy, true)
    assert.equal(progress(place, { move: "queue" }).stage, "queued")
    assert.deepEqual(
      (["backlog", "discard", "delete"] as const).map(
        (move) => progress(place, { move }).text
      ),
      ["Moving back to the backlog", "Discarding", "Deleting"]
    )
  }
})

test("cleaning up is told with what there is to clean", () => {
  assert.deepEqual(
    places.map(
      (place) =>
        progress(place, { cleaning: true, story: { status: "discarded" } }).text
    ),
    [
      "Cleaning up",
      "Removing its worktree",
      "Removing its worktree from my-vps",
      "Cleaning up its sandbox",
    ]
  )
})

test("the other stages say it with their badge alone", () => {
  for (const place of places)
    for (const [status, stage, badge] of [
      ["backlog", "draft", "Draft"],
      ["in-review", "review", "Review"],
      ["done", "done", "Merged"],
      ["discarded", "discarded", "Rejected"],
    ] as const) {
      const shown = progress(place, { story: { status } })
      assert.deepEqual(
        [shown.stage, shown.badge, shown.text, shown.busy],
        [stage, badge, undefined, false]
      )
    }
})

test("a window that does not know the queue guesses nothing of it", () => {
  for (const place of places) {
    const unknown = progress(place, { queueKnown: false })
    assert.deepEqual(
      [unknown.stage, unknown.badge, unknown.text],
      ["queued", "Queued", undefined]
    )
    assert.equal(progress(place).text, "Waiting to start")
  }
})

test("a step's beginning is kept when it was seen, and never guessed", () => {
  const state = (
    steps?: Record<string, "machine" | "workspace" | "agent">
  ) => ({
    localRunning: 0,
    starting: ["a"],
    ...(steps ? { steps } : {}),
    waiting: [],
  })
  const first = nextStoryQueueEntries(undefined, state({ a: "machine" }), 1_000)
  assert.equal(first.get("a")?.stepSince, undefined, "already under way")
  const moved = nextStoryQueueEntries(first, state({ a: "workspace" }), 5_000)
  assert.equal(moved.get("a")?.stepSince, 5_000)
  const later = nextStoryQueueEntries(moved, state({ a: "workspace" }), 9_000)
  assert.equal(later, moved, "nothing changed: nothing renders")
  const other = nextStoryQueueEntries(
    moved,
    { ...state({ a: "workspace", b: "machine" }), starting: ["a", "b"] },
    9_000
  )
  assert.equal(other.get("a"), moved.get("a"), "only b changed")
  assert.equal(other.get("b")?.stepSince, 9_000)
  // An older host: no steps at all.
  const older = nextStoryQueueEntries(undefined, state(), 1_000)
  assert.deepEqual(older.get("a"), { starting: true })
})
