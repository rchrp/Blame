import { terminalText } from "./terminal-text.ts"

/**
 * An error in a person's words: without the wrapper Electron adds around
 * errors coming from the desktop, the error's class or the colors of
 * command output quoted in it. A request the network stopped says so,
 * where the browser only says "Failed to fetch".
 */
export function readableError(error: unknown): string {
  const text = terminalText(
    error instanceof Error ? error.message : String(error)
  )
    .replace(/^Error invoking remote method '[^']+':\s*/i, "")
    .replace(/^(?:[A-Za-z]*Error): /, "")
    .trim()
  if (/^(?:Failed to fetch|fetch failed|NetworkError\b.*)$/i.test(text))
    return "Blame couldn't reach its API. Check your connection, then try again."
  return text
}
