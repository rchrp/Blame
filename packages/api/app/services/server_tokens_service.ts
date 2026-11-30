import { serverTokenAbility } from '#lib/server_token_scope'
import User from '#models/user'
import db from '@adonisjs/lucid/services/db'
import { DateTime } from 'luxon'

export const serverTokenPrefix = 'server:'
const serverIdPattern = /^[A-Za-z0-9_-]{1,64}$/
// A server uses its token as it starts: one offered earlier than this and
// never used is no server's.
const unusedOfferMinutes = 10

/**
 * The tokens of the Blame servers a person added: one per server, named
 * `server:<id>`, opening only what an agent's turn needs
 * (`#lib/server_token_scope`). The app on the person's computer mints one
 * with its own token and gives it to the server over SSH; the app's token
 * never leaves that computer. Same in the account's API and in the local
 * one, where they outlive the local session's restarts.
 */
export default class ServerTokensService {
  static validId(serverId: unknown): serverId is string {
    return typeof serverId === 'string' && serverIdPattern.test(serverId)
  }

  /** A new token for the server, replacing the one it had. */
  async mint(user: User, serverId: string) {
    await this.revoke(user, serverId)
    const token = await User.accessTokens.create(user, [serverTokenAbility], {
      name: `${serverTokenPrefix}${serverId}`,
    })
    return token.value!.release()
  }

  /**
   * A new token next to the one the server has, for one that may run or not:
   * `used` once a server started with it, which replaces the others; else
   * `unused`, which leaves a running server its own. Neither when what
   * became of it is unknown: a later offer lets it go if nothing used it.
   */
  async offer(user: User, serverId: string) {
    await db
      .from('auth_access_tokens')
      .where('tokenable_id', user.id)
      .where('name', `${serverTokenPrefix}${serverId}`)
      .whereNull('last_used_at')
      .where('created_at', '<', DateTime.utc().minus({ minutes: unusedOfferMinutes }).toJSDate())
      .delete()
    const created = await User.accessTokens.create(user, [serverTokenAbility], {
      name: `${serverTokenPrefix}${serverId}`,
    })
    const tokens = () =>
      db
        .from('auth_access_tokens')
        .where('tokenable_id', user.id)
        .where('name', `${serverTokenPrefix}${serverId}`)
    const id = String(created.identifier)
    return {
      token: created.value!.release(),
      used: async () => void (await tokens().whereNot('id', id).delete()),
      unused: async () => void (await tokens().where('id', id).delete()),
    }
  }

  async revoke(user: User, serverId: string) {
    await db
      .from('auth_access_tokens')
      .where('tokenable_id', user.id)
      .where('name', `${serverTokenPrefix}${serverId}`)
      .delete()
  }

  /** The person's servers that hold a token, as Settings lists them. */
  async list(user: User) {
    const rows = await db
      .from('auth_access_tokens')
      .where('tokenable_id', user.id)
      .where('name', 'like', `${serverTokenPrefix}%`)
      .orderBy('created_at', 'asc')
      .select('name', 'created_at', 'last_used_at')
    return rows.map((row) => ({
      serverId: String(row.name).slice(serverTokenPrefix.length),
      createdAt: row.created_at ?? null,
      lastUsedAt: row.last_used_at ?? null,
    }))
  }
}
