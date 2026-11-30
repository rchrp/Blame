import assert from "node:assert/strict"
import test from "node:test"

import type {
  PreviewLifecyclePhase,
  PreviewLifecycleStatus,
  ProjectRunConfiguration,
} from "@blame/agent-runtime"

import {
  previewServices,
  previewSetup,
  storySetupFailure,
  type AccountSetup,
  type StorySetupRead,
} from "./preview-setup.ts"
import {
  configurationStatus,
  previewErrorPlace,
  previewLink,
  previewPageUrl,
  previewRuns,
  previewState,
  previewUnknown,
  type PreviewStateInput,
} from "./preview-state.ts"
import type { StoryPlace, StoryServer } from "./story-place.ts"

const places: StoryPlace[] = ["direct", "local", "server", "cloud"]
const vps: StoryServer = { name: "my-vps", state: "connected" }
const web = { id: "web" } as ProjectRunConfiguration
const api = { id: "api" } as ProjectRunConfiguration

function lifecycle(
  phase: PreviewLifecyclePhase,
  status: PreviewLifecycleStatus,
  message?: string
) {
  return {
    phase,
    since: "2026-11-30T10:00:00.000Z",
    status,
    ...(message ? { failure: { message } } : {}),
  }
}

function shown(place: StoryPlace, input: Partial<PreviewStateInput> = {}) {
  return previewState({
    link: "connected",
    place,
    setup: { status: "ready" },
    workspace: true,
    ...(place === "server" ? { server: vps } : {}),
    ...input,
  })
}

const stage = (place: StoryPlace, input?: Partial<PreviewStateInput>) =>
  shown(place, input).stage

test("every place goes through the same stages", () => {
  for (const place of places) {
    assert.deepEqual(
      [
        stage(place, { setup: { status: "loading" } }),
        stage(place, { checking: true }),
        stage(place, { setup: { status: "loading" }, workspace: false }),
        stage(place, { setup: { status: "preparing" } }),
        stage(place, { setup: { status: "none" } }),
        stage(place, { setup: { error: "Bad gateway", status: "failed" } }),
        stage(place),
        stage(place, { stopped: true }),
        stage(place, { pending: "start" }),
        stage(place, { lifecycle: lifecycle("starting", "pending") }),
        stage(place, { page: { answers: false } }),
        stage(place, { page: { answers: true } }),
        stage(place, { pending: "stop" }),
        stage(place, { lifecycle: lifecycle("stopping", "pending") }),
        stage(place, { lifecycle: lifecycle("suspended", "idle") }),
        stage(place, { lifecycle: lifecycle("failed", "error", "Boom") }),
        stage(place, { error: { message: "Refused" } }),
      ],
      [
        "loading",
        "preparing",
        "preparing",
        "preparing",
        "not-set-up",
        "unreadable",
        "not-started",
        "stopped",
        "starting",
        "starting",
        "opening",
        "ready",
        "stopping",
        "stopping",
        "asleep",
        "failed",
        "failed",
      ],
      place
    )
    assert.equal(shown(place).startable, true)
    assert.equal(shown(place, { setup: { status: "none" } }).startable, false)
  }
})

test("each phase of a start, a stop and a sleep is told", () => {
  for (const place of places) {
    for (const phase of [
      "provisioning",
      "resuming",
      "synchronizing",
      "preparing",
      "starting",
      "loading",
    ] as const)
      assert.equal(
        stage(place, { lifecycle: lifecycle(phase, "pending") }),
        "starting",
        phase
      )
    for (const phase of ["stopping", "suspending", "destroying"] as const)
      assert.equal(
        stage(place, { lifecycle: lifecycle(phase, "pending") }),
        "stopping",
        phase
      )
  }
})

test("what was just asked for comes before what was last known", () => {
  for (const place of places) {
    const failedBefore = lifecycle("failed", "error", "Boom")
    for (const pending of ["start", "restart"] as const) {
      assert.equal(
        stage(place, { lifecycle: failedBefore, pending }),
        "starting"
      )
      assert.equal(stage(place, { link: "asleep", pending }), "starting")
      assert.equal(
        stage(place, { error: { message: "Refused" }, pending }),
        "starting"
      )
    }
    assert.equal(
      stage(place, { page: { answers: true }, pending: "stop" }),
      "stopping"
    )
  }
})

test("a failure is never a wait, nor something that is not there", () => {
  for (const place of places) {
    const unreadable = shown(place, {
      setup: { error: "Bad gateway", status: "failed" },
    })
    assert.equal(unreadable.failure, "Bad gateway")
    const failed = shown(place, {
      lifecycle: lifecycle("failed", "error"),
      page: { answers: true },
    })
    assert.equal(failed.failure, "The preview stopped unexpectedly.")
    assert.equal(
      stage(place, { error: { message: "Old" }, page: { answers: true } }),
      "ready",
      "it runs: an older error is over"
    )
    assert.equal(
      stage(place, {
        error: { message: "x" },
        setup: { status: "loading" },
      }),
      "failed",
      "what the person asked for and failed shows first"
    )
  }
})

