import UserSkillConfiguration from '#models/user_skill_configuration'
import User from '#models/user'
import testUtils from '@adonisjs/core/services/test_utils'
import { test } from '@japa/runner'

const digest = 'a'.repeat(64)

const base64 = (text: string) => Buffer.from(text).toString('base64')

function skill(
  name: string,
  files = [{ path: 'SKILL.md', content: `---\nname: ${name}\n---\nDo.\n` }]
) {
  return {
    name,
    description: `${name} things`,
    digest,
    files: files.map((file) => ({ path: file.path, contentBase64: base64(file.content) })),
  }
}

test.group('user skill configurations', (group) => {
  group.setup(() => testUtils.db().truncate())
  group.each.setup(() => testUtils.db().truncate())

  test('keeps the skills of the signed-in user and gives them back', async ({ client, assert }) => {
    const user = await createUser()
    const saved = await client
      .put('/api/v1/account/skill-configurations')
      .loginAs(user)
      .json({
        skills: [
          skill('review', [
            { path: 'SKILL.md', content: '---\nname: review\n---\nReview.\n' },
            { path: 'reference/checklist.md', content: '- [ ] tests' },
          ]),
        ],
      })
    saved.assertStatus(200)
    saved.assertHeader('cache-control', 'no-store')

    const response = await client.get('/api/v1/account/skill-configurations').loginAs(user)
    response.assertStatus(200)
    assert.deepEqual(response.body().data?.skills, [
      {
        name: 'review',
        description: 'review things',
        digest,
        files: [
          { path: 'SKILL.md', contentBase64: base64('---\nname: review\n---\nReview.\n') },
          { path: 'reference/checklist.md', contentBase64: base64('- [ ] tests') },
        ],
      },
    ])

    const replaced = await client
      .put('/api/v1/account/skill-configurations')
      .loginAs(user)
      .json({ skills: [] })
    replaced.assertStatus(200)
    assert.deepEqual((await UserSkillConfiguration.findOrFail(user.id)).skills, [])
  })

  test('does not show one person the skills of another', async ({ client, assert }) => {
    const owner = await createUser()
    const other = await createUser()
    await UserSkillConfiguration.create({ userId: owner.id, skills: [skill('private')] })

    const response = await client.get('/api/v1/account/skill-configurations').loginAs(other)

    response.assertStatus(200)
    assert.isNull(response.body().data)
  })

  test('refuses paths that leave the folder, duplicate names and folders without SKILL.md', async ({
    client,
  }) => {
    const user = await createUser()
    const put = (skills: unknown[]) =>
      client.put('/api/v1/account/skill-configurations').loginAs(user).json({ skills })

    for (const path of ['../escape.md', '/etc/passwd', 'a/../../b', 'C:/x', 'a\\b'])
      (
        await put([
          skill('x', [
            { path: 'SKILL.md', content: 'x' },
            { path, content: 'y' },
          ]),
        ])
      ).assertStatus(422)
    ;(await put([skill('Review'), skill('review')])).assertStatus(422)
    ;(await put([skill('x', [{ path: 'notes.md', content: 'x' }])])).assertStatus(422)
    ;(await put([{ ...skill('x'), digest: 'not-a-digest' }])).assertStatus(422)
    ;(await put([skill('x', [{ path: 'SKILL.md', content: 'a\0b' }])])).assertStatus(422)
  })

  test('refuses a skill larger than 1 MB', async ({ client }) => {
    const user = await createUser()
    const big = 'x'.repeat(600 * 1024)
    const response = await client
      .put('/api/v1/account/skill-configurations')
      .loginAs(user)
      .json({
        skills: [
          skill('big', [
            { path: 'SKILL.md', content: big },
            { path: 'more.md', content: big },
          ]),
        ],
      })
    response.assertStatus(422)
  })

  test('needs a signed-in user', async ({ client }) => {
    const response = await client.get('/api/v1/account/skill-configurations')
    response.assertStatus(401)
  })
})

function createUser() {
  return User.create({
    email: `${crypto.randomUUID()}@example.com`,
    password: 'password123',
  })
}
