import type {
  PreviewLifecycleState,
  ProjectPreviewRuntimeState,
} from "@blame/agent-runtime"

import type { PreviewSetup, StorySetupRead } from "./preview-setup.ts"
import type { StoryPlace, StoryServer } from "./story-place.ts"

// Where a story's preview is, the same wherever it runs: what its tab shows
// and what can be done next. Each mode brings its data (its files, its
// session, the link to its machine), never screens of its own.

export type PreviewStage =
  /** Not known yet. */
  | "loading"
  /** Its workspace or its setup is on its way. */
  | "preparing"
  /** The project has no preview environment. */
  | "not-set-up"
  /** Its setup could not be read. */
  | "unreadable"
  /** The machine it runs on does not answer. */
  | "away"
  | "asleep"
  | "not-started"
  /** The person stopped it. */
  | "stopped"
  | "starting"
  /** It runs, and its page does not answer yet. */
  | "opening"
  | "ready"
  | "stopping"
  | "failed"

/** The link to the machine the preview runs on. */
export type PreviewLink = "connected" | "connecting" | "away" | "asleep"

export type PreviewState = {
  stage: PreviewStage
  title: string
  description?: string
  /** What failed, for "failed" and "unreadable". */
  failure?: string
  /** Its code, when what failed has one. */
  failureCode?: string
  /** Its page stays, as last known, while its machine is away. */
  away?: string
  /** Its run controls can start it. */
  startable: boolean
}

export type PreviewStateInput = {
  place: StoryPlace
  server?: StoryServer
  link: PreviewLink
  /** The story has its workspace. */
  workspace: boolean
  /** Its setup is checked against the latest commits first. */
  checking?: boolean
  setup: Pick<PreviewSetup, "error" | "status">
  lifecycle?: PreviewLifecycleState
  /** It is meant to run: one with no page (a screen, a device) then shows. */
  wanted?: boolean
  /**
   * Nothing of it runs, nor is asked to: its sandbox may still be made, wake
   * or go to sleep, for its agent.
   */
  off?: boolean
  /** Asked from here, and not answered yet. */
  pending?: "restart" | "start" | "stop"
  /** The code of the lifecycle's failure, for a managed preview. */
  lifecycleCode?: string
  /** What the last thing asked from here failed on. */
  error?: { message: string; code?: string }
  /** Its page, once its app has an address. */
  page?: { answers: boolean }
  /** The person stopped it: nothing starts it by itself. */
  stopped?: boolean
  /** Whether it runs is still to be told (`previewUnknown`). */
  unknown?: boolean
}

export function previewState(input: PreviewStateInput): PreviewState {
  const { lifecycle, link, page, pending, setup } = input
  if (input.checking)
    return state("preparing", "Checking the preview environment", {
      description:
        "The preview starts once the environment matches the commits made since its last check. The agent is already working.",
    })
  if (pending === "start" || pending === "restart") return starting()
  if (pending === "stop") return stopping()
  // What its machine last said may be old: only its page is kept as it was.
  if (link === "away") {
    const away = awayText(input)
    return page?.answers && lifecycle?.status !== "error"
      ? { ...ready(), away: away.title }
      : state("away", away.title, { description: away.description })
  }
  if (lifecycle?.status === "pending" && !input.off)
    return leaving(lifecycle) ? stopping() : starting()
  if (lifecycle?.status === "error")
    return failed(
      lifecycle.failure?.message ?? "The preview stopped unexpectedly.",
      input.lifecycleCode
    )
  if (page)
    return page.answers ? ready() : state("opening", "Opening the preview")
  // It runs: what failed before is over.
  if (input.wanted && lifecycle?.status === "ready") return ready()
  if (input.error) return failed(input.error.message, input.error.code)
  if (!input.workspace)
    return state("preparing", "Preparing the story's workspace", {
      description: "The preview can start once it is ready.",
    })
  switch (setup.status) {
    case "loading":
      return state("loading", "Loading the preview")
    case "preparing":
      return state("preparing", "Setting up the preview environment", {
        description:
          "Blame is analyzing the project. The preview can start once it is done.",
      })
    case "none":
      return state("not-set-up", "No preview environment yet", {
        description:
          "Set up the project's preview environment to run the app here.",
      })
    case "failed":
      return state("unreadable", "The preview setup couldn't be read", {
        failure: setup.error,
      })
    case "ready":
      break
  }
  if (link === "asleep")
    return state("asleep", "The sandbox is asleep", {
      description:
        "Start the preview to wake it. It sleeps while nothing uses it, to keep its cost down.",
      startable: true,
    })
  if (lifecycle?.phase === "suspended")
    return state("asleep", "The preview is asleep", {
      description: "Nothing used it for a while. Opening it starts it again.",
      startable: true,
    })
  if (input.stopped)
    return state("stopped", "The preview is stopped", {
      description:
        "Start it again with the run controls above: its page opens here.",
      startable: true,
    })
  // It may run: "not started" would be a guess, then a page all at once.
  if (input.unknown) return state("loading", "Loading the preview")
  return state("not-started", "The preview is not started", {
    description:
      "Start the app with the run controls above: its page opens here.",
    startable: true,
  })
}