test("a failure keeps the code of what failed, and no other", () => {
  const refused = { code: "PROVIDER_UNAVAILABLE", message: "No sandbox." }
  for (const place of places) {
    assert.equal(
      shown(place, { error: refused }).failureCode,
      "PROVIDER_UNAVAILABLE"
    )
    const failed = shown(place, {
      error: refused,
      lifecycle: lifecycle("failed", "error", "Boom"),
      lifecycleCode: "HEALTHCHECK_FAILED",
    })
    assert.deepEqual(
      [failed.failure, failed.failureCode],
      ["Boom", "HEALTHCHECK_FAILED"]
    )
    assert.equal(
      shown(place, { lifecycle: lifecycle("failed", "error") }).failureCode,
      undefined
    )
  }
})

test("a preview with no page of its own is there once it runs, whatever failed before", () => {
  const running = { lifecycle: lifecycle("ready", "ready"), wanted: true }
  for (const place of places) {
    assert.equal(stage(place, running), "ready")
    assert.equal(
      stage(place, { ...running, error: { message: "Old" } }),
      "ready"
    )
    // It failed since, or it is not what runs.
    assert.equal(
      stage(place, {
        error: { message: "Old" },
        lifecycle: lifecycle("failed", "error", "Boom"),
        wanted: true,
      }),
      "failed"
    )
    assert.equal(
      stage(place, {
        ...running,
        error: { message: "Refused" },
        wanted: false,
      }),
      "failed"
    )
  }
})

test("what failed is told where it can be tried again, never as a start that was not asked for", () => {
  const told = (
    action: "restart" | "start" | "stop",
    input: { background?: boolean; runs?: boolean } = {}
  ) => previewErrorPlace({ action, background: false, runs: false, ...input })
  assert.equal(told("start"), "tab")
  assert.equal(told("restart"), "tab")
  assert.equal(told("stop"), "message", "it is still as it was")
  assert.equal(told("restart", { runs: true }), "message", "over what it shows")
  assert.equal(told("start", { background: true }), "message")

  const terminal = { lifecycle: lifecycle("ready", "ready") }
  assert.equal(previewRuns(undefined), false)
  assert.equal(previewRuns({ ...terminal, desiredStatus: "running" }), true)
  assert.equal(previewRuns({ ...terminal, desiredStatus: "stopped" }), false)
  assert.equal(
    previewRuns({
      desiredStatus: "running",
      lifecycle: lifecycle("starting", "pending"),
    }),
    false
  )
  assert.equal(
    previewRuns({ desiredStatus: "running", previewUrl: "http://localhost" }),
    true
  )
})

test("a configuration that nothing started yet waits for Start", () => {
  const status = (
    value: "error" | "running" | "starting" | "stopped",
    now?: ReturnType<typeof lifecycle>
  ) =>
    configurationStatus(
      { statuses: { web: value }, ...(now ? { lifecycle: now } : {}) },
      "web"
    )
  // Prepared by a host that says it is meant to run.
  assert.equal(status("starting", lifecycle("idle", "idle")), "stopped")
  assert.equal(status("starting", lifecycle("starting", "pending")), "starting")
  // A host that does not say where it is: as it says.
  assert.equal(status("starting"), "starting")
  assert.equal(status("running", lifecycle("idle", "idle")), "running")
  assert.equal(status("error", lifecycle("idle", "idle")), "error")
  assert.equal(configurationStatus({ statuses: {} }, "web"), "stopped")
  assert.equal(configurationStatus(undefined, "web"), "stopped")
})

test("a sandbox that moves for its agent alone starts and stops no preview", () => {
  const off = true
  for (const phase of ["provisioning", "resuming"] as const) {
    const input = { lifecycle: lifecycle(phase, "pending") }
    assert.equal(stage("cloud", { ...input, off }), "not-started", phase)
    assert.equal(shown("cloud", { ...input, off }).startable, true)
    assert.equal(stage("cloud", { ...input, off, stopped: true }), "stopped")
    // Asked for here, it is on its way: each step of it shows.
    assert.equal(
      stage("cloud", { ...input, off, pending: "start" }),
      "starting"
    )
    assert.equal(stage("cloud", input), "starting")
  }
  const sleeping = { lifecycle: lifecycle("suspending", "pending") }
  assert.equal(stage("cloud", { ...sleeping, link: "asleep", off }), "asleep")
  assert.equal(stage("cloud", { ...sleeping, off }), "not-started")
  assert.equal(stage("cloud", sleeping), "stopping", "with its preview")
})

