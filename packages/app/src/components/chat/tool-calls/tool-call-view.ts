// What a tool call looks like on screen, independent of React.
//
// The collapsed row reads as a sentence: a verb, a target and a few chips
// ("Edited sync-service.ts +12 −3"). Opening it shows bodies picked for that
// tool: a diff for edits, a terminal for commands, hits for searches.

import type { WebSource } from "@blame/agent-runtime/web-research"

export type ToolCallFamily =
  | "agent"
  | "command"
  | "edit"
  | "finish"
  | "graph"
  | "list"
  | "other"
  | "plan"
  | "preview"
  | "question"
  | "read"
  | "search"
  | "skill"
  | "test"
  | "web"

export type ToolCallTone =
  | "neutral"
  | "success"
  | "danger"
  | "warning"
  | "add"
  | "remove"

export type ToolCallChip = {
  label: string
  tone?: ToolCallTone
  mono?: boolean
  title?: string
}

export type DiffLine = {
  kind: "add" | "remove" | "context" | "hunk"
  text: string
}

export type DiffFile = {
  path: string
  additions?: number
  deletions?: number
  status?: "added" | "deleted" | "modified" | "renamed"
  note?: string
  lines: DiffLine[]
}

export type SearchHit = {
  path: string
  line?: number
  kind?: string
  name?: string
  snippet?: string
}

export type TestCounts = {
  passed?: number
  failed?: number
  skipped?: number
  total?: number
}

export type ToolCallBody =
  | { type: "web-sources"; sources: WebSource[]; reading?: boolean }
  | {
      type: "code"
      path?: string
      label?: string
      startLine?: number
      text: string
      truncated?: boolean
    }
  | { type: "diff"; files: DiffFile[]; truncated?: boolean }
  | {
      type: "terminal"
      command?: string
      cwd?: string
      output?: string
      exitCode?: number
      truncated?: boolean
    }
  | { type: "search"; hits: SearchHit[]; more?: number }
  | {
      type: "files"
      files: { path: string; detail?: string; kind?: "file" | "directory" }[]
      more?: number
    }
  | { type: "tests"; counts: TestCounts; outcome?: string }
  | { type: "text"; label?: string; text: string; truncated?: boolean }
  | {
      type: "fields"
      fields: { label: string; value: string; mono?: boolean }[]
    }
  | { type: "list"; label?: string; items: string[] }
  | { type: "error"; message: string; recovery?: string }
  | { type: "screenshot"; screenshots: ScreenshotRef[]; pending?: boolean }
  // A step handed to the person: a button that opens that Settings section.
  | { type: "settings-link"; section: string }

// A screenshot stored by the desktop app, as referenced by a tool result.
export type ScreenshotRef = {
  colorScheme: "dark" | "light"
  height: number
  id: string
  mimeType: string
  pageUrl: string
  sessionId?: string
  viewport: { height: number; width: number }
  width: number
}

export type ToolCallView = {
  webSources?: WebSource[]
  family: ToolCallFamily
  // "Read", "Edited", "Ran"… or the present tense while running.
  verb: string
  target?: {
    text: string
    mono?: boolean
    title?: string
  }
  chips: ToolCallChip[]
  bodies: ToolCallBody[]
  failed: boolean
}

export type ToolCallSource = {
  toolName?: string
  input: unknown
  output: unknown
  update?: unknown
  running: boolean
  durationMs?: number
  title: string
  kind: string
  detail: string
  // An accepted finish whose summary is the turn's reply, shown under it.
  replyShown?: boolean
  // The engine recorded the call as failed (blocked, refused, cancelled),
  // whether or not its result says so in a shape a view reads.
  failed?: boolean
}
