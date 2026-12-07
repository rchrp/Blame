import env from '#start/env'
import User from '#models/user'
import db from '@adonisjs/lucid/services/db'

/**
 * Tools for the cross-account isolation test: an account that calls the API
 * over HTTP with its own token, and a snapshot of every table to tell which
 * rows a sequence of requests changed.
 */

export type Call = {
  /** The route as the router registers it, such as `GET /api/v1/projects/:projectId`. */
  route: string
  /** The path with its parameters filled in, and its query string if any. */
  path: string
  json?: unknown
  raw?: { body: string | Buffer; contentType: string }
}

export type Answer = { status: number; text: string }

export async function account(user: User) {
  const created = await User.accessTokens.create(user)
  const token = created.value!.release()
  return {
    user,
    async send(call: Call): Promise<Answer> {
      const method = call.route.split(' ')[0]
      const headers: Record<string, string> = { authorization: `Bearer ${token}` }
      let body: string | Buffer | undefined
      if (call.raw) {
        headers['content-type'] = call.raw.contentType
        body = call.raw.body
      } else if (call.json !== undefined) {
        headers['content-type'] = 'application/json'
        body = JSON.stringify(call.json)
      }
      if (process.env.CROSS_ACCOUNT_TRACE) console.error(user.id.slice(-4), method, call.path)
      try {
        const response = await fetch(`${apiOrigin()}${call.path}`, {
          method,
          headers,
          body,
          redirect: 'manual',
          signal: AbortSignal.timeout(15_000),
        })
        return { status: response.status, text: await response.text() }
      } catch (error) {
        // A route that never answers is reported like any other answer.
        return { status: 0, text: String(error) }
      }
    },
  }
}

export type Account = Awaited<ReturnType<typeof account>>

export function apiOrigin() {
  return `http://${env.get('HOST')}:${env.get('PORT')}`
}

/**
 * Lets requests reach this test's API and answers every other host with a
 * 503, so no route calls GitHub, Vercel or a sandbox runner for real.
 */
export function cutOffTheInternet() {
  const realFetch = globalThis.fetch
  const origin = new URL(apiOrigin()).origin
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.origin === origin) return realFetch(input, init)
    return new Response('{"message":"offline in tests"}', { status: 503 })
  }) as typeof fetch
  return () => {
    globalThis.fetch = realFetch
  }
}

export type Snapshot = Map<string, Set<string>>

/** Every row of every table, each row as one JSON string. */
export async function snapshot(): Promise<Snapshot> {
  const all = await db.connection().getAllTables()
  const tables = all.filter(
    (name) => !name.startsWith('adonis_schema') && !name.startsWith('sqlite_')
  )
  const result: Snapshot = new Map()
  for (const name of tables) {
    const rows = (await db.from(name).select('*')) as Array<Record<string, unknown>>
    result.set(name, new Set(rows.map((row) => JSON.stringify(row, bufferAsHex))))
  }
  return result
}

/**
 * The rows that differ between two snapshots and mention one of `ids`:
 * a row of the victim that changed or vanished, or a new row that points at
 * one of its records.
 */
export function rowsTouching(before: Snapshot, after: Snapshot, ids: string[]) {
  const found: string[] = []
  const mentions = (row: string) => ids.some((id) => row.includes(id))
  for (const [table, rows] of before) {
    const now = after.get(table) ?? new Set<string>()
    for (const row of rows) if (!now.has(row) && mentions(row)) found.push(`${table} lost ${row}`)
  }
  for (const [table, rows] of after) {
    const earlier = before.get(table) ?? new Set<string>()
    for (const row of rows)
      if (!earlier.has(row) && mentions(row)) found.push(`${table} got ${row}`)
  }
  return found
}

function bufferAsHex(_key: string, value: unknown) {
  if (value && typeof value === 'object' && (value as { type?: string }).type === 'Buffer') {
    return Buffer.from((value as { data: number[] }).data).toString('hex')
  }
  return value
}