test("a preview is never said not to run before it is known", () => {
  const unknown = true
  for (const place of places) {
    assert.equal(stage(place, { unknown }), "loading")
    assert.deepEqual(
      [
        stage(place, { pending: "start", unknown }),
        stage(place, { page: { answers: true }, unknown }),
        stage(place, { error: { message: "Refused" }, unknown }),
        stage(place, { setup: { status: "none" }, unknown }),
        stage(place, { stopped: true, unknown }),
        stage(place, { link: "away", unknown }),
        stage(place, { link: "asleep", unknown }),
      ],
      [
        "starting",
        "ready",
        "failed",
        "not-set-up",
        "stopped",
        "away",
        "asleep",
      ],
      `${place}: what is known comes first`
    )
  }
})

test("what runs is waited for only while something is about to tell", () => {
  const unknown = (
    link: "connected" | "connecting" | "away" | "asleep",
    waiting: boolean,
    told = false
  ) => previewUnknown({ link, told, waiting })
  assert.equal(unknown("connected", true), true, "its first read")
  assert.equal(unknown("connecting", false), true, "its link is on its way")
  assert.equal(unknown("connected", false), false, "its read failed")
  assert.equal(unknown("away", false), false)
  assert.equal(unknown("connecting", true, true), false, "as last told")
})

test("a sleeping sandbox can be started, with or without its files", () => {
  const asleep = shown("cloud", { link: "asleep" })
  assert.equal(asleep.stage, "asleep")
  assert.equal(asleep.title, "The sandbox is asleep")
  assert.equal(asleep.startable, true)
  assert.equal(
    stage("cloud", { link: "asleep", stopped: true }),
    "asleep",
    "stopped with its sandbox"
  )
  assert.equal(
    stage("cloud", { link: "asleep", setup: { status: "none" } }),
    "not-set-up"
  )
})

test("a machine that is away says so, and a page already there stays", () => {
  const gone: StoryServer = { name: "my-vps", state: "unreachable" }
  const away = shown("server", { link: "away", server: gone })
  assert.equal(away.stage, "away")
  assert.equal(away.title, "my-vps is not connected")
  assert.equal(away.startable, false)
  // A start it was at when it was lost does not go on for ever.
  assert.equal(
    stage("server", {
      lifecycle: lifecycle("starting", "pending"),
      link: "away",
      server: gone,
    }),
    "away"
  )
  const page = shown("server", {
    lifecycle: lifecycle("ready", "ready"),
    link: "away",
    page: { answers: true },
    server: gone,
  })
  assert.equal(page.stage, "ready")
  assert.equal(page.away, "my-vps is not connected")
  // Back: the notice goes, and nothing is loaded again.
  const back = shown("server", {
    lifecycle: lifecycle("ready", "ready"),
    page: { answers: true },
  })
  assert.deepEqual([back.stage, back.away], ["ready", undefined])
  assert.equal(
    previewState({
      link: "away",
      place: "server",
      setup: { status: "loading" },
      workspace: true,
    }).title,
    "Its server is not set up on this computer"
  )
  assert.equal(
    shown("cloud", { link: "away" }).title,
    "Blame can't reach the cloud"
  )
})

test("a page from another day is not there while its machine is out of reach", () => {
  const page = (
    link: "connected" | "connecting" | "away" | "asleep",
    answered = false,
    current?: string
  ) =>
    previewPageUrl({ answered, current, last: "http://127.0.0.1:41000", link })
  assert.equal(page("connected"), "http://127.0.0.1:41000")
  for (const link of ["connecting", "away", "asleep"] as const) {
    assert.equal(page(link), undefined, link)
    // Told before its link was lost: it stays.
    assert.equal(
      page(link, true, "http://127.0.0.1:42000"),
      "http://127.0.0.1:42000"
    )
  }
  assert.equal(page("connected", true), undefined, "nothing runs")
})

