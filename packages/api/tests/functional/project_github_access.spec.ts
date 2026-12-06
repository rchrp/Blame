import GithubAppInstallation from '#models/github_app_installation'
import Project from '#models/project'
import env from '#start/env'
import { Secret } from '@adonisjs/core/helpers'
import testUtils from '@adonisjs/core/services/test_utils'
import { test } from '@japa/runner'
import { generateKeyPairSync, verify } from 'node:crypto'
import { createLicensedUser } from '#tests/helpers/create_licensed_user'

const appId = '12345'
const githubInstallationId = '987'
const issuedToken = ['ghs', 'issuedRepositoryScopedToken000000000'].join('_')
const keys = generateKeyPairSync('rsa', { modulusLength: 2048 })
const privateKey = keys.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString()

type GithubCall = { url: string; method: string; headers: Headers; body: unknown }

test.group('Project GitHub access for the agent', (group) => {
  group.setup(() => testUtils.db().truncate())
  group.each.setup(() => {
    configureGithubApp()
    return () => unconfigureGithubApp()
  })
  group.each.setup(() => testUtils.db().truncate())

  test('refuses a token for a project the user does not own', async ({ client, assert }) => {
    const owner = await createLicensedUser()
    const other = await createLicensedUser()
    const project = await linkedProject(owner.id, { agentAccess: true })
    const github = mockGithub(() => tokenResponse())
    try {
      const response = await client
        .post(`/api/v1/projects/${project.id}/github/agent-token`)
        .json({ level: 'read' })
        .loginAs(other)
      response.assertStatus(404)
      assert.notInclude(JSON.stringify(response.body()), issuedToken)
      assert.lengthOf(github.calls, 0)
    } finally {
      github.restore()
    }
  })

  test('refuses a token while GitHub access for the agent is off', async ({ client, assert }) => {
    const user = await createLicensedUser()
    const project = await linkedProject(user.id, { agentAccess: false })
    const github = mockGithub(() => tokenResponse())
    try {
      for (const level of ['read', 'write'] as const) {
        const response = await client
          .post(`/api/v1/projects/${project.id}/github/agent-token`)
          .json({ level })
          .loginAs(user)
        response.assertStatus(403)
        assert.include(JSON.stringify(response.body()), 'turned off')
      }
      assert.lengthOf(github.calls, 0)
    } finally {
      github.restore()
    }
  })

  test('refuses a token request without a read or write level', async ({ client, assert }) => {
    const user = await createLicensedUser()
    const project = await linkedProject(user.id, { agentAccess: true })
    const github = mockGithub(() => tokenResponse())
    try {
      const invalidBodies = [{}, { level: 'off' }, { level: 'admin' }]
      for (const body of invalidBodies) {
        const response = await client
          .post(`/api/v1/projects/${project.id}/github/agent-token`)
          .json(body as unknown as { level: 'read' | 'write' })
          .loginAs(user)
        response.assertStatus(422)
        assert.notInclude(JSON.stringify(response.body()), issuedToken)
      }
      assert.lengthOf(github.calls, 0)
    } finally {
      github.restore()
    }
  })

  test('asks GitHub for a read-only token limited to the repository', async ({
    client,
    assert,
  }) => {
    const user = await createLicensedUser()
    const project = await linkedProject(user.id, { agentAccess: true })
    const github = mockGithub(() => tokenResponse())
    const readOnly = {
      actions: 'read',
      checks: 'read',
      contents: 'read',
      issues: 'read',
      pull_requests: 'read',
    }
    try {
      const response = await client
        .post(`/api/v1/projects/${project.id}/github/agent-token`)
        .json({ level: 'read' })
        .loginAs(user)
      response.assertStatus(200)
      assert.equal(response.body().token, issuedToken)
      assert.deepEqual(response.body().permissions, readOnly)

      assert.lengthOf(github.calls, 1)
      assert.deepEqual(github.calls[0]!.body, { repositories: ['web'], permissions: readOnly })
    } finally {
      github.restore()
    }
  })

  test('asks GitHub for a read and write token limited to the repository with the least permissions', async ({
    client,
    assert,
  }) => {
    const user = await createLicensedUser()
    const project = await linkedProject(user.id, { agentAccess: true })
    const github = mockGithub(() => tokenResponse())
    try {
      const response = await client
        .post(`/api/v1/projects/${project.id}/github/agent-token`)
        .json({ level: 'write' })
        .loginAs(user)
      response.assertStatus(200)
      response.assertHeader('cache-control', 'no-store')
      assert.equal(response.body().token, issuedToken)
      assert.equal(response.body().repository, 'acme/web')

      assert.lengthOf(github.calls, 1)
      const call = github.calls[0]!
      assert.equal(call.method, 'POST')
      assert.equal(
        call.url,
        `https://api.github.com/app/installations/${githubInstallationId}/access_tokens`
      )
      assert.deepEqual(call.body, {
        repositories: ['web'],
        permissions: {
          checks: 'write',
          contents: 'read',
          issues: 'write',
          pull_requests: 'write',
        },
      })
      assertAppJwt(assert, call.headers)

      // Issued on demand only: the token is not kept with the project.
      const stored = await Project.findOrFail(project.id)
      assert.notInclude(JSON.stringify(stored.$attributes), issuedToken)
    } finally {
      github.restore()
    }
  })

  test('refuses a token GitHub did not limit to the repository', async ({ client }) => {
    const user = await createLicensedUser()
    const project = await linkedProject(user.id, { agentAccess: true })
    const github = mockGithub(() => tokenResponse(['web', 'billing']))
    try {
      const response = await client
        .post(`/api/v1/projects/${project.id}/github/agent-token`)
        .json({ level: 'write' })
        .loginAs(user)
      response.assertStatus(502)
    } finally {
      github.restore()
    }
  })

  test('says the feature is off when the GitHub App is not configured', async ({
    client,
    assert,
  }) => {
    unconfigureGithubApp()
    const user = await createLicensedUser()
    const project = await linkedProject(user.id, { agentAccess: true })
    const github = mockGithub(() => tokenResponse())
    try {
      const response = await client
        .post(`/api/v1/projects/${project.id}/github/agent-token`)
        .json({ level: 'write' })
        .loginAs(user)
      response.assertStatus(503)
      assert.include(JSON.stringify(response.body()), 'GITHUB_APP_ID')
      assert.lengthOf(github.calls, 0)

      const settings = await client.get(`/api/v1/projects/${project.id}/github`).loginAs(user)
      settings.assertStatus(200)
      assert.isFalse(settings.body().github.available)
    } finally {
      github.restore()
    }
  })

  test('links a repository only when the installation covers it', async ({ client, assert }) => {
    const user = await createLicensedUser()
    const project = await Project.create({ userId: user.id, name: 'Web' })
    const installation = await GithubAppInstallation.create({
      userId: user.id,
      installationId: githubInstallationId,
      accountLogin: 'acme',
    })
    let coveringInstallation = Number(githubInstallationId)
    const github = mockGithub(() => Response.json({ id: coveringInstallation }))
    try {
      const linked = await client
        .put(`/api/v1/projects/${project.id}/github/repository`)
        .json({ installationId: installation.id, owner: 'acme', name: 'web' })
        .loginAs(user)
      linked.assertStatus(200)
      assert.deepEqual(linked.body().github.repository, {
        installationId: installation.id,
        owner: 'acme',
        name: 'web',
      })
      assert.equal(github.calls[0]!.url, 'https://api.github.com/repos/acme/web/installation')
      assertAppJwt(assert, github.calls[0]!.headers)

      coveringInstallation = 1
      const elsewhere = await client
        .put(`/api/v1/projects/${project.id}/github/repository`)
        .json({ installationId: installation.id, owner: 'acme', name: 'other' })
        .loginAs(user)
      elsewhere.assertStatus(422)

      const other = await createLicensedUser()
      const otherProject = await Project.create({ userId: other.id, name: 'Other' })
      const borrowed = await client
        .put(`/api/v1/projects/${otherProject.id}/github/repository`)
        .json({ installationId: installation.id, owner: 'acme', name: 'web' })
        .loginAs(other)
      borrowed.assertStatus(404)
    } finally {
      github.restore()
    }
  })

  test("links the folder's repository from its remotes when an installation covers it", async ({
    client,
    assert,
  }) => {
    const user = await createLicensedUser()
    const project = await Project.create({ userId: user.id, name: 'Web' })
    await GithubAppInstallation.create({ userId: user.id, installationId: '1', accountLogin: 'me' })
    const installation = await GithubAppInstallation.create({
      userId: user.id,
      installationId: githubInstallationId,
      accountLogin: 'Acme',
    })
    const github = mockGithub(() => Response.json({ id: Number(githubInstallationId) }))
    try {
      const autoLink = (candidates: { owner: string; name: string }[]) =>
        client
          .post(`/api/v1/projects/${project.id}/github/repository/auto`)
          .json({ candidates })
          .loginAs(user)

      // A fork on an account without the app comes first: it is passed over.
      const linked = await autoLink([
        { owner: 'stranger', name: 'web' },
        { owner: 'acme', name: 'Web' },
      ])
      linked.assertStatus(200)
      assert.deepEqual(linked.body().autoLink, { status: 'linked', owner: 'Acme', name: 'Web' })
      assert.deepEqual(linked.body().github.repository, {
        installationId: installation.id,
        owner: 'Acme',
        name: 'Web',
      })
      assert.deepEqual(
        github.calls.map(({ url }) => url),
        ['https://api.github.com/repos/acme/Web/installation']
      )

      const again = await autoLink([{ owner: 'acme', name: 'other' }])
      assert.deepEqual(again.body().autoLink, { status: 'already', owner: 'Acme', name: 'Web' })
      assert.lengthOf(github.calls, 1)
    } finally {
      github.restore()
    }
  })

  test("says why the folder's repository could not be linked", async ({ client, assert }) => {
    const user = await createLicensedUser()
    const project = await Project.create({ userId: user.id, name: 'Web' })
    const autoLink = (candidates: { owner: string; name: string }[]) =>
      client
        .post(`/api/v1/projects/${project.id}/github/repository/auto`)
        .json({ candidates })
        .loginAs(user)
    const github = mockGithub(() => Response.json({ message: 'Not Found' }, { status: 404 }))
    try {
      assert.deepEqual((await autoLink([])).body().autoLink, { status: 'no-candidate' })
      assert.deepEqual((await autoLink([{ owner: 'acme', name: 'web' }])).body().autoLink, {
        status: 'no-installation',
        owner: 'acme',
        name: 'web',
      })
      assert.lengthOf(github.calls, 0)

      await GithubAppInstallation.create({
        userId: user.id,
        installationId: githubInstallationId,
        accountLogin: 'acme',
      })
      assert.deepEqual((await autoLink([{ owner: 'acme', name: 'web' }])).body().autoLink, {
        status: 'not-covered',
        owner: 'acme',
        name: 'web',
        accountLogin: 'acme',
      })
      const settings = await client.get(`/api/v1/projects/${project.id}/github`).loginAs(user)
      assert.isNull(settings.body().github.repository)

      ;(await autoLink([{ owner: 'acme', name: 'bad name' }])).assertStatus(422)
    } finally {
      github.restore()
    }
    unconfigureGithubApp()
    assert.deepEqual((await autoLink([{ owner: 'acme', name: 'web' }])).body().autoLink, {
      status: 'unavailable',
    })
  })

  test('a repository the person unlinked is not linked again on its own', async ({
    client,
    assert,
  }) => {
    const user = await createLicensedUser()
    const project = await linkedProject(user.id, { agentAccess: false })
    const github = mockGithub(() => Response.json({ id: Number(githubInstallationId) }))
    try {
      const autoLink = () =>
        client
          .post(`/api/v1/projects/${project.id}/github/repository/auto`)
          .json({ candidates: [{ owner: 'acme', name: 'web' }] })
          .loginAs(user)
      ;(
        await client.delete(`/api/v1/projects/${project.id}/github/repository`).loginAs(user)
      ).assertStatus(200)
      assert.deepEqual((await autoLink()).body().autoLink, { status: 'declined' })
      assert.lengthOf(github.calls, 0)

      // Linking by hand clears the refusal.
      await client
        .put(`/api/v1/projects/${project.id}/github/repository`)
        .json({ installationId: project.githubInstallationId, owner: 'acme', name: 'web' })
        .loginAs(user)
      await project.refresh()
      assert.isFalse(project.githubAutoLinkDeclined)
    } finally {
      github.restore()
    }
  })

  test('turns GitHub access for the agent on and off per project', async ({ client, assert }) => {
    const user = await createLicensedUser()
    const project = await Project.create({ userId: user.id, name: 'Web' })
    const initial = await client.get(`/api/v1/projects/${project.id}/github`).loginAs(user)
    assert.isFalse(initial.body().github.agentAccess)

    const enabled = await client
      .put(`/api/v1/projects/${project.id}/github/agent-access`)
      .json({ enabled: true })
      .loginAs(user)
    enabled.assertStatus(200)
    assert.isTrue(enabled.body().github.agentAccess)
    const stored = await Project.findOrFail(project.id)
    assert.isTrue(stored.githubAgentAccess)

    const other = await createLicensedUser()
    const refused = await client
      .put(`/api/v1/projects/${project.id}/github/agent-access`)
      .json({ enabled: false })
      .loginAs(other)
    refused.assertStatus(404)
  })

  test('connects only the installations GitHub lists for the authorizing user', async ({
    client,
    assert,
  }) => {
    const user = await createLicensedUser()
    const intent = await client.post('/api/v1/integrations/github/connect-intents').loginAs(user)
    intent.assertStatus(200)
    const url = new URL(intent.body().url)
    assert.equal(url.origin + url.pathname, 'https://github.com/login/oauth/authorize')
    assert.equal(url.searchParams.get('client_id'), 'Iv1.test')
    const state = url.searchParams.get('state')!

    const github = mockGithub((call) => {
      if (call.url === 'https://github.com/login/oauth/access_token') {
        return Response.json({ access_token: 'ghu_userAuthorizationToken' })
      }
      return Response.json({
        installations: [
          { id: Number(githubInstallationId), app_id: Number(appId), account: { login: 'acme' } },
          { id: 4, app_id: 99, account: { login: 'another-app' } },
        ],
      })
    })
    try {
      const forged = await client.get('/api/v1/integrations/github/callback').qs({
        state: 'forged',
        code: 'code',
        installation_id: githubInstallationId,
      })
      forged.assertStatus(400)
      assert.lengthOf(github.calls, 0)

      const connected = await client
        .get('/api/v1/integrations/github/callback')
        .qs({ state, code: 'code' })
      connected.assertStatus(200)
      assert.deepEqual(
        github.calls.map((call) => call.url),
        [
          'https://github.com/login/oauth/access_token',
          'https://api.github.com/user/installations?per_page=100',
        ]
      )

      const listed = await client.get('/api/v1/integrations/github/installations').loginAs(user)
      listed.assertStatus(200)
      assert.deepEqual(
        listed
          .body()
          .installations.map(({ accountLogin }: { accountLogin: string }) => accountLogin),
        ['acme']
      )
      assert.notInclude(JSON.stringify(listed.body()), 'ghu_')
    } finally {
      github.restore()
    }
  })
  test('opens the installation page to add an account', async ({ client, assert }) => {
    const user = await createLicensedUser()
    const intent = await client
      .post('/api/v1/integrations/github/connect-intents')
      .json({ install: true })
      .loginAs(user)
    intent.assertStatus(200)
    const url = new URL(intent.body().url)
    assert.equal(url.origin + url.pathname, 'https://github.com/apps/blame-test/installations/new')
    assert.isNotEmpty(url.searchParams.get('state'))
  })

  test('sends an authorization GitHub lists no installation for to the installation page, once', async ({
    client,
    assert,
  }) => {
    const user = await createLicensedUser()
    await GithubAppInstallation.create({
      userId: user.id,
      installationId: githubInstallationId,
      accountLogin: 'acme',
    })
    const intent = await client.post('/api/v1/integrations/github/connect-intents').loginAs(user)
    const state = new URL(intent.body().url).searchParams.get('state')!

    const github = mockGithub((call) =>
      call.url === 'https://github.com/login/oauth/access_token'
        ? Response.json({ access_token: 'ghu_userAuthorizationToken' })
        : Response.json({ installations: [] })
    )
    try {
      const authorized = await client
        .get('/api/v1/integrations/github/callback')
        .qs({ state, code: 'code' })
        .redirects(0)
      authorized.assertStatus(302)
      const next = new URL(authorized.header('location')!)
      assert.equal(
        next.origin + next.pathname,
        'https://github.com/apps/blame-test/installations/new'
      )
      assert.deepEqual([...next.searchParams.keys()], ['state'])
      assert.equal(next.searchParams.get('state'), state)
      assert.lengthOf(await GithubAppInstallation.query().where('userId', user.id), 0)

      const installed = await client
        .get('/api/v1/integrations/github/callback')
        .qs({ state, code: 'code', setup_action: 'install' })
        .redirects(0)
      installed.assertStatus(200)
      assert.include(installed.text(), 'did not list any installation')
    } finally {
      github.restore()
    }
  })
})

