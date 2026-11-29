import User from '#models/user'
import { deployment } from '#lib/deployment'
import LocalSessionService from '#services/local_session_service'
import type { WorkspaceBundle } from '#services/workspace_transfer_service'
import testUtils from '@adonisjs/core/services/test_utils'
import { test } from '@japa/runner'

// Run with BLAME_DEPLOYMENT=local DB_CONNECTION=sqlite, as the desktop app does.
const skipped = deployment.hostedServices ? 'Runs against the local API only' : false

const hostedRequests = [
  ['get', '/api/v1/billing'],
  ['post', '/api/v1/auth/sign-in/email'],
  ['post', '/api/v1/web/search'],
  ['get', '/api/v1/preview-sessions'],
  ['post', '/api/v1/speech/transcriptions'],
  ['post', '/api/v1/account/export'],
  ['get', '/api/v1/projects/01a19910-96a1-79a4-b933-df4ae67dd9eb/deployments'],
] as const

test.group('local API', (group) => {
  group.tap((t) => t.skip(Boolean(skipped), skipped || undefined))
  group.setup(() => testUtils.db().truncate())
  group.each.setup(() => testUtils.db().truncate())

  test('issues a token for the single local user and revokes the previous one', async ({
    client,
    assert,
  }) => {
    const sessions = new LocalSessionService()
    const first = await sessions.start()
    const second = await sessions.start()

    const revoked = await client.get('/api/v1/account/profile').bearerToken(first)
    const current = await client.get('/api/v1/account/profile').bearerToken(second)

    revoked.assertStatus(401)
    current.assertStatus(200)
    assert.equal(current.body().data.email, 'local@blame.invalid')
    assert.equal(
      await User.query()
        .count('* as total')
        .first()
        .then((row) => row?.$extras.total),
      1
    )
  })

  test('refuses requests without the local token', async ({ client }) => {
    const response = await client.get('/api/v1/projects')
    response.assertStatus(401)
  })

  test('answers that hosted services need an account', async ({ client }) => {
    const token = await new LocalSessionService().start()
    for (const [method, path] of hostedRequests) {
      const response = await client[method](path).bearerToken(token)
      response.assertStatus(403)
      response.assertBodyContains({ code: 'ACCOUNT_REQUIRED' })
    }
  })

  test('refuses hosted uploads with the same answer', async ({ client }) => {
    const token = await new LocalSessionService().start()
    const response = await client
      .post('/api/v1/attachments/uploads')
      .bearerToken(token)
      .json({
        id: '01a19910-96a1-79a4-b933-df4ae67dd9eb',
        name: 'notes.txt',
        type: 'text/plain',
        size: 4,
        checksumSha256: 'a'.repeat(64),
      })
    response.assertStatus(402)
    response.assertBodyContains({ code: 'ACCOUNT_REQUIRED', feature: 'cloud_storage' })
  })

  test('keeps projects and stories on this computer', async ({ client, assert }) => {
    const token = await new LocalSessionService().start()
    const project = await client
      .post('/api/v1/projects')
      .bearerToken(token)
      .json({ name: 'Shop', repositoryFingerprint: 'fingerprint-shop' })
    project.assertStatus(200)
    const projectId = (project.body() as { data: { id: string } }).data.id
    const story = await client
      .post('/api/v1/projects/user-stories')
      .bearerToken(token)
      .json({ projectId, title: 'Checkout', summary: 'Pay' })
    story.assertStatus(200)
    const epic = await client
      .post('/api/v1/projects/epics')
      .bearerToken(token)
      .json({ projectId, title: 'Checkout flow', settings: { askBeforeLaunch: true } })
    epic.assertStatus(200)
    const epicId = (epic.body() as unknown as { data: { id: string } }).data.id
    const dependent = await client
      .post('/api/v1/projects/user-stories')
      .bearerToken(token)
      .json({
        projectId,
        title: 'Receipt',
        summary: 'Mail it',
        epicId,
        startsAfter: [(story.body() as unknown as { data: { id: string } }).data.id],
      })
    dependent.assertStatus(200)

    const workspace = await client.get('/api/v1/account/workspace').bearerToken(token)
    workspace.assertStatus(200)
    // Only the local API registers this export: the typed client, made from
    // the hosted routes, takes it for the import that shares its path.
    const bundle = workspace.body() as unknown as { data: WorkspaceBundle }
    assert.lengthOf(bundle.data.tables.user_stories ?? [], 2)
    assert.lengthOf(bundle.data.tables.epics ?? [], 1)
  })

  test("gives a Blame server its own token, which outlives the app's and opens only a turn's needs", async ({
    client,
    assert,
  }) => {
    const sessions = new LocalSessionService()
    const desktop = await sessions.start()
    const project = await client
      .post('/api/v1/projects')
      .bearerToken(desktop)
      .json({ name: 'Shop', repositoryFingerprint: 'fingerprint-shop' })
    const projectId = (project.body() as { data: { id: string } }).data.id

    const minted = await client.post('/api/v1/account/servers/vps-1/token').bearerToken(desktop)
    minted.assertStatus(200)
    const server = (minted.body() as unknown as { token: string }).token
    // The app starts again: its own token changes, the server's stays.
    const nextDesktop = await sessions.start()
    ;(await client.get('/api/v1/account/profile').bearerToken(desktop)).assertStatus(401)

    const story = await client
      .post('/api/v1/projects/user-stories')
      .bearerToken(server)
      .json({ projectId, title: 'Checkout', summary: 'Pay' })
    story.assertStatus(200)
    const storyId = (story.body() as unknown as { data: { id: string } }).data.id
    ;(
      await client.get('/api/v1/projects/user-stories').qs({ projectId }).bearerToken(server)
    ).assertStatus(200)
    ;(
      await client
        .patch(`/api/v1/projects/user-stories/${storyId}`)
        .bearerToken(server)
        .json({ status: 'in-review' })
    ).assertStatus(200)
    ;(
      await client.get(`/api/v1/projects/${projectId}/initialization`).bearerToken(server)
    ).assertStatus(200)

    // Not the keys, the account, its settings or another server's token.
    for (const [method, path] of [
      ['get', '/api/v1/account/profile'],
      ['get', '/api/v1/account/ai-preferences'],
      ['post', '/api/v1/providers/credentials/resolve'],
      ['get', '/api/v1/account/workspace'],
      ['delete', `/api/v1/projects/user-stories/${storyId}`],
      ['post', '/api/v1/account/servers/vps-2/token'],
    ] as const) {
      const response = await client[method](path).bearerToken(server)
      assert.equal(response.status(), 403, `${method} ${path}`)
    }

    const revoked = await client
      .delete('/api/v1/account/servers/vps-1/token')
      .bearerToken(nextDesktop)
    revoked.assertStatus(204)
    ;(
      await client.get('/api/v1/projects/user-stories').qs({ projectId }).bearerToken(server)
    ).assertStatus(401)
    ;(
      await client.post('/api/v1/account/servers/bad id!/token').bearerToken(nextDesktop)
    ).assertStatus(422)
  })
})
