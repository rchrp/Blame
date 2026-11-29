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
function harness(options: { running?: boolean; host?: string; owner?: string } = {}) {
  const handle = {
    kind: 'vercel-sandbox',
    sandboxName: 'blame-x',
    sessionId,
    generation: 3,
    fencingToken: 1,
    gatewayPorts: [43_000],
  } as unknown as RuntimeHandle & { gatewayPorts: number[] }
  const calls: Array<[string, unknown]> = []
  const service = new PreviewAgentServerService({
    capabilities: {
      issue: (route, ttlSeconds) => {
        calls.push(['issue', { route, ttlSeconds }])
        return { token: 'capability', expiresAt: 2_000_000_000 }
      },
    },
    driver: {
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
          state: { host: options.host ?? 'running', preview: 'starting' },
        }) as never,
      getRuntimeHandle: async () => handle,
      latestForUserStory: async (_owner, story) =>
        story === storyId ? ({ id: sessionId } as never) : undefined,
      setRuntimeHandle: async () => undefined,
    },
    tokens: {
      mint: async (_user, serverId) => {
        calls.push(['mint', serverId])
        return 'oat_server_token'
      },
    },
    owner: async (id) => ({ id }) as never,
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

  test('its server keeps the sandbox awake by story, and stops', async ({ assert }) => {
    const { calls, service } = harness()
    assert.deepEqual(await service.keepAwake('user-1', storyId), { sessionId })
    assert.deepEqual(calls.at(-1), ['lease', sessionId])
    await assert.rejects(() => service.keepAwake('user-1', 'another-story'), /no cloud sandbox/)
    assert.deepEqual(await service.stop('user-1', sessionId), { stopped: true })
    assert.deepEqual(calls.at(-1), ['stop', 9])
  })
})
