import Project from '#models/project'
import User from '#models/user'
import testUtils from '@adonisjs/core/services/test_utils'
import { test } from '@japa/runner'

type ProjectBody = {
  data: {
    id: string
    name: string
    repositoryFingerprint: string | null
  }
}

test.group('projects', (group) => {
  group.setup(() => testUtils.db().truncate())
  group.each.setup(() => testUtils.db().truncate())

  test('reuses a legacy project without repository fingerprint', async ({ client, assert }) => {
    const user = await createUser()
    const legacyProject = await Project.create({
      name: 'Alpha',
      repositoryFingerprint: null,
      userId: user.id,
    })

    const response = await client.post('/api/v1/projects').loginAs(user).json({
      name: 'Alpha',
      repositoryFingerprint: 'git:fingerprint-alpha',
    })

    response.assertStatus(200)
    const body = response.body() as ProjectBody
    assert.equal(body.data.id, legacyProject.id)
    assert.equal(body.data.repositoryFingerprint, 'git:fingerprint-alpha')

    const projects = await Project.query().where('userId', user.id)
    assert.lengthOf(projects, 1)
  })

  test('creates a new project when the fingerprint does not match another repository', async ({
    client,
    assert,
  }) => {
    const user = await createUser()

    await Project.create({
      name: 'Alpha',
      repositoryFingerprint: null,
      userId: user.id,
    })

    const response = await client.post('/api/v1/projects').loginAs(user).json({
      name: 'Beta',
      repositoryFingerprint: 'git:fingerprint-beta',
    })

    response.assertStatus(200)
    const body = response.body() as ProjectBody
    assert.equal(body.data.name, 'Beta')
    assert.equal(body.data.repositoryFingerprint, 'git:fingerprint-beta')

    const projects = await Project.query().where('userId', user.id)
    assert.lengthOf(projects, 2)
  })

  test('a clone over HTTPS finds the project an SSH clone made, and teaches it', async ({
    client,
    assert,
  }) => {
    const user = await createUser()
    const first = await client
      .post('/api/v1/projects')
      .loginAs(user)
      .json({
        name: 'Blame',
        repositoryFingerprint: 'git:ssh-clone',
        repositoryKeys: [rootKey, originKey('ssh'), remoteKey('ssh')],
      })
    first.assertStatus(200)

    // The same code after the repository moved, cloned over HTTPS.
    const second = await client
      .post('/api/v1/projects')
      .loginAs(user)
      .json({
        name: 'Blame',
        repositoryFingerprint: 'git:https-clone',
        repositoryKeys: [rootKey, originKey('moved'), remoteKey('moved')],
      })
    second.assertStatus(200)
    assert.equal((second.body() as ProjectBody).data.id, (first.body() as ProjectBody).data.id)
    assert.lengthOf(await Project.query().where('userId', user.id), 1)

    const project = await Project.findOrFail((first.body() as ProjectBody).data.id)
    assert.includeMembers(project.repositoryKeys, [originKey('moved'), 'legacy:git:https-clone'])
    assert.equal(project.repositoryFingerprint, 'git:ssh-clone')
  })

  test('a project of an earlier version is found by its fingerprint and learns keys', async ({
    client,
    assert,
  }) => {
    const user = await createUser()
    const old = await Project.create({
      name: 'Blame',
      repositoryFingerprint: 'git:492b59c3',
      userId: user.id,
    })
    const response = await client
      .post('/api/v1/projects')
      .loginAs(user)
      .json({ name: 'Blame', repositoryFingerprint: 'git:492b59c3', repositoryKeys: [rootKey] })
    assert.equal((response.body() as ProjectBody).data.id, old.id)
    await old.refresh()
    assert.deepEqual(old.repositoryKeys, [rootKey])
  })

  test('a folder with no history keeps the project this computer knew', async ({
    client,
    assert,
  }) => {
    const user = await createUser()
    const first = await client.post('/api/v1/projects').loginAs(user).json({ name: 'Fresh' })
    const id = (first.body() as ProjectBody).data.id

    const again = await client
      .post('/api/v1/projects')
      .loginAs(user)
      .json({ name: 'Fresh', knownProjectId: id })
    assert.equal((again.body() as ProjectBody).data.id, id)

    // Another user's project id is never taken.
    const other = await createUser()
    const foreign = await client
      .post('/api/v1/projects')
      .loginAs(other)
      .json({ name: 'Fresh', knownProjectId: id })
    assert.notEqual((foreign.body() as ProjectBody).data.id, id)
  })

  test('refuses keys that are not hashed Git keys', async ({ client }) => {
    const user = await createUser()
    const response = await client
      .post('/api/v1/projects')
      .loginAs(user)
      .json({ name: 'Blame', repositoryKeys: ['origin:git@github.com:rchrp/blame'] })
    response.assertStatus(422)
  })
})

const rootKey = `root:${'a'.repeat(40)}`
const originKey = (name: string) => `origin:${hex(name)}`
const remoteKey = (name: string) => `remote:${hex(name)}`

function hex(value: string) {
  return Buffer.from(value).toString('hex').padEnd(40, '0').slice(0, 40)
}

function createUser() {
  return User.create({
    email: `${crypto.randomUUID()}@example.com`,
    password: 'password123',
  })
}
