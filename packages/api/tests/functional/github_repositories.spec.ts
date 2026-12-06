import GithubAppInstallation from '#models/github_app_installation'
import env from '#start/env'
import { Secret } from '@adonisjs/core/helpers'
import testUtils from '@adonisjs/core/services/test_utils'
import { test } from '@japa/runner'
import { generateKeyPairSync } from 'node:crypto'
import { createLicensedUser } from '#tests/helpers/create_licensed_user'

const githubInstallationId = '987'
const issuedToken = ['ghs', 'cloneTokenForOneRepository000000000'].join('_')
const keys = generateKeyPairSync('rsa', { modulusLength: 2048 })
const privateKey = keys.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString()

type GithubCall = { url: string; method: string; headers: Headers; body: unknown }

test.group('GitHub repositories to clone', (group) => {
  group.each.setup(() => {
    env.set('GITHUB_APP_ID', '12345')
    env.set('GITHUB_APP_PRIVATE_KEY', new Secret(privateKey))
    return () => {
      env.set('GITHUB_APP_ID', undefined)
      env.set('GITHUB_APP_PRIVATE_KEY', undefined)
      delete process.env.GITHUB_APP_ID
      delete process.env.GITHUB_APP_PRIVATE_KEY
    }
  })
  group.each.setup(() => testUtils.db().truncate())

  test('lists what the installation covers, newest push first, with a metadata-only token', async ({
    client,
    assert,
  }) => {
    const user = await createLicensedUser()
    const installation = await connect(user.id)
    const github = mockGithub((call) =>
      call.method === 'POST'
        ? tokenResponse()
        : Response.json({
            total_count: 2,
            repositories: [
              repository('old', '2026-01-01T00:00:00Z'),
              { ...repository('web', '2026-12-01T00:00:00Z'), private: true, archived: true },
            ],
          })
    )
    try {
      const response = await client
        .get(`/api/v1/integrations/github/installations/${installation.id}/repositories`)
        .loginAs(user)
      response.assertStatus(200)
      assert.equal(response.body().accountLogin, 'acme')
      assert.isFalse(response.body().truncated)
      assert.deepEqual(
        response.body().repositories.map((item: { name: string }) => item.name),
        ['web', 'old']
      )
      assert.include(response.body().repositories[0], {
        owner: 'acme',
        isPrivate: true,
        archived: true,
        defaultBranch: 'main',
      })
      assert.deepEqual(github.calls[0]!.body, { permissions: { metadata: 'read' } })
      assert.equal(github.calls[1]!.headers.get('authorization'), `Bearer ${issuedToken}`)
    } finally {
      github.restore()
    }
  })

  test('issues a token that only reads the code of the chosen repository', async ({
    client,
    assert,
  }) => {
    const user = await createLicensedUser()
    const installation = await connect(user.id)
    const github = mockGithub(() => tokenResponse())
    try {
      const response = await client
        .post(`/api/v1/integrations/github/installations/${installation.id}/clone-token`)
        .json({ name: 'web' })
        .loginAs(user)
      response.assertStatus(200)
      response.assertHeader('cache-control', 'no-store')
      assert.equal(response.body().token, issuedToken)
      assert.equal(response.body().repository, 'acme/web')
      assert.deepEqual(github.calls[0]!.body, {
        repositories: ['web'],
        permissions: { contents: 'read' },
      })
    } finally {
      github.restore()
    }
  })

  test("never serves another person's installation", async ({ client, assert }) => {
    const owner = await createLicensedUser()
    const other = await createLicensedUser()
    const installation = await connect(owner.id)
    const github = mockGithub(() => tokenResponse())
    try {
      const list = await client
        .get(`/api/v1/integrations/github/installations/${installation.id}/repositories`)
        .loginAs(other)
      list.assertStatus(404)
      const token = await client
        .post(`/api/v1/integrations/github/installations/${installation.id}/clone-token`)
        .json({ name: 'web' })
        .loginAs(other)
      token.assertStatus(404)
      assert.lengthOf(github.calls, 0)
    } finally {
      github.restore()
    }
  })

  test('refuses a repository name GitHub would not accept', async ({ client, assert }) => {
    const user = await createLicensedUser()
    const installation = await connect(user.id)
    const github = mockGithub(() => tokenResponse())
    try {
      for (const name of ['', '..', 'a/b', 'a b']) {
        const response = await client
          .post(`/api/v1/integrations/github/installations/${installation.id}/clone-token`)
          .json({ name })
          .loginAs(user)
        response.assertStatus(422)
      }
      assert.lengthOf(github.calls, 0)
    } finally {
      github.restore()
    }
  })

  test('asks to reconnect when the installation lost the repository', async ({ client }) => {
    const user = await createLicensedUser()
    const installation = await connect(user.id)
    const github = mockGithub(() => Response.json({ message: 'Not Found' }, { status: 404 }))
    try {
      const response = await client
        .post(`/api/v1/integrations/github/installations/${installation.id}/clone-token`)
        .json({ name: 'web' })
        .loginAs(user)
      response.assertStatus(409)
    } finally {
      github.restore()
    }
  })
})

function connect(userId: string) {
  return GithubAppInstallation.create({
    userId,
    installationId: githubInstallationId,
    accountLogin: 'acme',
  })
}

function repository(name: string, pushedAt: string) {
  return {
    name,
    private: false,
    archived: false,
    description: null,
    default_branch: 'main',
    pushed_at: pushedAt,
    owner: { login: 'acme' },
  }
}

function tokenResponse() {
  return Response.json(
    {
      token: issuedToken,
      expires_at: new Date(Date.now() + 3_600_000).toISOString(),
      repositories: [{ name: 'web', full_name: 'acme/web' }],
    },
    { status: 201 }
  )
}

/** Replaces fetch for GitHub's hosts only; the test client keeps the real one. */
function mockGithub(answer: (call: GithubCall) => Response) {
  const original = globalThis.fetch
  const calls: GithubCall[] = []
  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input)
    if (!/^https:\/\/(api\.)?github\.com\//.test(url)) return original(input, init)
    calls.push({
      url,
      method: init?.method ?? 'GET',
      headers: new Headers(init?.headers),
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    })
    return answer(calls.at(-1)!)
  }
  return { calls, restore: () => (globalThis.fetch = original) }
}
