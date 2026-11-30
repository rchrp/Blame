import CloudAgentScheduler, {
  storyBranchName,
} from '#services/preview_sessions/cloud_agent_scheduler'
import { test } from '@japa/runner'

const story = (overrides: Record<string, unknown> = {}) =>
  ({
    id: 'story-1',
    projectId: 'project-1',
    title: 'Casual greeting',
    targetBranch: 'main',
    branch: null,
    startsAfter: [],
    ...overrides,
  }) as never

function harness(
  options: {
    session?: { host: string } | null
    imported?: boolean
    github?: boolean
    premium?: boolean
    statuses?: Record<string, string>
    manifest?: boolean
    consent?: boolean
    story?: Record<string, unknown>
  } = {}
) {
  const calls: Array<[string, unknown]> = []
  const scheduler = new CloudAgentScheduler({
    queued: async () => [story(options.story)],
    status: async (ids) => new Map(ids.map((id) => [id, options.statuses?.[id] ?? 'done'])),
    project: async () =>
      ({
        id: 'project-1',
        userId: 'user-1',
        githubAgentAccess: options.github ?? true,
        githubRepositoryName: options.github === false ? null : 'repo',
      }) as never,
    premium: {
      denial: async () =>
        options.premium === false ? ({ code: 'PREMIUM_REQUIRED' } as never) : undefined,
    },
    manifest: async () => (options.manifest === false ? null : { services: [] }),
    consent: async () => (options.consent === false ? undefined : '2026-11-01T10:00:00.000Z'),
    repository: {
      latestForUserStory: async () =>
        options.session === null
          ? undefined
          : ({ id: 'session-1', state: options.session ?? { host: 'running' } } as never),
    },
    sessions: {
      create: async (_owner, input) => {
        calls.push(['create', input])
        return {} as never
      },
      command: async (_owner, id, command) => {
        calls.push(['command', { id, command }])
        return {} as never
      },
    },
    agentServers: {
      projectStatus: async () => ({ project: options.imported ? ({} as never) : null }),
      importProjectFromGithub: async (_owner, id, input) => {
        calls.push(['import', { id, ...input }])
        return {} as never
      },
      start: async (_owner, id, level) => {
        calls.push(['start', { id, level }])
        return {} as never
      },
    },
  })
  return { calls, scheduler }
}

test.group('Cloud Sandbox stories started with no app open', () => {
  test('a queued story gets its project from GitHub, then its agent', async ({ assert }) => {
    const { calls, scheduler } = harness()
    assert.deepEqual(await scheduler.run(), [{ storyId: 'story-1', step: 'started' }])
    assert.deepEqual(calls, [
      [
        'import',
        {
          id: 'session-1',
          projectId: 'project-1',
          targetBranch: 'main',
          branch: 'blame/story-story-1-casual-greeting',
        },
      ],
      ['start', { id: 'session-1', level: 'read' }],
    ])
  })

  test('each run moves a story one step: created, woken, then started', async ({ assert }) => {
    const created = harness({ session: null })
    assert.equal((await created.scheduler.run())[0]!.step, 'created')
    assert.deepEqual(created.calls[0], [
      'create',
      {
        userStoryId: 'story-1',
        profile: 'vercel-compose',
        previewManifest: { services: [] },
        cloudUploadConsentAt: '2026-11-01T10:00:00.000Z',
        agentServer: true,
      },
    ])
    const asleep = harness({ session: { host: 'suspended' } })
    assert.equal((await asleep.scheduler.run())[0]!.step, 'waking')
    assert.deepEqual(asleep.calls, [
      ['command', { id: 'session-1', command: { type: 'resume-host' } }],
    ])
    const resuming = harness({ session: { host: 'resuming' } })
    assert.equal((await resuming.scheduler.run())[0]!.step, 'waking')
    assert.deepEqual(resuming.calls, [])
    const imported = harness({ imported: true })
    await imported.scheduler.run()
    assert.deepEqual(imported.calls, [['start', { id: 'session-1', level: 'read' }]])
  })

  test('a story waits for its stories, Blame Cloud, a preview setup, a consent or the app', async ({
    assert,
  }) => {
    const step = async (options: Parameters<typeof harness>[0]) =>
      (await harness(options).scheduler.run())[0]!.step
    assert.equal(
      await step({ story: { startsAfter: ['other'] }, statuses: { other: 'in-review' } }),
      'waiting-for-stories'
    )
    assert.equal(await step({ premium: false }), 'needs-blame-cloud')
    assert.equal(await step({ session: null, manifest: false }), 'needs-preview-setup')
    assert.equal(await step({ session: null, consent: false }), 'needs-cloud-consent')
    assert.equal(await step({ github: false }), 'waiting-for-app')
  })

  test('the branch is named as the app names it', ({ assert }) => {
    assert.equal(
      storyBranchName({ id: 's1', title: 'Casual greeting!' } as never),
      'blame/story-s1-casual-greeting'
    )
  })
})
