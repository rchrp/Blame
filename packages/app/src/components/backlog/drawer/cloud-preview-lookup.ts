import type { PreviewSessionView } from "@blame/preview-runtime"

// What the API says of a story's managed preview. "There is none" and "it
// could not say" (it restarts, refuses or is out of reach) are not the same:
// only the first one means that the story's sandbox is gone.

export type CloudPreviewLookup =
  | { status: "found"; session: PreviewSessionView }
  | { status: "none" }
  | { status: "failed"; cause: unknown }

/** Whether the API says it now, with how many times in a row it did not. */
export type CloudPreviewReach = {
  state: "unknown" | "known" | "lost"
  failures: number
}

export const unknownReach: CloudPreviewReach = { state: "unknown", failures: 0 }

/**
 * One answer that fails changes nothing shown: an API that restarts fails
 * once or twice. `silent` is one that takes too long to come.
 */
export function nextReach(
  reach: CloudPreviewReach,
  answer: CloudPreviewLookup["status"] | "silent"
): CloudPreviewReach {
  if (answer === "found" || answer === "none")
    return reach.state === "known" && !reach.failures
      ? reach
      : { state: "known", failures: 0 }
  const failures = reach.failures + 1
  return {
    failures,
    state: answer === "silent" || failures > 1 ? "lost" : reach.state,
  }
}

/** What something asked of the preview failed on. */
export type CloudPreviewError = {
  message: string
  code?: string
  /** It is over once the API answers again, or once it has a session. */
  until?: "answered" | "found"
}

export function errorAfterLookup(
  error: CloudPreviewError | undefined,
  answer: CloudPreviewLookup["status"]
) {
  if (!error?.until || answer === "failed") return error
  return error.until === "answered" || answer === "found" ? undefined : error
}

/** Why a preview cannot be asked anything, and until when. */
export class CloudPreviewUnavailable extends Error {
  readonly until: NonNullable<CloudPreviewError["until"]>

  constructor(message: string, until: "answered" | "found", cause?: unknown) {
    super(message, { cause })
    this.until = until
  }
}

/**
 * The session to act on, or none: one can then be made, but for a story in
 * its own sandbox, whose files are only there.
 */
export function sessionToControl(
  lookup: CloudPreviewLookup,
  sandboxed: boolean
) {
  if (lookup.status === "found") return lookup.session
  if (lookup.status === "failed")
    throw new CloudPreviewUnavailable(
      lookup.cause instanceof Error
        ? lookup.cause.message
        : String(lookup.cause),
      "answered",
      lookup.cause
    )
  if (sandboxed)
    throw new CloudPreviewUnavailable(
      "The story's cloud sandbox is gone. Send its agent a message to make a new one.",
      "found"
    )
  return undefined
}
