import PreviewAgentServerService, {
  agentServerRouteId,
  cloudServerId,
} from '#services/preview_sessions/preview_agent_server_service'
import { agentServerSandbox, type RuntimeHandle } from '@blame/preview-runtime'
import { test } from '@japa/runner'

const sessionId = 'preview_0123456789abcdef0123456789abcdef'
const storyId = '01a2254f-a9a7-7173-9a66-33a3d1798312'
const providerUrl = 'https://sb-43901-abc.vercel.run'

// A Cloud Sandbox story's sandbox with an injected driver, lock, tokens and
// capability signer.
function harness(
  options: { running?: boolean; host?: string; owner?: string; github?: string } = {}
) {
  const handle = {
    kind: 'vercel-sandbox',
    sandboxName: 'blame-x',
    sessionId,
    generation: 3,
    fencingToken: 1,
    gatewayPorts: [43_000],
    ...(options.github ? { agentGithubAccess: options.github } : {}),
  } as unknown as RuntimeHandle & { gatewayPorts: number[]; agentGithubAccess?: string }
  const calls: Array<[string, unknown]> = []
  const service = new PreviewAgentServerService({
    artifacts: {
      prepareProjectUpload: async (input) => {
        calls.push(['prepare', input])
        return { artifactId: 'artifact-1', url: 'https://s3.example.test/put' } as never
      },
      projectDownload: async (artifactId, owner, session) => {
        calls.push(['download', { artifactId, owner, session }])
        return { downloadUrl: 'https://s3.example.test/get', sha256: 'a'.repeat(64), size: 10 }
      },
    },
    capabilities: {
      issue: (route, ttlSeconds) => {
        calls.push(['issue', { route, ttlSeconds }])
        return { token: 'capability', expiresAt: 2_000_000_000 }
      },
    },
    driver: {
      agentProjectStatus: async () => null,
      exportAgentProject: async (_runtime, branch) => {
        calls.push(['export', branch])
        return { branch, head: 'def', sha256: 'c'.repeat(64), size: 5 }
      },
      uploadAgentProjectExport: async (_runtime, upload) => {
        calls.push(['upload', upload])
        return { uploaded: true }
      },
      importAgentProject: async (_runtime, input) => {
        calls.push(['import', input])
        return {
          storyId: input.storyId,
          branch: input.branch,
          targetBranch: input.targetBranch ?? 'trunk',
          head: 'abc',
          imported: true,
        }
      },
      keepAgentSandbox: async (runtime) => {
        calls.push(['keep', (runtime as unknown as { sandboxName: string }).sandboxName])
        return true
      },
      agentServerStatus: async () => ({ running: options.running ?? false }),
      startAgentServer: async (runtime, input) => {
        calls.push(['start', input])
        ;(runtime as typeof handle).gatewayPorts.push(agentServerSandbox.gatewayPort)
        return {
          generation: 3,
          providerUrl,
          sessionId,
          running: true,
          version: 'runner-0.3.12',
          started: !options.running,
        }
      },
      stopAgentServer: async (runtime) => {
        calls.push(['stop', runtime.fencingToken])
        return { stopped: true }
      },
    },
    lease: {
      renew: async (id) => {
        calls.push(['lease', id])
        return ''
      },
    },
    lock: { withLock: (_key, operation) => operation({ fencingToken: 9 } as never) },
    repository: {
      get: async () =>
        ({
          id: sessionId,
          ownerUserId: options.owner ?? 'user-1',
          userStoryId: storyId,
          revision: 4,
          state: { host: options.host ?? 'running', preview: 'starting', sync: 'clean' },
        }) as never,
      getRuntimeHandle: async () => handle,
      latestForUserStory: async (_owner, story) =>
        story === storyId
          ? ({ id: sessionId, state: { host: options.host ?? 'running' } } as never)
          : undefined,
      setRuntimeHandle: async () => undefined,
      save: async (record) => {
        calls.push(['save', { sync: record.state.sync, source: record.sourceRevision }])
      },
    },
    tokens: {
      mint: async (_user, serverId) => {
        calls.push(['mint', serverId])
        return 'oat_server_token'
      },
    },
    owner: async (id) => ({ id }) as never,
    story: async (_owner, id) => (id === storyId ? { projectId: 'project-1' } : undefined),
    recordTargetBranch: async (id, targetBranch) => {
      calls.push(['target', { id, targetBranch }])
    },
    github: {
      issueAgentToken: async () => ({ repository: 'me/shop', token: 'ghs_token' }) as never,
    },
    apiUrl: () => 'https://api.blame.so/api/v1',
  })
  return { calls, handle, service }
}

