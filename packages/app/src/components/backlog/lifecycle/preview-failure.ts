import type { PreviewFailureCode } from "@blame/preview-runtime"

import {
  lockfileBehindManifest,
  previewFailureDetails,
} from "../drawer/preview-failure-message.ts"
import { placeWords, type StoryPlace, type StoryServer } from "./story-place.ts"

// What stopped a preview, in a person's words, and whether the project's
// setup may be the cause. Only then is its repair offered: an agent changes
// the setup with it, and it costs tokens.

export type PreviewFailureKind =
  /** A variable the app needs is missing: the person's to set. */
  | "variable"
  /** The agent has not updated the lockfile yet. */
  | "lockfile"
  | "files"
  | "disk"
  | "docker"
  /** Docker runs, with settings no preview works with: its message says which. */
  | "docker-settings"
  | "port"
  | "runtime"
  | "network"
  | "connection"
  | "asleep"
  | "provider"
  | "account"
  | "sync"
  /** The project's preview setup itself is refused. */
  | "setup"
  /** The app did not start, and nothing above explains it. */
  | "app"

export type PreviewFailureInput = {
  message: string
  code?: string
}

export type PreviewFailureReport = {
  kind: PreviewFailureKind
  title: string
  /** What happened and what to do next, when Blame knows. */
  explanation?: string
  /** What was reported, and its code when it has one. */
  detail: string
  code?: string
  repairable: boolean
}

export function previewFailureReport(
  failure: PreviewFailureInput,
  at: { place: StoryPlace; server?: Pick<StoryServer, "name"> }
): PreviewFailureReport {
  const details = previewFailureDetails(failure.message)
  const code = failure.code ?? details.code
  const kind = previewFailureKind({ code, message: details.message })
  return {
    kind,
    ...failureText(kind, at),
    ...(code ? { code } : {}),
    detail: details.message,
    repairable: kind === "setup" || kind === "app",
  }
}

// The codes of a managed preview say what failed; those of a start only say
// that the app did not start, which its output may explain.
const codeKinds: Partial<Record<PreviewFailureCode, PreviewFailureKind>> = {
  INVALID_MANIFEST: "setup",
  UNSUPPORTED_CAPABILITY: "setup",
  PROVIDER_AUTH: "provider",
  PROVIDER_QUOTA: "provider",
  PROVIDER_UNAVAILABLE: "provider",
  PROVISION_FAILED: "provider",
  INTERNAL: "provider",
  SOURCE_SYNC_FAILED: "sync",
  SYNC_CONFLICT: "sync",
  PREVIEW_ACCESS_DENIED: "account",
  BUDGET_EXCEEDED: "account",
}

export function previewFailureKind({
  code,
  message,
}: PreviewFailureInput): PreviewFailureKind {
  const known = code ? codeKinds[code as PreviewFailureCode] : undefined
  if (known) return known
  // A local preview, and one on a server, only have their message.
  if (/\bVariables tab\b/.test(message)) return "variable"
  if (lockfileBehindManifest(message)) return "lockfile"
  for (const [kind, patterns] of messageKinds)
    if (patterns.some((pattern) => pattern.test(message))) return kind
  return "app"
}

