import type {
  StoryDependency,
  StoryWaitReason,
} from "@blame/agent-runtime/engine-protocol"

import { readableError } from "../../../lib/readable-error.ts"

// Why a queued story waits, in a person's words.

/** The reason in a few words for its card. */
export function storyWaitText(reason: StoryWaitReason): string {
  switch (reason.kind) {
    case "dependencies":
      return `Starts after ${named(reason.stories)}`
    case "dependency-dropped":
      return `Will not start: ${named(reason.stories)} ${
        reason.stories.length === 1 ? "was" : "were"
      } discarded or deleted`
    case "no-model":
      return "Choose a model to start it"
    case "signed-out":
      return "Sign in to start it"
    case "no-project":
      return "Open its project on this computer to start it"
    case "initialization":
      return "Waits for the project's preview environment"
    case "runtime":
      return "Waits for Blame Runtime"
    case "needs-runtime":
      return "Install or repair Blame Runtime to start it"
    case "cloud-without-premium":
      return "Cloud Sandbox needs Blame Cloud"
    case "cloud-sandbox":
      return "Starting its sandbox"
    case "host-dependencies":
      return "A tool it needs is missing on this computer"
    case "git-identity":
      return "Git needs your name and email"
    case "host-busy":
      return "Waits for the story working on this computer"
    case "error":
      return `Couldn't start: ${readableError(reason.message)}`
    case "epic":
      switch (reason.hold) {
        case "paused":
          return "Its epic is paused"
        case "budget":
          return "Its epic's budget is spent"
        case "elsewhere":
          return "Its epic runs on another computer"
        case "direct":
          return "Needs a working preview environment: an epic's story never runs in your project folder"
        case "branch":
          return "Its epic's branch is gone"
        case "unknown":
          return "Waits for its epic to be read"
      }
  }
}

/** A story as the waits and the drawer's field name it: its number and title. */
export function storyDependencyName(
  story: Partial<Pick<StoryDependency, "storyNumber" | "title">>
) {
  return story.storyNumber
    ? `US-${String(story.storyNumber).padStart(3, "0")}${
        story.title ? ` ${story.title}` : ""
      }`
    : "a deleted story"
}

function named(stories: readonly StoryDependency[]) {
  const names = stories.map(storyDependencyName)
  return names.length > 2
    ? `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`
    : names.join(" and ")
}