test.group('Cloud Sandbox agent server', () => {
  test('starts the story agent with a token of its own and grants a WebSocket capability', async ({
    assert,
  }) => {
    const { calls, handle, service } = harness()
    const grant = await service.start('user-1', sessionId)
    assert.deepEqual(
      calls.find(([kind]) => kind === 'mint'),
      ['mint', cloudServerId(storyId)]
    )
    assert.deepEqual(calls.find(([kind]) => kind === 'start')?.[1], {
      api: { url: 'https://api.blame.so/api/v1', token: 'oat_server_token' },
      storyId,
      routeId: agentServerRouteId(sessionId),
    })
    assert.equal(handle.fencingToken, 9)
    assert.deepEqual(
      calls.filter(([kind]) => kind === 'lease'),
      [['lease', sessionId]]
    )
    assert.deepEqual(grant, {
      sessionId,
      url: 'wss://sb-43901-abc.vercel.run',
      capability: 'capability',
      capabilityExpiresAt: new Date(2_000_000_000_000).toISOString(),
      version: 'runner-0.3.12',
      started: true,
    })
    const issued = calls.find(([kind]) => kind === 'issue')?.[1] as {
      route: Record<string, unknown>
      ttlSeconds: number
    }
    assert.deepEqual(issued.route, {
      sessionId,
      routeId: agentServerRouteId(sessionId),
      serviceId: agentServerSandbox.serviceId,
      endpointId: agentServerSandbox.endpointId,
      generation: 3,
    })
    assert.isAtMost(issued.ttlSeconds, 60)
  })

  test('a running agent keeps its token and its turn', async ({ assert }) => {
    const { calls, service } = harness({ running: true })
    const grant = await service.start('user-1', sessionId)
    assert.isUndefined(calls.find(([kind]) => kind === 'mint'))
    assert.notProperty(calls.find(([kind]) => kind === 'start')?.[1] as object, 'api')
    assert.isFalse(grant.started)
  })

  test("refuses another person's sandbox and one that is not awake", async ({ assert }) => {
    await assert.rejects(
      () => harness({ owner: 'user-2' }).service.start('user-1', sessionId),
      /unavailable/
    )
    await assert.rejects(
      () => harness({ host: 'suspended' }).service.start('user-1', sessionId),
      /Wake the cloud sandbox/
    )
  })

  test("uploads the story's project and clones it on its branch, for this session's story only", async ({
    assert,
  }) => {
    const { calls, service } = harness()
    await service.prepareProject('user-1', sessionId, { sha256: 'b'.repeat(64), size: 42 })
    assert.deepEqual(calls.at(-1), [
      'prepare',
      { sessionId, ownerUserId: 'user-1', sha256: 'b'.repeat(64), size: 42 },
    ])
    const imported = await service.importProject('user-1', sessionId, {
      artifactId: 'artifact-1',
      targetBranch: 'main',
      branch: 'blame/story-US-001-greeting',
    })
    assert.deepEqual(
      calls.find(([kind]) => kind === 'download'),
      ['download', { artifactId: 'artifact-1', owner: 'user-1', session: sessionId }]
    )
    assert.deepEqual(calls.find(([kind]) => kind === 'import')?.[1], {
      downloadUrl: 'https://s3.example.test/get',
      sha256: 'a'.repeat(64),
      size: 10,
      storyId,
      targetBranch: 'main',
      branch: 'blame/story-US-001-greeting',
    })
    assert.isTrue(imported.imported)
    // Told before its agent starts: where the story merges back.
    assert.deepEqual(
      calls.find(([kind]) => kind === 'target'),
      ['target', { id: storyId, targetBranch: 'main' }]
    )
    assert.deepEqual(
      calls.find(([kind]) => kind === 'save'),
      ['save', { sync: 'agent', source: 'agent:abc' }]
    )
    assert.deepEqual(await service.projectStatus('user-1', sessionId), { project: null })
    await assert.rejects(
      () =>
        harness({ owner: 'user-2' }).service.prepareProject('user-1', sessionId, {
          sha256: 'b'.repeat(64),
          size: 1,
        }),
      /unavailable/
    )
  })

  test('with no branch chosen, a project from GitHub comes on its default branch, which the story merges into', async ({
    assert,
  }) => {
    const { calls, service } = harness()
    await service.importProjectFromGithub('user-1', sessionId, {
      projectId: 'project-1',
      branch: 'blame/story-US-001',
    })
    assert.notProperty(calls.find(([kind]) => kind === 'import')?.[1] as object, 'targetBranch')
    assert.deepEqual(
      calls.find(([kind]) => kind === 'target'),
      ['target', { id: storyId, targetBranch: 'trunk' }]
    )
  })

  test('the level of GitHub access chosen at wake bounds what its server may ask', async ({
    assert,
  }) => {
    const woken = harness()
    await woken.service.start('user-1', sessionId, 'read')
    assert.equal(woken.handle.agentGithubAccess, 'read')
    const name = `server:cloud-${storyId}`
    await harness({ github: 'write' }).service.assertGithubLevel(
      'user-1',
      name,
      'project-1',
      'write'
    )
    await harness({ github: 'read' }).service.assertGithubLevel('user-1', name, 'project-1', 'read')
    await assert.rejects(
      () =>
        harness({ github: 'read' }).service.assertGithubLevel('user-1', name, 'project-1', 'write'),
      /read-only/
    )
    await assert.rejects(
      () => harness().service.assertGithubLevel('user-1', name, 'project-1', 'read'),
      /is off/
    )
    await assert.rejects(
      () =>
        harness({ github: 'write' }).service.assertGithubLevel(
          'user-1',
          name,
          'other-project',
          'read'
        ),
      /another project/
    )
    await assert.rejects(
      () =>
        harness({ github: 'write' }).service.assertGithubLevel(
          'user-1',
          'server:vps',
          'project-1',
          'read'
        ),
      /another project/
    )
  })

  test("the story's branch goes back as a download, for a project the person's computer merges", async ({
    assert,
  }) => {
    const { calls, service } = harness()
    const exported = await service.exportProject('user-1', sessionId, 'blame/story-US-001')
    assert.deepEqual(
      calls.find(([kind]) => kind === 'export'),
      ['export', 'blame/story-US-001']
    )
    assert.deepEqual(calls.find(([kind]) => kind === 'prepare')?.[1], {
      sessionId,
      ownerUserId: 'user-1',
      sha256: 'c'.repeat(64),
      size: 5,
      kind: 'project-export',
    })
    assert.deepEqual(calls.find(([kind]) => kind === 'upload')?.[1], {
      artifactId: 'artifact-1',
      url: 'https://s3.example.test/put',
    })
    assert.deepEqual(exported, {
      downloadUrl: 'https://s3.example.test/get',
      sha256: 'a'.repeat(64),
      size: 10,
      branch: 'blame/story-US-001',
      head: 'def',
    })
  })

  test('its server keeps the sandbox awake by story, and stops', async ({ assert }) => {
    const { calls, service } = harness()
    assert.deepEqual(await service.keepAwake('user-1', storyId), { sessionId })
    // Its lease, and the provider's own time limit.
    assert.deepEqual(calls.slice(-2), [
      ['lease', sessionId],
      ['keep', 'blame-x'],
    ])
    const asleep = harness({ host: 'suspended' })
    await asleep.service.keepAwake('user-1', storyId)
    assert.isUndefined(asleep.calls.find(([kind]) => kind === 'keep'))
    await assert.rejects(() => service.keepAwake('user-1', 'another-story'), /no cloud sandbox/)
    assert.deepEqual(await service.stop('user-1', sessionId), { stopped: true })
    assert.deepEqual(calls.at(-1), ['stop', 9])
  })
})
