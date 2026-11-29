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
  runnerId: string
  session?: string | null
  worktree?: string | null
  targetBranch?: string | null
}

export type StoryServersClient = {
  list(): Promise<StoryServerView[]>
  // A host as the person's SSH config names it (`my-vps`, `me@my-vps`).
  add(input: { host: string; name?: string }): Promise<StoryServerView[]>
  remove(host: string): Promise<StoryServerView[]>
  // Every story of the project that names a server: the others no longer do.
  place(
    placements: StoryServerPlacement[],
    projectId?: string | null
  ): Promise<null>
  onChanged(callback: (servers: StoryServerView[]) => void): () => void
}
