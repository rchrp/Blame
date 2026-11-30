import { previewRuntimeConfig } from '#config/preview_runtime'
import VercelSandboxDriver, {
  type SandboxProvider,
} from '#services/sandboxes/vercel_sandbox_driver'
import { bootstrapRunner, requestRunner } from '#services/sandboxes/vercel_runner_calls'
import { sandboxRunMs } from '#services/sandboxes/vercel_sandbox_support'
import {
  agentServerSandbox,
  compilePreviewManifest,
  launchesAgents,
  type ProvisionInput,
  type RuntimeHandle,
} from '@blame/preview-runtime'
import { currentWorkspaceSnapshotPolicy } from '@blame/preview-runtime/workspace-ignore'
import { test } from '@japa/runner'
import { generateKeyPairSync } from 'node:crypto'

const digest = `sha256:${'a'.repeat(64)}`
const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const agentPort = agentServerSandbox.gatewayPort

const plan = compilePreviewManifest({
  confidence: 'high',
  project: { root: '.' },
  setup: [],
  services: [
    {
      id: 'web',
      kind: 'preview',
      container: { image: 'node:22-bookworm' },
      command: 'pnpm dev',
      endpoints: [
        {
          id: 'http',
          protocol: 'http',
          port: 3000,
          healthcheck: { type: 'http', path: '/', timeoutMs: 30_000 },
        },
      ],
    },
  ],
  caches: [],
  risks: [],
  probes: [],
} as never)

function apiError(status: number, code: string) {
  return Object.assign(new Error(code), { response: { status }, json: { error: { code } } })
}

// The provider, with the sandbox it already has under the session's name, if
// any, and the runner each sandbox has.
function harness(
  options: {
    existing?: { ports: number[]; startsAgain?: boolean }
    runnerVersion?: string
    createFails?: unknown
    status?: string
  } = {}
) {
  const calls: Array<[string, unknown]> = []
  const make = (ports: number[]) => ({
    status: options.status ?? 'running',
    image: `vcr.vercel.com/blame/runner@${digest}`,
    routes: ports.map((port) => ({ port })),
    domain: (port: number) => `https://sb-${port}.vercel.run`,
    writeFiles: async (files: Array<{ path: string; content: string; mode: number }>) =>
      void calls.push(['write', files]),
    asUser: () => {
      throw new Error('looks up and changes the owner, in calls of its own')
    },
    update: async (settings: unknown) => void calls.push(['update', settings]),
    delete: async () => void calls.push(['delete', undefined]),
    runCommand: async (command: { cmd: string; args: string[] }) => {
      calls.push(['run', command])
      return {
        exitCode: 0,
        stdout: async () =>
          JSON.stringify({
            ok: true,
            result: {
              protocolVersion: 3,
              runnerVersion: options.runnerVersion ?? '0.3.15',
              imageDigest: digest,
              capabilities: { workspaceSnapshotPolicies: [currentWorkspaceSnapshotPolicy] },
            },
          }),
      }
    },
  })
  const provider = {
    create: async (settings: { ports: number[] }) => {
      calls.push(['create', settings])
      if (options.createFails) throw options.createFails
      if (options.existing) throw apiError(400, 'bad_request')
      return make(settings.ports)
    },
    get: async (input: { resume: boolean }) => {
      calls.push(['get', input.resume])
      if (!options.existing) throw apiError(404, 'not_found')
      return make(options.existing.ports)
    },
    getOrCreate: async (settings: { ports: number[]; onCreate(): Promise<void> }) => {
      calls.push(['getOrCreate', settings])
      if (options.existing?.startsAgain !== false) return make(options.existing!.ports)
      await settings.onCreate()
      return make(settings.ports)
    },
  } as unknown as SandboxProvider
  const base = previewRuntimeConfig()
  const driver = new VercelSandboxDriver(
    {
      ...base,
      workspaceEncryptionReady: true,
      capabilityPublicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
      capabilityPrivateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      sandbox: {
        ...base.sandbox,
        image: `vcr.vercel.com/blame/runner@${digest}`,
        runnerVersion: '0.3.15',
        deploymentId: 'test',
        snapshotRetentionDays: 7,
      },
    },
    undefined,
    undefined,
    async () => undefined,
    provider
  )
  const input: ProvisionInput = {
    sessionId: 'session-1',
    userStoryId: 'story-1',
    generation: 0,
    fencingToken: 7,
    plan,
    resourceSize: { vcpus: 2, memoryGb: 4 },
  }
  const provision = (more: Partial<ProvisionInput> = {}) =>
    driver.provisionHost({ ...input, ...more }) as unknown as Promise<{
      handle: RuntimeHandle & { gatewayPorts: number[] }
    }>
  const made = (kind: string) => calls.filter(([each]) => each === kind).map(([, value]) => value)
  return { calls, driver, made, provision }
}

