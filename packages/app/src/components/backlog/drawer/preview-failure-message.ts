import { readableError } from "../../../lib/readable-error.ts"
import { terminalText } from "../../../lib/terminal-text.ts"

/**
 * A preview's failure as it was reported: without the wrapper Electron adds
 * around errors coming from the desktop, or the colors of command output
 * quoted in it.
 */
export function readableFailure(message: string) {
  return previewFailureDetails(message).message
}

/** The same, with the code of a managed preview's failure. */
export function previewFailureDetails(message: string): {
  message: string
  code?: string
} {
  const text = readableError(message)
  const cloud = cloudFailure(text)
  const failure = terminalText(cloud?.message ?? text).trim()
  return {
    message: lockfileBehindMessage(failure) ?? failure,
    ...(cloud?.code ? { code: cloud.code } : {}),
  }
}

// An install refuses a lockfile that is behind package.json. In a story this
// means the agent is still adding dependencies, not that the setup is wrong,
// and Blame starts the preview again once the lockfile changes.
const outdatedLockfile =
  /ERR_PNPM_OUTDATED_LOCKFILE|can only install packages when your package\.json and package-lock\.json|Your lockfile needs to be updated|lockfile had changes, but lockfile is frozen/i
const lockfileBehindNote =
  "The preview starts again by itself once the lockfile is updated."

export function lockfileBehindManifest(message: string) {
  return outdatedLockfile.test(message) || message.includes(lockfileBehindNote)
}

function lockfileBehindMessage(failure: string) {
  if (!outdatedLockfile.test(failure)) return undefined
  const manifest =
    /<ROOT>\/(\S+package\.json)/.exec(failure)?.[1] ?? "package.json"
  return `This story's ${manifest} lists dependencies its lockfile does not have yet, usually because the agent is still adding them. ${lockfileBehindNote}`
}

// A cloud request error quotes the API's JSON body: keep its message and
// its code.
function cloudFailure(text: string) {
  const body = /^Cloud preview request failed \(\d+\): (\{[\s\S]*)$/.exec(
    text
  )?.[1]
  if (!body) return undefined
  try {
    const parsed = JSON.parse(body) as {
      failure?: { code?: unknown; message?: unknown }
      message?: unknown
    }
    const message = parsed.failure?.message ?? parsed.message
    const code = parsed.failure?.code
    if (typeof message === "string")
      return { message, ...(typeof code === "string" ? { code } : {}) }
  } catch {
    // A body cut short: read its fields as far as they go.
    const partial = /"message":"((?:[^"\\]|\\.)*)/.exec(body)?.[1]
    const code = /"code":"([A-Z_]+)"/.exec(body)?.[1]
    if (partial)
      return {
        message: JSON.parse(`"${partial.replace(/\\$/, "")}"`) as string,
        ...(code ? { code } : {}),
      }
  }
  return undefined
}
