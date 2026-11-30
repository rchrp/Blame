import type { GeneratedStoryTitle } from "./queued-story-title.ts"

// The titles and run configurations asked for queued stories, kept on this
// device until they are saved: a quit, a reload or a change of project
// loses none of them.

export type KeptStoryTitle = {
  projectId: string
  /** The request they are for (`requestMark`): another one asks for others. */
  request: string
  /** The run configurations to choose from. */
  configurations: string[]
  /** When they were last asked for. */
  askedAt: number
  generated?: GeneratedStoryTitle
  /** Its run configuration is saved, or the person's: its title is left. */
  configured?: boolean
  /** A try to start the story was seen to get to its worktree. */
  tried?: boolean
}

type Kept = Record<string, KeptStoryTitle>

const storageKey = "blame.queued-story-titles.v1"
// One whose project was not opened for that long is let go.
const keptForMs = 30 * 24 * 60 * 60 * 1000
// Nothing but the preview waits for its run configuration: one that takes
// longer than this leaves the project's default.
const choicePatienceMs = 30_000

export type KeptStoryTitles = ReturnType<typeof createKeptStoryTitles>

export function createKeptStoryTitles(
  storage: () => Pick<Storage, "getItem" | "setItem">
) {
  const listeners = new Set<() => void>()
  // What could not be stored is kept as long as the window.
  let unstored: Kept | undefined
  const read = (): Kept => {
    if (unstored) return unstored
    try {
      const value: unknown = JSON.parse(storage().getItem(storageKey) ?? "{}")
      if (!value || typeof value !== "object") return {}
      return Object.fromEntries(
        Object.entries(value).filter(([, kept]) => isKept(kept))
      )
    } catch {
      return {}
    }
  }
  const changed = () => {
    for (const listener of [...listeners]) listener()
  }
  const write = (next: Kept) => {
    const kept = Object.fromEntries(
      Object.entries(next).filter(
        ([, { askedAt }]) => Date.now() - askedAt < keptForMs
      )
    )
    try {
      storage().setItem(storageKey, JSON.stringify(kept))
      unstored = undefined
    } catch {
      unstored = kept
    }
    changed()
  }
  return {
    /** Another window changed them. */
    changed,
    entries: () => Object.entries(read()),
    forget(storyId: string) {
      const { [storyId]: gone, ...kept } = read()
      if (gone) write(kept)
    },
    get: (storyId: string): KeptStoryTitle | undefined => read()[storyId],
    set(storyId: string, kept: KeptStoryTitle) {
      write({ ...read(), [storyId]: kept })
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    update(storyId: string, change: Partial<KeptStoryTitle>) {
      const kept = read()
      const current = kept[storyId]
      if (current) write({ ...kept, [storyId]: { ...current, ...change } })
    },
  }
}

/** This device's, the same for each of its windows. */
export const keptStoryTitles = createKeptStoryTitles(() => localStorage)
if (typeof window !== "undefined")
  window.addEventListener("storage", ({ key }) => {
    if (key === storageKey) keptStoryTitles.changed()
  })

/**
 * The run configuration chosen for a story, which what prepares its preview
 * waits for: null when none fits, undefined when none is being chosen, when
 * it could not be, or when it takes too long.
 */
export function chosenRunConfiguration(
  titles: Pick<KeptStoryTitles, "get" | "subscribe">,
  storyId: string,
  now = Date.now()
): Promise<string | null | undefined> {
  const asked = titles.get(storyId)
  if (!asked || asked.generated) return Promise.resolve(choice(asked))
  return new Promise((resolve) => {
    const settle = (kept: KeptStoryTitle | undefined) => {
      clearTimeout(timer)
      unsubscribe()
      resolve(choice(kept))
    }
    const unsubscribe = titles.subscribe(() => {
      const kept = titles.get(storyId)
      if (!kept || kept.generated) settle(kept)
    })
    const timer = setTimeout(
      () => settle(undefined),
      Math.max(0, asked.askedAt + choicePatienceMs - now)
    )
  })
}

function choice(kept: KeptStoryTitle | undefined) {
  return kept?.generated && (kept.generated.runConfigurationId ?? null)
}

function isKept(value: unknown): value is KeptStoryTitle {
  const kept = value as Partial<KeptStoryTitle> | null
  return (
    typeof kept?.projectId === "string" &&
    typeof kept.request === "string" &&
    typeof kept.askedAt === "number" &&
    Array.isArray(kept.configurations) &&
    (kept.generated === undefined || typeof kept.generated.title === "string")
  )
}
