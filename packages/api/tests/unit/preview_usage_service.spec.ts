import PreviewEvent from '#models/preview_event'
import PreviewSession from '#models/preview_session'
import PreviewUsageSample from '#models/preview_usage_sample'
import Project from '#models/project'
import User from '#models/user'
import UserStory from '#models/user_story'
import PreviewUsageService from '#services/preview_sessions/preview_usage_service'
import testUtils from '@adonisjs/core/services/test_utils'
import { initialPreviewSessionState, type RuntimeUsage } from '@blame/preview-runtime'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import { randomUUID } from 'node:crypto'

const memoryGb = 4

// A session of the database, with the counters its provider gives.
async function harness() {
  const user = await User.create({ email: `${randomUUID()}@example.com`, password: 'password123' })
  const project = await Project.create({
    userId: user.id,
    name: 'Shop',
    repositoryFingerprint: randomUUID(),
  })
  const story = await UserStory.create({
    projectId: project.id,
    startsAfter: [],
    storyNumber: 1,
    title: 'Greeting',
    summary: 'A greeting',
    status: 'in-progress',
    priority: 'Medium',
    owner: 'user',
  })
  const now = DateTime.utc()
  const session = await PreviewSession.create({
    id: `preview_${randomUUID().replaceAll('-', '')}`,
    userStoryId: story.id,
    ownerUserId: user.id,
    profile: 'vercel-compose',
    desired: '{}',
    state: JSON.stringify(initialPreviewSessionState()),
    revision: 0,
    generation: 0,
    fencingToken: 0,
    plan: '{}',
    planHash: 'hash',
    planVersion: 1,
    resourceVcpus: 2,
    resourceMemoryGb: memoryGb,
    lastActivityAt: now,
    stateChangedAt: now,
    createdAt: now,
  })
  let usage = { seconds: 0, cost: 0, at: now }
  let generation = 0
  const service = new PreviewUsageService(
    {
      getRuntimeHandle: async () => ({}) as never,
      get: async () => ({ generation, resourceSize: { vcpus: 2, memoryGb } }) as never,
    },
    new Map([
      [
        'vercel-compose',
        {
          usage: async (): Promise<RuntimeUsage> => ({
            activeCpuSeconds: 0,
            memoryGbSeconds: usage.seconds * memoryGb,
            ingressBytes: 0,
            egressBytes: 0,
            snapshotBytes: 0,
            estimatedCostUsd: usage.cost,
            observedAt: usage.at.toISO()!,
          }),
        },
      ],
    ])
  )
  return {
    session,
    service,
    /** A sample of these counters, `ago` seconds before now. */
    async read(seconds: number, cost: number, options: { ago?: number; on?: number } = {}) {
      generation = options.on ?? generation
      usage = { seconds, cost, at: DateTime.utc().minus({ seconds: options.ago ?? 10 }) }
      await service.sample(session.id, 'vercel-compose')
      return service.summary(session.id, memoryGb)
    },
    billed: async () => {
      const samples = await PreviewUsageSample.query().where('sessionId', session.id)
      return samples.reduce((total, sample) => total + Number(sample.estimatedCostUsd), 0)
    },
    event: (host: string, on: number, sequence: number) =>
      PreviewEvent.create({
        sessionId: session.id,
        generation: on,
        sequence,
        type: 'state',
        state: JSON.stringify({ ...initialPreviewSessionState(), host }),
        serviceId: null,
        stream: 'system',
        message: host,
        createdAt: DateTime.utc(),
      }),
  }
}

test.group("A preview session's usage", (group) => {
  group.each.setup(() => testUtils.db().truncate())

  test('its running time grows across reads, a sleep and a restart, up to when it was read', async ({
    assert,
  }) => {
    const { read, billed } = await harness()
    const times: number[] = []
    for (const [seconds, cost, on] of [
      [30, 0.0007, 0],
      [300, 0.007, 0],
      [320, 0.0095, 0],
      [325, 0.0096, 1],
      [900, 0.02, 1],
    ] as const) {
      const usage = await read(seconds, cost, { on, ago: 1000 - seconds })
      times.push(usage.activeSeconds)
      const observed = DateTime.utc().diff(DateTime.fromISO(usage.observedAt), 'seconds').seconds
      assert.closeTo(observed, 1000 - seconds, 2)
    }
    assert.deepEqual(times, [30, 300, 320, 325, 900])
    assert.closeTo(await billed(), 0.02, 1e-6)
  })

  test('reads at the same time bill the same cost once', async ({ assert }) => {
    const { session, service, read, billed } = await harness()
    await read(100, 0.01, { ago: 60 })
    const reading = read(200, 0.05, { ago: 0 })
    await Promise.all([
      reading,
      ...Array.from({ length: 5 }, () => service.sample(session.id, 'vercel-compose')),
    ])
    assert.closeTo(await billed(), 0.05, 1e-6)
  })

  test('another machine adds its time when one was recorded, or when none of it was', async ({
    assert,
  }) => {
    const recorded = await harness()
    await recorded.read(600, 0.3)
    await recorded.event('provisioning', 1, 1)
    assert.propertyVal(await recorded.read(5, 0.01, { on: 1 }), 'activeSeconds', 605)
    const pruned = await harness()
    await pruned.read(600, 0.3)
    assert.propertyVal(await pruned.read(5, 0.01, { on: 1 }), 'activeSeconds', 605)
    assert.closeTo(await pruned.billed(), 0.31, 1e-6)
  })

  test('a machine only woken counts once, whatever its counters say at first', async ({
    assert,
  }) => {
    const { read, event, billed } = await harness()
    await read(600, 0.3)
    await event('running', 1, 1)
    // Its provider has not added its last run yet.
    assert.propertyVal(await read(5, 0.01, { on: 1, ago: 8 }), 'activeSeconds', 600)
    assert.propertyVal(await read(650, 0.33, { on: 1, ago: 4 }), 'activeSeconds', 650)
    assert.closeTo(await billed(), 0.33, 1e-6)
  })

  test('a provider that does not answer leaves the last reading', async ({ assert }) => {
    const { session, read } = await harness()
    await read(120, 0.01)
    const failing = new PreviewUsageService(
      {
        getRuntimeHandle: async () => {
          throw new Error('no database')
        },
        get: async () => undefined,
      },
      new Map()
    )
    await failing.sample(session.id, 'vercel-compose')
    assert.propertyVal(await failing.summary(session.id, memoryGb), 'activeSeconds', 120)
  })
})