function configureGithubApp() {
  env.set('GITHUB_APP_ID', appId)
  env.set('GITHUB_APP_PRIVATE_KEY', new Secret(privateKey))
  env.set('GITHUB_APP_CLIENT_ID', 'Iv1.test')
  env.set('GITHUB_APP_CLIENT_SECRET', new Secret('client-secret'))
  env.set('GITHUB_APP_SLUG', 'blame-test')
}

function unconfigureGithubApp() {
  for (const key of [
    'GITHUB_APP_ID',
    'GITHUB_APP_PRIVATE_KEY',
    'GITHUB_APP_CLIENT_ID',
    'GITHUB_APP_CLIENT_SECRET',
    'GITHUB_APP_SLUG',
  ] as const) {
    env.set(key, undefined)
    delete process.env[key]
  }
}

async function linkedProject(userId: string, options: { agentAccess: boolean }) {
  const installation = await GithubAppInstallation.create({
    userId,
    installationId: githubInstallationId,
    accountLogin: 'acme',
  })
  return Project.create({
    userId,
    name: 'Web',
    githubInstallationId: installation.id,
    githubRepositoryOwner: 'acme',
    githubRepositoryName: 'web',
    githubAgentAccess: options.agentAccess,
  })
}

function tokenResponse(repositories = ['web']) {
  return Response.json(
    {
      token: issuedToken,
      expires_at: new Date(Date.now() + 3_600_000).toISOString(),
      permissions: { checks: 'write', contents: 'read', issues: 'write', pull_requests: 'write' },
      repositories: repositories.map((name) => ({ name, full_name: `acme/${name}` })),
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
    const call = {
      url,
      method: init?.method ?? 'GET',
      headers: new Headers(init?.headers),
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    }
    calls.push(call)
    return answer(call)
  }
  return { calls, restore: () => (globalThis.fetch = original) }
}

function assertAppJwt(
  assert: { equal(actual: unknown, expected: unknown): void; isTrue(value: unknown): void },
  headers: Headers
) {
  const [header, payload, signature] = (headers.get('authorization') ?? '')
    .replace(/^Bearer /, '')
    .split('.')
  const claims = JSON.parse(Buffer.from(payload!, 'base64url').toString())
  assert.equal(JSON.parse(Buffer.from(header!, 'base64url').toString()).alg, 'RS256')
  assert.equal(claims.iss, appId)
  assert.isTrue(claims.exp - claims.iat <= 600)
  assert.isTrue(
    verify(
      'sha256',
      Buffer.from(`${header}.${payload}`),
      keys.publicKey,
      Buffer.from(signature!, 'base64url')
    )
  )
}
