import type { StoryStartStep } from "@blame/agent-runtime/engine-protocol"

import type { UserStory } from "@/components/backlog/data/backlog-data"
import type { StoryServerView } from "@/context/platform-story-servers"

// Where a story runs, and the few words that change with it. What a story
// and its preview go through is the same everywhere (story-progress.ts,
// preview-state.ts): a place only brings its words, never its own screens.

export type StoryPlace = "direct" | "local" | "server" | "cloud" | "host"

/** Where the story runs since it started, else where it will. */
export function storyPlace(
  story: Pick<UserStory, "runMode" | "runnerId" | "workspaceMode">,
  // Where a story with no choice of its own runs.
  defaultMode: UserStory["runMode"] = "local-container"
): StoryPlace {
  if (story.runnerId) return "server"
  if (story.workspaceMode === "cloud-mirror") return "cloud"
  const mode = story.workspaceMode ?? story.runMode ?? defaultMode
  if (mode === "direct") return "direct"
  if (mode === "host") return "host"
  return mode === "vercel-compose" ? "cloud" : "local"
}

/** The person's server a story runs on, as this computer sees it. */
export type StoryServer = {
  name: string
  state: StoryServerView["state"]
  reason?: string
}

/**
 * The server a story names: one this computer does not have, once it knows
 * its servers. Until then, nothing is said of its link.
 */
export function storyServerOf(
  runnerId: string | null | undefined,
  servers: readonly (StoryServer & { runnerId: string | null })[],
  known: boolean
): StoryServer | undefined {
  if (!runnerId) return undefined
  const server = servers.find((each) => each.runnerId === runnerId)
  return server ?? (known ? undefined : unknownServer)
}

const unknownServer: StoryServer = { name: "its server", state: "connected" }

export type PlaceStep = { doing: string; done: string; next: string }

export type PlaceWords = {
  steps: Record<StoryStartStep, PlaceStep>
  /** What a story ran there is being removed. */
  cleaning: string
  /** Its preview's place, in a sentence ("on my-vps"). */
  where: string
}

const agent: PlaceStep = {
  doing: "Starting its agent",
  done: "Agent started",
  next: "Agent",
}

export function placeWords(
  place: StoryPlace,
  server: Pick<StoryServer, "name"> | undefined
): PlaceWords {
  const name = server?.name ?? "its server"
  switch (place) {
    case "direct":
      return {
        steps: {
          machine: {
            doing: "Checking this computer",
            done: "This computer is ready",
            next: "This computer",
          },
          workspace: {
            doing: "Opening the project folder",
            done: "Project folder open",
            next: "Project folder",
          },
          agent,
        },
        cleaning: "Cleaning up",
        where: "in the project folder",
      }
    case "host":
      return {
        steps: {
          machine: {
            doing: "Checking this computer",
            done: "This computer is ready",
            next: "This computer",
          },
          workspace: {
            doing: "Creating its worktree on this computer",
            done: "Worktree created",
            next: "Worktree",
          },
          agent,
        },
        cleaning: "Cleaning up",
        where: "on this computer, outside Blame Runtime",
      }
    case "local":
      return {
        steps: {
          machine: {
            doing: "Starting Blame Runtime",
            done: "Blame Runtime is ready",
            next: "Blame Runtime",
          },
          workspace: {
            doing: "Creating its worktree",
            done: "Worktree created",
            next: "Worktree",
          },
          agent,
        },
        cleaning: "Removing its worktree",
        where: "in its container",
      }
    case "server":
      return {
        steps: {
          machine: {
            doing: `Connecting to ${name}`,
            done: `Connected to ${name}`,
            next: server?.name ?? "Server",
          },
          workspace: {
            doing: `Sending the project to ${name}`,
            done: "Project sent",
            next: "Project",
          },
          agent,
        },
        cleaning: `Removing its worktree from ${name}`,
        where: `on ${name}`,
      }
    case "cloud":
      return {
        steps: {
          machine: {
            doing: "Starting its sandbox",
            done: "Sandbox is ready",
            next: "Sandbox",
          },
          workspace: {
            doing: "Sending the project to its sandbox",
            done: "Project sent",
            next: "Project",
          },
          agent,
        },
        cleaning: "Cleaning up its sandbox",
        where: "in its sandbox",
      }
  }
}
