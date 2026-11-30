import VercelAgentServerDriver, {
  needsMoreTime,
} from '#services/sandboxes/vercel_agent_server_driver'
import { agentServerSandbox, type RuntimeHandle } from '@blame/preview-runtime'
import { test } from '@japa/runner'

const minute = 60_000

// A story's sandbox as the provider gives it, with the runner's calls kept.
function harness(options: { expiresInMs?: number; extend?: () => Promise<void> } = {}) {
  const calls: Array<[string, unknown]> = []
  const sandbox = {
    status: 'running',
    expiresAt: new Date(Date.now() + (options.expiresInMs ?? 60 * minute)),
    domain: (port: number) => `https://sb-${port}.vercel.run`,
    update: async (input: unknown) => void calls.push(['update', input]),
    extendTimeout: async (duration: number) => {
      calls.push(['extend', duration])
      await options.extend?.()
    },
  }
  const driver = new VercelAgentServerDriver({
    findSandbox: async () => sandbox,
    sandbox: async () => sandbox,
    providerCall: async (_operation: string, callback: () => Promise<unknown>) => callback(),
    networkPolicy: () => 'policy',
    capabilityPublicKey: () => 'public key',
    runnerCallWithSandbox: async (_sandbox: unknown, _handle: unknown, request: unknown) => {
      calls.push(['runner', request])
      return { running: true, started: true }
    },
  } as never)
  const handle = {
    kind: 'vercel-sandbox',
    sandboxName: 'blame-x',
    sessionId: 'session-1',
    generation: 0,
    fencingToken: 1,
    gatewayPorts: [43_000],
  } as unknown as RuntimeHandle & { gatewayPorts: number[] }
  return { calls, driver, handle }
}

test.group("A Cloud Sandbox story's agent in its Vercel sandbox", () => {
  test('starts with its session and gateway key, in a sandbox no preview prepared', async ({
    assert,
  }) => {
    const { calls, driver, handle } = harness()
    const api = { url: 'https://api.blame.so/api/v1', token: 'token' }
    const route = await driver.startAgentServer(handle, {
      api,
      storyId: 'story-1',
      routeId: 'route',
    })
    assert.deepEqual(calls.find(([kind]) => kind === 'runner')?.[1], {
      operation: 'agent-server-start',
      api,
      storyId: 'story-1',
      routeId: 'route',
      sessionId: 'session-1',
      generation: 0,
      capabilityPublicKey: 'public key',
    })
    assert.equal(route.providerUrl, `https://sb-${agentServerSandbox.gatewayPort}.vercel.run`)
    // Its port is published, and its snapshots never expire: the story's
    // work is only there.
    assert.deepEqual(calls[0], [
      'update',
      {
        ports: [43_000, agentServerSandbox.gatewayPort],
        networkPolicy: 'policy',
        snapshotExpiration: 0,
      },
    ])
    assert.include(handle.gatewayPorts, agentServerSandbox.gatewayPort)
  })

  test("the provider's time limit moves further while its agent works", async ({ assert }) => {
    const soon = harness({ expiresInMs: 10 * minute })
    assert.isTrue(await soon.driver.keepAgentSandbox(soon.handle))
    assert.deepEqual(soon.calls, [['extend', 30 * minute]])
    const later = harness()
    assert.isFalse(await later.driver.keepAgentSandbox(later.handle))
    assert.deepEqual(later.calls, [])
    // At the plan's own maximum, the turn goes on until then.
    const atLimit = harness({
      expiresInMs: minute,
      extend: () => Promise.reject(new Error('maximum')),
    })
    assert.isFalse(await atLimit.driver.keepAgentSandbox(atLimit.handle))
    assert.isFalse(needsMoreTime(undefined))
  })
})
