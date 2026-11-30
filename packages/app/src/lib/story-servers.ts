import * as React from "react"

import type {
  StoryServersClient,
  StoryServerView,
} from "@/context/platform-story-servers"

// The Blame servers a story can run on, as the desktop app knows them: one
// list for every component, read once and kept up to date by its events.
let servers: StoryServerView[] = []
// Whether they were told: until then, a server not listed may well be one.
let told = false
let watching: StoryServersClient | undefined
const listeners = new Set<() => void>()

function watch(client: StoryServersClient | undefined) {
  if (!client || watching === client) return
  watching = client
  const set = (next: StoryServerView[]) => {
    told = true
    servers = next
    for (const listener of listeners) listener()
  }
  client.onChanged(set)
  void client.list().then(set, () => undefined)
}

export function useStoryServers(client: StoryServersClient | undefined) {
  watch(client)
  return React.useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => servers,
    () => servers
  )
}

/** Whether this window was told the servers (read with `useStoryServers`). */
export function useStoryServersKnown() {
  return React.useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => told,
    () => false
  )
}

/** The server a story names, if this app knows it. */
export function storyServer(runnerId: string | null | undefined) {
  return runnerId
    ? servers.find((server) => server.runnerId === runnerId)
    : undefined
}

const runnerKey = "blame.story-runner.v1"

/** The server new stories run on by default (the last one picked), if it is still known. */
export function readStoryRunner(): string | null {
  try {
    const runner = localStorage.getItem(runnerKey)
    return runner && storyServer(runner) ? runner : null
  } catch {
    return null
  }
}

export function saveStoryRunner(runner: string | null) {
  try {
    if (runner) localStorage.setItem(runnerKey, runner)
    else localStorage.removeItem(runnerKey)
  } catch {
    // No storage (a private window): new stories stay on this computer.
  }
}
