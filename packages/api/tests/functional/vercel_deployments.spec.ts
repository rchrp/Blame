import VercelConnection from '#models/vercel_connection'
import Project from '#models/project'
import ProjectDeployTarget from '#models/project_deploy_target'
import encryption from '@adonisjs/core/services/encryption'
import testUtils from '@adonisjs/core/services/test_utils'
import { parseDeploymentManifest } from '@blame/deploy-contract'
import { test } from '@japa/runner'
import { createHash, randomUUID } from 'node:crypto'
import { createLicensedUser } from '#tests/helpers/create_licensed_user'

test.group('Vercel deployments', (group) => {
  group.setup(() => testUtils.db().truncate())
  group.each.setup(() => testUtils.db().truncate())

  test('lists only safe installation metadata and no provider token', async ({
    client,
    assert,
  }) => {
    const user = await createLicensedUser()
    const token = 'sensitive-vercel-installation-token'
    await VercelConnection.create({
      userId: user.id,
      configurationId: 'icfg_123',
      scopeType: 'personal',
      teamId: null,
      scopeKey: 'personal',
      scopeDisplayName: 'alex',
      encryptedAccessToken: await encryption.encrypt(token),
      status: 'active',
      lastValidatedAt: null,
      removedAt: null,
    })
    const response = await client.get('/api/v1/integrations/vercel/connections').loginAs(user)
    response.assertStatus(200)
    const body = response.body()
    assert.equal(body.connections[0].scopeDisplayName, 'alex')
    assert.notInclude(JSON.stringify(body), token)
    assert.notProperty(body.connections[0], 'configurationId')
    assert.notProperty(body.connections[0], 'teamId')
  })

  test('returns empty project deployment state without touching Vercel', async ({ client }) => {
    const user = await createLicensedUser()
    const project = await Project.create({
      userId: user.id,
      name: 'Site',
      repositoryFingerprint: `sha256:${'a'.repeat(64)}`,
    })
    const projectId = project.id
    const target = await client.get(`/api/v1/projects/${projectId}/deploy-target`).loginAs(user)
    target.assertStatus(200)
    target.assertBodyContains({ target: null })
    const deployments = await client.get(`/api/v1/projects/${projectId}/deployments`).loginAs(user)
    deployments.assertStatus(200)
    deployments.assertBodyContains({ deployments: [] })
  })

  test('creates a deployment and returns where to upload its source', async ({
    client,
    assert,
  }) => {
    const user = await createLicensedUser()
    const project = await Project.create({
      userId: user.id,
      name: 'Site',
      repositoryFingerprint: `sha256:${'c'.repeat(64)}`,
    })
    const connection = await VercelConnection.create({
      userId: user.id,
      configurationId: 'icfg_456',
      scopeType: 'personal',
      teamId: null,
      scopeKey: 'personal',
      scopeDisplayName: 'alex',
      encryptedAccessToken: await encryption.encrypt('token'),
      status: 'active',
      lastValidatedAt: null,
      removedAt: null,
    })
    const manifest = parseDeploymentManifest({
      provider: 'vercel',
      rootDirectory: '.',
      framework: 'nextjs',
      requiredEnvironmentKeys: [],
      compatibility: { status: 'supported', blockers: [], warnings: [] },
    })
    const target = await ProjectDeployTarget.create({
      projectId: project.id,
      vercelConnectionId: connection.id,
      vercelProjectId: null,
      vercelProjectName: 'site',
      rootDirectory: '.',
      framework: 'nextjs',
      productionUrl: null,
      deploymentManifest: manifest,
    })
    const hash = 'd'.repeat(64)

    const response = await client
      .post(`/api/v1/projects/${project.id}/deployments`)
      .loginAs(user)
      .json({
        targetId: target.id,
        operationId: randomUUID(),
        manifest,
        snapshot: {
          sourceRevision: 'abc1234',
          sourceBranch: 'main',
          detached: false,
          workspaceHash: hash,
          manifestHash: createHash('sha256').update(JSON.stringify(manifest)).digest('hex'),
          localChangeCount: 0,
          fileCount: 1,
          sourceBytes: 10,
        },
        archive: { sha256: hash, size: 5 },
      } as never)

    response.assertStatus(200)
    const body = response.body() as { deployment: { status: string }; upload: { url: string } }
    assert.equal(body.deployment.status, 'uploading_source')
    assert.isString(body.upload.url)
  })

  test('protects deployment state from another user', async ({ client }) => {
    const owner = await createLicensedUser()
    const other = await createLicensedUser()
    const project = await Project.create({
      userId: owner.id,
      name: 'Private site',
      repositoryFingerprint: `sha256:${'b'.repeat(64)}`,
    })
    const response = await client.get(`/api/v1/projects/${project.id}/deployments`).loginAs(other)
    response.assertStatus(403)
  })
})