const messageKinds: Array<[PreviewFailureKind, RegExp[]]> = [
  ["asleep", [/cloud sandbox is asleep/i]],
  [
    "connection",
    [
      // Blame's own sentences, when a story's machine does not answer.
      /\bThe Blame server (?:is not reachable|did not answer|connection (?:is )?closed|client is closed)/i,
      /\bThe SSH connection to the server is closed\b/i,
      /\bThe story's cloud sandbox is not reachable\b/i,
      /\bThe cloud sandbox refused the connection\b/i,
      /\bBlame couldn't reach its API\b/i,
      /^(?:Failed to fetch|fetch failed)$/i,
    ],
  ],
  ["docker-settings", [/\bThe Docker that runs this preview uses\b/]],
  [
    "docker",
    [
      /cannot connect to the docker daemon/i,
      /error during connect:.*docker/i,
      /permission denied while trying to connect to the docker/i,
      /\bdocker(?:\.exe)?: (?:command )?not found\b/i,
      /\bspawn docker(?:\.exe)? ENOENT\b/i,
      /\bDocker is not (?:running|installed|available)\b/i,
    ],
  ],
  ["disk", [/\bENOSPC\b/, /no space left on device/i]],
  ["port", [/port is already allocated/i, /Unable to allocate a local port/i]],
  [
    "files",
    [
      // Not a server refused a low port ("listen EACCES").
      /(?<!\blisten )\b(?:EACCES|EPERM|EROFS)\b/,
      /read-only file system/i,
      /\b(?:can(?:not|'t)) (?:access|create|open|remove|stat|touch|write)\b[^\n]*permission denied/i,
    ],
  ],
  ["runtime", [/\bBlame Runtime is not\b/i, /\bAnother Blame runtime\b/i]],
  [
    "network",
    [
      // A public name, or none told. A bare one is a service of the setup.
      /\b(?:EAI_AGAIN|ENOTFOUND)\b(?:\s*$|\s+[\w-]+\.[\w.-]+)/m,
      /temporary failure (?:in name )?resol/i,
      /\bERR_SOCKET_TIMEOUT\b/,
      /TLS handshake timeout/i,
      /\bdial tcp\b[^\n]*(?:i\/o timeout|no such host|network is unreachable)/i,
      /network is unreachable/i,
      /\b(?:ECONNRESET|ETIMEDOUT)\b[^\n]*\bregistry[\w.-]*\.(?:io|org|com)\b/i,
      /\bregistry[\w.-]*\.(?:io|org|com)\b[^\n]*\b(?:ECONNRESET|ETIMEDOUT|timeout)\b/i,
    ],
  ],
  // An answer of Blame's API with no code: what it says comes first.
  ["account", [/\bCloud preview request failed \(40[13]\)/]],
  ["provider", [/\bCloud preview request failed \((?:429|5\d\d)\)/]],
]

function failureText(
  kind: PreviewFailureKind,
  { place, server }: { place: StoryPlace; server?: Pick<StoryServer, "name"> }
): Pick<PreviewFailureReport, "explanation" | "title"> {
  const name = server?.name ?? "its server"
  const on =
    place === "server"
      ? `on ${name}`
      : place === "cloud"
        ? "in its sandbox"
        : "on this computer"
  switch (kind) {
    case "variable":
      return { title: "A variable is missing" }
    case "lockfile":
      return { title: "The preview waits for the lockfile" }
    case "files":
      return {
        title: "The preview can't access the story's files",
        explanation: `Its containers aren't allowed to read or write them ${on}. The project's setup isn't the cause.`,
      }
    case "disk":
      return {
        title: "There's no disk space left",
        explanation: `Free some space ${on}, then restart the preview.`,
      }
    case "docker":
      return {
        title: "Docker doesn't answer",
        explanation: `Check that Docker runs ${on}, then restart the preview.`,
      }
    case "docker-settings":
      return { title: "Docker's settings stop the preview" }
    case "port":
      return {
        title: "A port the preview needs is taken",
        explanation: `Stop the app that uses it ${on}, then restart the preview.`,
      }
    case "runtime":
      return {
        title: "Blame Runtime isn't ready",
        explanation: "Restart the preview once it is.",
      }
    case "network":
      return {
        title: "The preview couldn't download what it needs",
        explanation: `Check the network ${on}, then restart the preview.`,
      }
    case "connection":
      return {
        title:
          place === "server"
            ? `${server?.name ?? "The server"} doesn't answer`
            : place === "cloud"
              ? "Blame can't reach the cloud"
              : "Blame can't reach its API",
        explanation: "Try again once the connection is back.",
      }
    case "asleep":
      return {
        title: "The sandbox is asleep",
        explanation: "Start the preview to wake it.",
      }
    case "provider":
      return {
        title: "The cloud couldn't run the preview",
        explanation:
          "The project's setup isn't the cause. Try again in a moment.",
      }
    case "account":
      return { title: "Your account can't run this preview" }
    case "sync":
      return {
        title: "The project couldn't be sent to its sandbox",
        explanation: "Restart the preview to send it again.",
      }
    case "setup":
      return { title: "The preview's setup doesn't work" }
    case "app":
      return {
        title: `The app could not start ${placeWords(place, server).where}`,
      }
  }
}