type Settings = { ports: number[]; snapshotExpiration: number; networkPolicy: { allow: object } }

test.group('A sandbox made for a session', () => {
  test('takes two calls to its provider: made with its settings, then booted and checked', async ({
    assert,
  }) => {
    const { calls, made, provision } = harness()
    const { handle } = await provision({ agentServer: true })
    assert.deepEqual(
      calls.map(([kind]) => kind),
      ['create', 'run']
    )
    const settings = made('create')[0] as Settings
    // Its agent's port, its way out and snapshots that never expire.
    assert.include(settings.ports, agentPort)
    assert.include(handle.gatewayPorts, agentPort)
    assert.equal(settings.snapshotExpiration, 0)
    assert.include(Object.keys(settings.networkPolicy.allow), 'api.anthropic.com')
    const [script, , , request] = (made('run')[0] as { args: string[] }).args.slice(1)
    assert.match(script, /blame-sandbox-runner bootstrap .*flock .*blame-runnerctl --request/)
    assert.deepEqual(JSON.parse(request), { operation: 'handshake', fencingToken: 7 })
  })

  test("a preview's has neither its agent's port, nor its way out, nor lasting snapshots", async ({
    assert,
  }) => {
    const { made, provision } = harness()
    await provision()
    const settings = made('create')[0] as Settings
    assert.notInclude(settings.ports, agentPort)
    assert.equal(settings.snapshotExpiration, 7 * 86_400_000)
    assert.notInclude(Object.keys(settings.networkPolicy.allow), 'api.anthropic.com')
  })

  test('one an earlier try made is found, given its settings, and kept', async ({ assert }) => {
    const { made, provision } = harness({ existing: { ports: [43_000] } })
    await provision({ agentServer: true })
    assert.lengthOf(made('getOrCreate'), 1)
    assert.include((made('update')[0] as Settings).ports, agentPort)
    assert.isEmpty(made('delete'))
  })

  test("one that may have its story's work stays its agent's, and is kept whatever fails", async ({
    assert,
  }) => {
    const existing = { ports: [43_000, agentPort] }
    const older = harness({ existing, runnerVersion: '0.3.13' })
    // Found again though its session's handle was lost.
    const { handle } = await older.provision()
    assert.include(handle.gatewayPorts, agentPort)
    const settings = older.made('update')[0] as Settings
    assert.include(settings.ports, agentPort)
    assert.equal(settings.snapshotExpiration, 0)
    const broken = harness({ existing, runnerVersion: '0.3.13' })
    broken.driver.runnerCallWithSandbox = async () => {
      throw new Error('its runner fails')
    }
    await assert.rejects(() =>
      broken.provision({ source: { type: 'snapshot', snapshotId: 'snap_1' } })
    )
    assert.isEmpty(broken.made('delete'))
  })

  test('one made now, or only a preview, goes when it cannot be used', async ({ assert }) => {
    const fresh = harness({ runnerVersion: '0.3.13' })
    await assert.rejects(() => fresh.provision({ agentServer: true }), /incompatible/)
    assert.lengthOf(fresh.made('delete'), 1)
    const preview = harness({ existing: { ports: [43_000] }, runnerVersion: '0.3.13' })
    await assert.rejects(() => preview.provision(), /incompatible/)
    assert.lengthOf(preview.made('delete'), 1)
  })

  test('one that can no longer start is made again', async ({ assert }) => {
    const { made, provision } = harness({
      existing: { ports: [43_000], startsAgain: false },
    })
    await provision()
    assert.isEmpty(made('update'))
  })

  test('a provider that refuses to make one says why', async ({ assert }) => {
    const { made, provision } = harness({ createFails: apiError(402, 'payment_required') })
    await assert.rejects(() => provision(), /create failed/)
    assert.isEmpty(made('getOrCreate'))
    assert.isEmpty(made('delete'))
  })
})

