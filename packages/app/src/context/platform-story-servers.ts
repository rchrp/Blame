import type { StoryDependency } from "@blame/agent-runtime/engine-protocol"

// Desktop: the Blame servers a story can run on, as the person added them,
// and what the app is told of the stories placed there (`runnerId`), so
// that each call about one goes to its server.
export type StoryServerView = {
  // `server:<id>`, what a story placed there names; null before it first
  // answered.
  runnerId: string | null
  host: string
  name: string
  state: "connecting" | "connected" | "unreachable"
  reason?: string
  version?: string
}

export type StoryServerPlacement = {
  storyId: string
  projectId: string
  // `server:<id>`, or `cloud:<story id>` for a Cloud Sandbox story.
  runnerId: string
  session?: string | null
  worktree?: string | null
  targetBranch?: string | null
  // A Cloud Sandbox story's: what its sandbox is woken with.
  title?: string
  branch?: string | null
  status?: string
  agentStatus?: string | null
  // The stories it starts after that are not done; a deleted one by its id.
  waitsFor?: StoryDependency[]
  consentAt?: string
}

// What a server has, and what it lacks to run the Blame server.
export type StoryServerCheck = {
  arch: "arm64" | "x64" | null
  problems: string[]
  notes: string[]
  // The Blame server version installed there, and the one this app installs.
  installed: string | null
  available: string
  docker: boolean
  // What can be set up there, the commands of each, and whether the app
  // can run them (sudo with no password); `script` is all of them.
  fixes: Array<{ id: string; label: string; command: string }>
  canFix: boolean
  script: string
}

// A model key a server keeps for its agents (never its value).
export type StoryServerKey = {
  id: string
  providerId: string
  label: string
  baseUrl: string | null
}

export type StoryServersClient = {
  list(): Promise<StoryServerView[]>
  // A host as the person's SSH config names it (`my-vps`, `me@my-vps`).
  add(input: { host: string; name?: string }): Promise<StoryServerView[]>
  remove(host: string): Promise<StoryServerView[]>
  check(host: string): Promise<StoryServerCheck>
  // Sets up what the server lacks, with sudo there, and checks it again.
  setup(host: string): Promise<StoryServerCheck>
  // Installs or updates the Blame server of this app's version there.
  install(host: string): Promise<{ version: string; notes: string[] }>
  onInstallProgress(
    callback: (progress: { host: string; text: string }) => void
  ): () => void
  keys(host: string): Promise<StoryServerKey[]>
  saveKey(input: {
    host: string
    providerId: string
    apiKey: string
    baseUrl?: string
  }): Promise<StoryServerKey[]>
  removeKey(input: { host: string; id: string }): Promise<StoryServerKey[]>
  // Every story of the project that names a server: the others no longer do.
  place(
    placements: StoryServerPlacement[],
    projectId?: string | null
  ): Promise<null>
  onChanged(callback: (servers: StoryServerView[]) => void): () => void
}
