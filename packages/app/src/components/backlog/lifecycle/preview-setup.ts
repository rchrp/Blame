import type {
  PreviewManifest,
  ProjectRunConfiguration,
} from "@blame/agent-runtime"

// The preview setup a story uses: its own files, which its agent may have
// repaired, else the project's, which the account keeps. A read that failed
// is never taken for one under way, nor for a story that has nothing.

/** How the last read of the story's own setup ended. */
export type StorySetupRead =
  | { status: "loading" }
  | { status: "read" }
  /** It has no such files. */
  | { status: "missing" }
  /** Its sandbox sleeps: a read does not wake it. */
  | { status: "asleep" }
  | { status: "away"; error: string }
  | { status: "failed"; error: string }

/** The project's setup, as the account has it. */
export type AccountSetup =
  | { status: "loading" }
  | { status: "failed"; error: string }
  | {
      status: "read"
      availability: "ready" | "running" | "unavailable"
      configurations: ProjectRunConfiguration[]
      manifest?: PreviewManifest | null
    }

export type PreviewSetup = {
  status: "loading" | "ready" | "preparing" | "none" | "failed"
  /** Whose it is, once ready. */
  source?: "story" | "account"
  configurations: ProjectRunConfiguration[]
  error?: string
}

const none: ProjectRunConfiguration[] = []

export function previewSetup({
  account,
  configurations,
  patient,
  read,
}: {
  account: AccountSetup
  /** The story's own, as last read: kept while a later read fails. */
  configurations: ProjectRunConfiguration[] | undefined
  /** Its own files usually answer first: the account's wait a moment. */
  patient: boolean
  read: StorySetupRead
}): PreviewSetup {
  if (configurations?.length)
    return { status: "ready", source: "story", configurations }
  const loading = { status: "loading", configurations: none } as const
  if (read.status === "loading" && patient) return loading
  if (account.status === "read" && account.configurations.length)
    return {
      status: "ready",
      source: "account",
      configurations: account.configurations,
    }
  if (read.status === "loading" || account.status === "loading") return loading
  if (read.status === "failed")
    return { status: "failed", configurations: none, error: read.error }
  if (account.status === "failed")
    return { status: "failed", configurations: none, error: account.error }
  return {
    status: account.availability === "running" ? "preparing" : "none",
    configurations: none,
  }
}

/**
 * The services of a story's preview: those its machine lists, else those its
 * setup names. Undefined until either is known.
 */
export function previewServices({
  listed,
  manifest,
  setup,
}: {
  listed: string[] | undefined
  manifest: Pick<PreviewManifest, "services"> | undefined
  setup: Pick<PreviewSetup, "configurations" | "status">
}) {
  if (listed?.length) return listed
  if (setup.status === "loading") return undefined
  if (manifest?.services.length) return manifest.services.map(({ id }) => id)
  return [...new Set(setup.configurations.flatMap(({ services }) => services))]
}

/**
 * How a read of the story's files failed, from what the desktop answers: a
 * sandbox it does not wake, a machine that is away, files that are not
 * there, or anything else, which is said as it is.
 */
export function storySetupFailure(message: string): StorySetupRead {
  if (/cloud sandbox is asleep/i.test(message)) return { status: "asleep" }
  if (
    /\bThe Blame server (?:is not reachable|did not answer|connection (?:is )?closed|client is closed)|cloud sandbox is not reachable|SSH connection to the server is closed|refused the connection/i.test(
      message
    )
  )
    return { status: "away", error: message }
  if (/\bENOENT\b|no such file or directory/i.test(message))
    return { status: "missing" }
  return { status: "failed", error: message }
}
