// Values read from an API, shared by what shows them. A value stays as last
// read while it is read again, and a read that failed is tried again for as
// long as something shows it: an error is told, and goes once it is over.

export type Reading<T> =
  | { status: "loading" }
  | { status: "read"; value: T }
  | { status: "failed"; error: unknown }

type Entry<T> = {
  attempt: number
  load: () => Promise<T>
  reading: Reading<T>
  request?: Promise<void>
  /** Asked for again while it was being read. */
  stale: boolean
  timer?: ReturnType<typeof setTimeout>
  watchers: number
}

const loading = { status: "loading" } as const
const retryDelays = [2_000, 5_000, 15_000, 30_000]

export class Readings<T> {
  private readonly entries = new Map<string, Entry<T>>()
  private readonly listeners = new Set<() => void>()
  private readonly delays: readonly number[]

  constructor(delays: readonly number[] = retryDelays) {
    this.delays = delays
  }

  /** The last answer: the same object until it changes. */
  get(key: string | undefined): Reading<T> {
    return (key && this.entries.get(key)?.reading) || loading
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Reads it now, then again after a failure, until it is let go. */
  watch(key: string, load: () => Promise<T>) {
    let entry = this.entries.get(key)
    if (!entry) {
      entry = { attempt: 0, load, reading: loading, stale: false, watchers: 0 }
      this.entries.set(key, entry)
    }
    entry.load = load
    entry.watchers += 1
    this.read(entry)
    let watching = true
    return () => {
      if (!watching) return
      watching = false
      entry.watchers -= 1
      if (!entry.watchers) clearTimeout(entry.timer)
    }
  }

  /** It changed: read again, after the read under way if there is one. */
  refresh(key: string) {
    const entry = this.entries.get(key)
    if (!entry) return
    if (entry.request) entry.stale = true
    else this.read(entry)
  }

  // Watched by several at once, it is read once.
  private read(entry: Entry<T>) {
    if (entry.request) return
    clearTimeout(entry.timer)
    entry.stale = false
    entry.request = entry
      .load()
      .then(
        (value) => {
          entry.attempt = 0
          this.set(entry, { status: "read", value })
        },
        (error: unknown) => {
          // What was read before is still the best known.
          if (entry.reading.status !== "read")
            this.set(entry, { status: "failed", error })
          if (!entry.watchers) return
          const delay =
            this.delays[Math.min(entry.attempt, this.delays.length - 1)]
          entry.attempt += 1
          entry.timer = setTimeout(() => this.read(entry), delay)
        }
      )
      .finally(() => {
        entry.request = undefined
        if (entry.stale) this.read(entry)
      })
  }

  private set(entry: Entry<T>, reading: Reading<T>) {
    if (JSON.stringify(entry.reading) === JSON.stringify(reading)) return
    entry.reading = reading
    for (const listener of this.listeners) listener()
  }
}