test("the link to each machine comes from what its mode knows", () => {
  const read = { status: "read" } as const
  const asleep = { status: "asleep" } as const
  const lost = { error: "x", status: "away" } as const
  for (const place of ["direct", "local"] as const)
    for (const each of [read, asleep, lost])
      assert.equal(previewLink({ place, read: each }), "connected")
  const server = (state: StoryServer["state"], each: StorySetupRead = read) =>
    previewLink({ place: "server", read: each, server: { name: "v", state } })
  assert.equal(server("connected"), "connected")
  assert.equal(server("connecting"), "connecting")
  assert.equal(server("unreachable"), "away")
  assert.equal(server("connected", lost), "connecting", "read again soon")
  assert.equal(previewLink({ place: "server", read }), "away")
  const cloud = (
    host: string | undefined,
    each: StorySetupRead = read,
    unreachable = false
  ) =>
    previewLink({
      place: "cloud",
      read: each,
      session: { ...(host ? { host } : {}), unreachable },
    })
  assert.equal(cloud("running", asleep), "connected", "it is awake")
  assert.equal(cloud("suspended"), "asleep")
  assert.equal(cloud("suspending"), "asleep")
  assert.equal(cloud("resuming", asleep), "connected")
  assert.equal(cloud(undefined, asleep), "asleep")
  assert.equal(cloud("running", read, true), "away")
})

const account = (
  configurations: ProjectRunConfiguration[],
  availability: "ready" | "running" | "unavailable" = "ready"
): AccountSetup => ({ availability, configurations, status: "read" })

test("the story's own setup wins, and the account's stands in for it", () => {
  const unreadable: StorySetupRead[] = [
    { status: "missing" },
    { status: "asleep" },
    { error: "x", status: "away" },
    { error: "x", status: "failed" },
  ]
  for (const read of unreadable) {
    const standIn = previewSetup({
      account: account([web]),
      configurations: undefined,
      patient: true,
      read,
    })
    assert.equal(standIn.source, "account", read.status)
    assert.deepEqual(standIn.configurations, [web])
    const own = previewSetup({
      account: account([web]),
      configurations: [api],
      patient: true,
      read,
    })
    assert.equal(own.source, "story", `last read before: ${read.status}`)
    assert.deepEqual(own.configurations, [api])
  }
})

test("the account's setup waits a moment for the story's own, not more", () => {
  const input = {
    account: account([web]),
    configurations: undefined,
    read: { status: "loading" },
  } as const
  assert.equal(previewSetup({ ...input, patient: true }).status, "loading")
  const late = previewSetup({ ...input, patient: false })
  assert.equal(late.status, "ready")
  assert.equal(late.source, "account")
})

test("no setup is only said once both have answered", () => {
  const missing = { status: "missing" } as const
  const setup = (read: StorySetupRead, each: AccountSetup) =>
    previewSetup({
      account: each,
      configurations: undefined,
      patient: false,
      read,
    })
  assert.equal(setup(missing, { status: "loading" }).status, "loading")
  assert.equal(setup({ status: "loading" }, account([])).status, "loading")
  assert.equal(
    setup({ status: "loading" }, { error: "x", status: "failed" }).status,
    "loading"
  )
  assert.equal(setup(missing, account([], "unavailable")).status, "none")
  assert.equal(setup(missing, account([], "running")).status, "preparing")
  assert.deepEqual(setup(missing, { error: "Bad gateway", status: "failed" }), {
    configurations: [],
    error: "Bad gateway",
    status: "failed",
  })
  assert.equal(
    setup({ error: "Not JSON", status: "failed" }, account([])).error,
    "Not JSON"
  )
})

test("services come from the machine, else from the setup", () => {
  const manifest = { services: [{ id: "app" }, { id: "db" }] } as Parameters<
    typeof previewServices
  >[0]["manifest"]
  const ready = {
    configurations: [
      { ...web, services: ["app"] },
      { ...api, services: ["api", "app"] },
    ],
    status: "ready",
  } as const
  const services = (input: Partial<Parameters<typeof previewServices>[0]>) =>
    previewServices({
      listed: undefined,
      manifest: undefined,
      setup: ready,
      ...input,
    })
  assert.deepEqual(services({ listed: ["web"], manifest }), ["web"])
  assert.deepEqual(services({ listed: [], manifest }), ["app", "db"])
  assert.deepEqual(services({}), ["app", "api"])
  assert.equal(
    services({ manifest, setup: { configurations: [], status: "loading" } }),
    undefined,
    "not known yet, rather than none"
  )
  assert.deepEqual(
    services({ setup: { configurations: [], status: "none" } }),
    []
  )
})

test("a failed read of the story's files says which kind it is", () => {
  const status = (message: string) => storySetupFailure(message).status
  assert.equal(status("The story's cloud sandbox is asleep."), "asleep")
  assert.equal(status("The Blame server is not reachable."), "away")
  assert.equal(status("The Blame server connection closed."), "away")
  assert.equal(status("The story's cloud sandbox is not reachable."), "away")
  assert.equal(
    status(
      "ENOENT: no such file or directory, open '/w/.blame/initialization/preview-manifest.json'"
    ),
    "missing"
  )
  assert.deepEqual(storySetupFailure("Preview runtime state is invalid"), {
    error: "Preview runtime state is invalid",
    status: "failed",
  })
})