/**
 * The page's address: what its machine says, and until it did, the one the
 * story last had. Out of reach, that one leads nowhere: it was never shown
 * here, unlike a page its machine told before its link was lost.
 */
export function previewPageUrl<Url>(input: {
  /** Its machine said what runs at least once. */
  answered: boolean
  current: Url
  last: Url
  link: PreviewLink
}): Url | undefined {
  if (input.answered) return input.current
  return input.link === "connected" ? input.last : undefined
}

/**
 * How a run configuration stands. One that is meant to run, but that nothing
 * started, is stopped and waits for Start: its host says that nothing is
 * under way. An older host says so of a preview it only prepared.
 */
export function configurationStatus<Status extends string>(
  runtime:
    | { lifecycle?: PreviewLifecycleState; statuses: Record<string, Status> }
    | undefined,
  configurationId: string
): Status | "stopped" {
  const status = runtime?.statuses[configurationId] ?? "stopped"
  return status === "starting" && runtime?.lifecycle?.status === "idle"
    ? "stopped"
    : status
}

/** Whether the preview runs, with a page or without one. */
export function previewRuns(
  runtime:
    | Pick<
        ProjectPreviewRuntimeState,
        "desiredStatus" | "lifecycle" | "previewUrl"
      >
    | undefined
) {
  return (
    Boolean(runtime?.previewUrl) ||
    (runtime?.desiredStatus === "running" &&
      runtime.lifecycle?.status === "ready")
  )
}

/**
 * Where what was asked of the preview and failed is told: in its tab, which
 * offers what can be done about a start, or in a message. A stop that failed
 * leaves it as it is, its tab shows one that runs, and nobody may be looking
 * at one started in the background.
 */
export function previewErrorPlace(input: {
  action: "restart" | "start" | "stop"
  background: boolean
  runs: boolean
}): "message" | "tab" {
  return input.action === "stop" || input.background || input.runs
    ? "message"
    : "tab"
}

/**
 * Whether nothing said yet if the preview runs, and something is about to:
 * its first answer, or the link it comes through. Once a read failed, there
 * is nothing to wait for: its run controls are what is left.
 */
export function previewUnknown({
  link,
  told,
  waiting,
}: {
  link: PreviewLink
  /** Its machine, or its session, said it at least once. */
  told: boolean
  /** Its first answer is on its way. */
  waiting: boolean
}) {
  return !told && (waiting || link === "connecting")
}

/** The link to a story's machine, from what each mode knows of it. */
export function previewLink(input: {
  place: StoryPlace
  server?: StoryServer
  read: StorySetupRead
  /** A managed preview's session: its sandbox, and whether it could be read. */
  session?: { host?: string; unreachable?: boolean }
}): PreviewLink {
  const { place, read, server, session } = input
  if (place === "server") {
    if (!server) return "away"
    if (server.state === "connected")
      return read.status === "away" ? "connecting" : "connected"
    return server.state === "connecting" ? "connecting" : "away"
  }
  if (place !== "cloud") return "connected"
  if (session?.unreachable) return "away"
  if (session?.host === "suspended" || session?.host === "suspending")
    return "asleep"
  // Its session says whether it is awake; without one, only the desktop does.
  return !session?.host && read.status === "asleep" ? "asleep" : "connected"
}

function awayText({ place, server }: PreviewStateInput) {
  if (place === "cloud")
    return {
      title: "Blame can't reach the cloud",
      description:
        "Check your connection if this lasts. The preview is back here once it answers.",
    }
  return server
    ? {
        title: `${server.name} is not connected`,
        description: "The preview is back here once it answers.",
      }
    : {
        title: "Its server is not set up on this computer",
        description: "Add the server in Settings to see the preview.",
      }
}

function state(
  stage: PreviewStage,
  title: string,
  more: Partial<PreviewState> = {}
): PreviewState {
  return { stage, title, startable: false, ...more }
}

function starting() {
  return state("starting", "Starting the preview")
}

function stopping() {
  return state("stopping", "Stopping the preview")
}

function ready() {
  return state("ready", "The preview is ready")
}

function failed(failure: string, failureCode?: string) {
  return state("failed", "The preview could not start", {
    failure,
    ...(failureCode ? { failureCode } : {}),
    startable: true,
  })
}

function leaving({ phase }: PreviewLifecycleState) {
  return (
    phase === "stopping" || phase === "suspending" || phase === "destroying"
  )
}