test.group("A request to a sandbox's runner", () => {
  test('is written to a file of root alone when it may hold a secret, never in arguments', async ({
    assert,
  }) => {
    const { driver, made, provision } = harness()
    const { handle } = await provision()
    const sandbox = (await (driver as unknown as { provider: SandboxProvider }).provider.create({
      ports: [],
    } as never)) as never
    await driver.runnerCallWithSandbox(sandbox, handle, {
      operation: 'agent-launch',
      api: { token: 'server-token' },
    })
    const [file] = made('write')[0] as Array<{ path: string; content: string; mode: number }>
    assert.match(file!.path, /^\/run\/blame\/control\/requests\/[a-f0-9-]+\.json$/)
    assert.equal(file!.mode, 0o600)
    assert.include(file!.content, 'server-token')
    assert.notInclude(JSON.stringify(made('run')), 'server-token')
    const command = made('run').at(-1) as { cmd: string; args: string[]; sudo: boolean }
    assert.equal(command.cmd, 'flock')
    assert.include(command.args, file!.path)
    assert.isTrue(command.sudo)
  })

  test('that carries a secret can never boot a runner', async ({ assert }) => {
    await assert.rejects(
      () => bootstrapRunner({} as never, { operation: 'start-preview', fencingToken: 1 }),
      /no secret/
    )
  })

  test('says so when the runner is busy or fails to boot', async ({ assert }) => {
    const answering = (exitCode: number, output = '') =>
      ({
        runCommand: async () => ({ exitCode, stdout: async () => output }),
      }) as never
    const inspect = { operation: 'inspect', fencingToken: 1 }
    await assert.rejects(
      () => requestRunner(answering(75), inspect, { busyProviderCode: 'BUSY' }),
      /busy/
    )
    await assert.rejects(() => bootstrapRunner(answering(90), inspect), /bootstrap failed/)
    await assert.rejects(
      () =>
        requestRunner(
          answering(
            1,
            JSON.stringify({ ok: false, error: { code: 'STALE_FENCING_TOKEN', message: 'stale' } })
          ),
          inspect
        ),
      /stale/
    )
  })
})

test.group('What a sandbox has run, and what its runner can do', () => {
  test('its running time has the run it is in, and no more once that ends', ({ assert }) => {
    const now = Date.parse('2026-11-30T03:00:00.000Z')
    const run = (secondsAgo?: number, more: object = {}) => ({
      ...(secondsAgo === undefined ? {} : { startedAt: new Date(now - secondsAgo * 1000) }),
      ...more,
    })
    const ran = (status: string, totalDurationMs: number | undefined, session: object) =>
      sandboxRunMs({ status, totalDurationMs, currentSession: () => session }, now)
    assert.equal(ran('running', 12_872, run(10)), 22_872)
    assert.equal(ran('running', undefined, run(10)), 10_000)
    assert.equal(ran('running', 0, { requestedAt: new Date(now - 5_000) }), 5_000)
    // The provider's total has a run once it ended, by itself or not.
    for (const status of ['stopped', 'snapshotting', 'stopping', 'aborted', 'failed'])
      assert.equal(ran(status, 23_368, run(500)), 23_368)
    assert.equal(ran('running', 5_000, run(10, { stoppedAt: new Date(now) })), 5_000)
    // Neither a missing start nor a clock ahead takes anything back.
    assert.equal(ran('running', 5_000, {}), 5_000)
    assert.equal(ran('running', 5_000, run(-30)), 5_000)
    assert.equal(
      sandboxRunMs(
        {
          status: 'running',
          totalDurationMs: 5_000,
          currentSession: () => {
            throw new Error('none')
          },
        },
        now
      ),
      5_000
    )
  })

  test('only a runner that says it knows how launches an agent in one request', ({ assert }) => {
    for (const version of ['0.3.15', '0.3.16', '0.4.0', '1.0.0'])
      assert.isTrue(launchesAgents(version), version)
    for (const version of ['0.3.14', '0.3.2', '0.2.99', '', 'development', undefined])
      assert.isFalse(launchesAgents(version), String(version))
  })
})
