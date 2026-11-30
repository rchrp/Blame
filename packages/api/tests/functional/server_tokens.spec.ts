import Project from '#models/project'
import User from '#models/user'
import ServerTokensService from '#services/server_tokens_service'
import { Secret } from '@adonisjs/core/helpers'
import testUtils from '@adonisjs/core/services/test_utils'
import db from '@adonisjs/lucid/services/db'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import { createLicensedUser as createUser } from '../helpers/create_licensed_user.js'

// A Blame server's token, as the app mints it with its own token: in the
// account's API as in the local one, it opens what an agent's turn needs,
// never the person's keys or account, and the app can list and revoke it.
test.group('server tokens', (group) => {
  group.setup(() => testUtils.db().truncate())
  group.each.setup(() => testUtils.db().truncate())

  test("a Cloud Sandbox server resolves its story's API key, never a subscription", async ({
    client,
    assert,
  }) => {
    const user = await createUser()
    const saved = await client
      .post('/api/v1/providers/credentials')
      .loginAs(user)
      .json({ providerId: 'anthropic', apiKey: 'sk-ant-account' })
    saved.assertStatus(200)
    const cloud = (
      (
        await client.post('/api/v1/account/servers/cloud-story-1/token').loginAs(user)
      ).body() as unknown as {
        token: string
      }
    ).token
    const resolved = await client
      .post('/api/v1/providers/credentials/resolve')
      .bearerToken(cloud)
      .json({ providerId: 'anthropic' })
    resolved.assertStatus(200)
    assert.include(JSON.stringify(resolved.body()), 'sk-ant-account')
    ;(
      await client
        .post('/api/v1/providers/credentials/resolve')
        .bearerToken(cloud)
        .json({ providerId: 'chatgpt' })
    ).assertStatus(403)
  })

  test('a token offered to a server that may run replaces its own only once used', async ({
    assert,
  }) => {
    const user = await createUser()
    const tokens = new ServerTokensService()
    const works = async (token: string) =>
      Boolean(await User.accessTokens.verify(new Secret(token)))
    const running = await tokens.mint(user, 'cloud-story-1')
    assert.isTrue(await works(running))
    // It runs: it keeps its token, and the one offered goes.
    const refused = await tokens.offer(user, 'cloud-story-1')
    await refused.unused()
    assert.deepEqual([await works(running), await works(refused.token)], [true, false])
    // Another server started with it: the first one's goes.
    const lost = await tokens.offer(user, 'cloud-story-1')
    const taken = await tokens.offer(user, 'cloud-story-1')
    await taken.used()
    assert.deepEqual(
      [await works(running), await works(lost.token), await works(taken.token)],
      [false, false, true]
    )
    // What became of one is unknown: kept, then let go once nothing used it.
    const other = await tokens.mint(user, 'cloud-story-2')
    const unknown = await tokens.offer(user, 'cloud-story-1')
    await db
      .from('auth_access_tokens')
      .where('tokenable_id', user.id)
      .whereNull('last_used_at')
      .update({ created_at: DateTime.utc().minus({ hours: 1 }).toJSDate() })
    await tokens.offer(user, 'cloud-story-1')
    assert.deepEqual(
      [await works(taken.token), await works(unknown.token), await works(other)],
      [true, false, true]
    )
  })

  test('the app mints, lists and revokes a server token that opens only a turn', async ({
    client,
    assert,
  }) => {
    const user = await createUser()
    const project = await Project.create({
      userId: user.id,
      name: 'Shop',
      repositoryFingerprint: 'fingerprint-shop',
    })

    const minted = await client.post('/api/v1/account/servers/vps-1/token').loginAs(user)
    minted.assertStatus(200)
    const server = (minted.body() as unknown as { token: string }).token

    const listed = await client.get('/api/v1/account/servers').loginAs(user)
    listed.assertStatus(200)
    assert.deepEqual(
      (listed.body() as unknown as { servers: Array<{ serverId: string }> }).servers.map(
        ({ serverId }) => serverId
      ),
      ['vps-1']
    )

    const story = await client
      .post('/api/v1/projects/user-stories')
      .bearerToken(server)
      .json({ projectId: project.id, title: 'Checkout', summary: 'Pay' })
    story.assertStatus(200)
    ;(
      await client
        .get('/api/v1/projects/user-stories')
        .qs({ projectId: project.id })
        .bearerToken(server)
    ).assertStatus(200)

    for (const [method, path] of [
      ['get', '/api/v1/account/profile'],
      ['post', '/api/v1/providers/credentials/resolve'],
      ['get', '/api/v1/account/servers'],
      ['post', '/api/v1/account/servers/vps-2/token'],
    ] as const) {
      const response = await client[method](path).bearerToken(server)
      assert.equal(response.status(), 403, `${method} ${path}`)
    }

    // Minted again, the old one goes.
    const again = await client.post('/api/v1/account/servers/vps-1/token').loginAs(user)
    ;(
      await client
        .get('/api/v1/projects/user-stories')
        .qs({ projectId: project.id })
        .bearerToken(server)
    ).assertStatus(401)
    const current = (again.body() as unknown as { token: string }).token

    ;(await client.delete('/api/v1/account/servers/vps-1/token').loginAs(user)).assertStatus(204)
    ;(
      await client
        .get('/api/v1/projects/user-stories')
        .qs({ projectId: project.id })
        .bearerToken(current)
    ).assertStatus(401)
    ;(await client.post('/api/v1/account/servers/bad id!/token').loginAs(user)).assertStatus(422)
  })
})
