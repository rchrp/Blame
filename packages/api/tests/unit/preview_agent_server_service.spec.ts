import PreviewAgentServerService, {
  agentServerRouteId,
  cloudServerId,
} from '#services/preview_sessions/preview_agent_server_service'
import { sandboxStoppedProviderCode } from '#services/sandboxes/vercel_sandbox_support'
import { agentServerSandbox, PreviewRuntimeError, type RuntimeHandle } from '@blame/preview-runtime'
import { test } from '@japa/runner'

const sessionId = 'preview_0123456789abcdef0123456789abcdef'
const storyId = '01a2254f-a9a7-7173-9a66-33a3d1798312'
const providerUrl = 'https://sb-43901-abc.vercel.run'

// A Cloud Sandbox story's sandbox with an injected driver, lock, tokens and
// capability signer.
function harness(
  options: {
    running?: boolean
    host?: string
    owner?: string
    github?: string
    runner?: string
    /** The project its sandbox already holds, by its target branch. */
    holds?: string
    /** Where its story already merges back. */
    targetBranch?: string
    launchFails?: boolean
    /** How many launches find the sandbox stopped by its provider. */
    stopped?: number
  } = {}
) {
  let sync = 'clean'
  const held = () =>
    options.holds
      ? { storyId, branch: 'blame/kept', targetBranch: options.holds, head: 'abc' }
      : null
  const handle = {
    kind: 'vercel-sandbox',
    sandboxName: 'blame-x',
    sessionId,
    generation: 3,
    fencingToken: 1,
    gatewayPorts: [43_000],
    ...(options.github ? { agentGithubAccess: options.github } : {}),
  } as unknown as RuntimeHandle & {
    gatewayPorts: number[]
    agentGithubAccess?: string
    agentTargetBranch?: string
  }
  const calls: Array<[string, unknown]> = []
  let targetBranch = options.targetBranch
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
      agentProjectStatus: async () => held(),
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
      launchAgent: async (runtime, input) => {
        calls.push(['launch', input])
        if (options.launchFails) throw new Error('the provider did not answer')
        if (options.stopped) {
          options.stopped -= 1
          throw new PreviewRuntimeError({
            code: 'ENDPOINT_NOT_LISTENING',
            message: 'Start the cloud sandbox before its agent.',
            providerCode: sandboxStoppedProviderCode,
            retryable: true,
          })
        }
        const there = held()
        if (!there && !input.project) return { launched: false, project: null }
        if (there && input.project && input.project.targetBranch !== there.targetBranch)
          return { launched: false, project: there }
        ;(runtime as typeof handle).gatewayPorts.push(agentServerSandbox.gatewayPort)
        return {
          launched: true,
          generation: 3,
          providerUrl,
          sessionId,
          running: true,
          version: 'runner-0.3.15',
          started: !options.running,
          project: there
            ? { ...there, imported: false }
            : {
                storyId,
                branch: input.project!.branch,
                targetBranch: input.project!.targetBranch!,
                head: 'abc',
                imported: true,
              },
        }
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
          runnerVersion: options.runner,
          state: { host: options.host ?? 'running', preview: 'starting', sync },
        }) as never,
      getRuntimeHandle: async () => handle,
      latestForUserStory: async (_owner, story) =>
        story === storyId
          ? ({ id: sessionId, state: { host: options.host ?? 'running' } } as never)
          : undefined,
      setRuntimeHandle: async () => undefined,
      save: async (record) => {
        sync = record.state.sync
        calls.push(['save', { sync: record.state.sync, source: record.sourceRevision }])
      },
    },
    sessions: {
      command: async (owner, id, command) => {
        calls.push(['command', { owner, id, type: command.type }])
        return {} as never
      },
    },
    tokens: {
      mint: async (_user, serverId) => {
        calls.push(['mint', serverId])
        return 'oat_server_token'
      },
      offer: async (_user, serverId) => {
        calls.push(['offer', serverId])
        return {
          token: 'oat_offered_token',
          used: async () => void calls.push(['token used', serverId]),
          unused: async () => void calls.push(['token unused', serverId]),
        }
      },
    },
    owner: async (id) => ({ id }) as never,
    story: async (_owner, id) => (id === storyId ? { projectId: 'project-1' } : undefined),
    recordTargetBranch: async (id, branch, instead) => {
      calls.push(['target', { id, targetBranch: branch, ...(instead ? { instead } : {}) }])
      if (targetBranch !== instead) return false
      targetBranch = branch
      return true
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

  const project = {
    artifactId: 'artifact-1',
    targetBranch: 'main',
    branch: 'blame/story-1',
    gitName: 'Demo Person',
    gitEmail: 'demo@example.com',
  }
  const kinds = (calls: Array<[string, unknown]>) => calls.map(([kind]) => kind)

  test('launches a story in one request, its sandbox held and its branch known before its agent starts', async ({
    assert,
  }) => {
    const { calls, handle, service } = harness({ runner: '0.3.15' })
    const grant = await service.launch('user-1', sessionId, { githubAccess: 'write', project })
    // Nothing may replace its sandbox once its agent may work there.
    assert.deepEqual(kinds(calls).slice(0, 6), [
      'download',
      'save',
      'target',
      'offer',
      'launch',
      'token used',
    ])
    const before = calls.slice(0, kinds(calls).indexOf('launch'))
    assert.deepInclude(before, ['save', { sync: 'agent', source: undefined }])
    assert.deepInclude(before, ['target', { id: storyId, targetBranch: 'main' }])
    const { artifactId, ...source } = project
    assert.equal(artifactId, 'artifact-1')
    assert.deepEqual(calls.find(([kind]) => kind === 'launch')?.[1], {
      api: { url: 'https://api.blame.so/api/v1', token: 'oat_offered_token' },
      storyId,
      routeId: agentServerRouteId(sessionId),
      project: {
        ...source,
        downloadUrl: 'https://s3.example.test/get',
        sha256: 'a'.repeat(64),
        size: 10,
      },
    })
    assert.equal(handle.agentGithubAccess, 'write')
    assert.equal(handle.fencingToken, 9)
    assert.isTrue('started' in grant && grant.started)
    assert.notInclude(kinds(calls), 'mint')
  })

  test('a running agent reached again keeps its token and its turn', async ({ assert }) => {
    const { calls, service } = harness({ runner: '0.3.15', running: true, holds: 'main' })
    const grant = await service.launch('user-1', sessionId)
    assert.isFalse('started' in grant && grant.started)
    assert.include(kinds(calls), 'token unused')
    assert.notInclude(kinds(calls), 'token used')
    assert.notInclude(kinds(calls), 'mint')
  })

  test('a sandbox with no project asks for it, and its agent does not start', async ({
    assert,
  }) => {
    for (const runner of ['0.3.15', '0.3.14', undefined]) {
      const { calls, service } = harness({ runner })
      assert.deepEqual(await service.launch('user-1', sessionId), { needsProject: true })
      assert.notInclude(kinds(calls), 'start')
      assert.notInclude(kinds(calls), 'mint')
      assert.notInclude(kinds(calls), 'token used')
      // Nothing of its story is there: it may still be replaced.
      assert.notInclude(kinds(calls), 'save')
    }
  })

  test('a project already there from another branch is where its story merges back', async ({
    assert,
  }) => {
    const { calls, service } = harness({ runner: '0.3.15', holds: 'next' })
    await service.launch('user-1', sessionId, { project })
    const launches = calls.filter(([kind]) => kind === 'launch').map(([, input]) => input)
    assert.lengthOf(launches, 2)
    assert.notProperty(launches[1] as object, 'project')
    // Corrected before its agent starts, the second time.
    const targets = calls.slice(0, kinds(calls).lastIndexOf('launch'))
    assert.deepEqual(targets.filter(([kind]) => kind === 'target').at(-1)?.[1], {
      id: storyId,
      targetBranch: 'next',
      instead: 'main',
    })
    // A branch the person chose is never changed.
    const chosen = harness({ runner: '0.3.15', holds: 'next', targetBranch: 'main' })
    await chosen.service.launch('user-1', sessionId, { project })
    assert.isEmpty(
      chosen.calls.filter(([kind, input]) => kind === 'target' && 'instead' in (input as object))
    )
  })

  test('when what became of a launch is unknown, neither token is taken back', async ({
    assert,
  }) => {
    const { calls, service } = harness({ runner: '0.3.15', launchFails: true })
    await assert.rejects(() => service.launch('user-1', sessionId, { project }), /did not answer/)
    assert.notInclude(kinds(calls), 'token used')
    assert.notInclude(kinds(calls), 'token unused')
    assert.deepInclude(calls, ['save', { sync: 'agent', source: undefined }])
  })

  test('a sandbox with an older runner launches step by step, as before', async ({ assert }) => {
    const { calls, service } = harness({ runner: '0.3.14' })
    await service.launch('user-1', sessionId, { project })
    assert.deepEqual(
      kinds(calls).filter((kind) => ['import', 'mint', 'start', 'launch', 'offer'].includes(kind)),
      ['import', 'mint', 'start']
    )
    // Its work is held, and its branch known, before its agent starts.
    const before = calls.slice(0, kinds(calls).indexOf('start'))
    assert.deepInclude(before, ['save', { sync: 'agent', source: 'agent:abc' }])
    assert.deepInclude(before, ['target', { id: storyId, targetBranch: 'main' }])
  })

  // The API restarted during the import, or its answer was lost: the sandbox
  // has the story's project, and the account does not know it.
  test('work whose import was never recorded is held before its agent starts', async ({
    assert,
  }) => {
    for (const [runner, step] of [
      ['0.3.15', 'launch'],
      ['0.3.14', 'start'],
      [undefined, 'start'],
    ] as const) {
      const { calls, service } = harness({ runner, holds: 'main' })
      await service.launch('user-1', sessionId)
      const before = calls.slice(0, kinds(calls).indexOf(step))
      assert.deepInclude(before, ['save', { sync: 'agent', source: 'agent:abc' }])
      assert.deepInclude(before, ['target', { id: storyId, targetBranch: 'main' }])
    }
    // An older app's, or the scheduler's.
    const started = harness({ holds: 'main' })
    await started.service.start('user-1', sessionId)
    const before = started.calls.slice(0, kinds(started.calls).indexOf('start'))
    assert.deepInclude(before, ['save', { sync: 'agent', source: 'agent:abc' }])
  })

  test('a sandbox its provider stopped is woken, then launched, once', async ({ assert }) => {
    const { calls, service } = harness({ runner: '0.3.15', stopped: 1 })
    const grant = await service.launch('user-1', sessionId, { project })
    assert.isTrue('started' in grant && grant.started)
    assert.deepEqual(
      calls.filter(([kind]) => ['launch', 'command'].includes(kind)).map(([kind]) => kind),
      ['launch', 'command', 'launch']
    )
    assert.deepEqual(calls.find(([kind]) => kind === 'command')?.[1], {
      owner: 'user-1',
      id: sessionId,
      type: 'resume-host',
    })
    const still = harness({ runner: '0.3.15', stopped: 5 })
    await assert.rejects(
      () => still.service.launch('user-1', sessionId, { project }),
      /Start the cloud sandbox/
    )
    assert.lengthOf(
      still.calls.filter(([kind]) => kind === 'command'),
      1
    )
    // One the person let sleep, or another failure, wakes nothing here.
    for (const options of [{ host: 'suspended' }, { launchFails: true }]) {
      const other = harness({ runner: '0.3.15', ...options })
      await assert.rejects(() => other.service.launch('user-1', sessionId, { project }))
      assert.notInclude(kinds(other.calls), 'command')
    }
  })

  test("a story merges back where its project came from, whatever an earlier try recorded, never instead of the person's choice", async ({
    assert,
  }) => {
    const next = { ...project, targetBranch: 'next' }
    const targets = (calls: Array<[string, unknown]>) =>
      calls.filter(([kind]) => kind === 'target').map(([, input]) => input)
    const options = { runner: '0.3.15', launchFails: true }
    const retried = harness(options)
    await assert.rejects(() => retried.service.launch('user-1', sessionId, { project }))
    assert.equal(retried.handle.agentTargetBranch, 'main')
    options.launchFails = false
    await retried.service.launch('user-1', sessionId, { project: next })
    assert.deepInclude(targets(retried.calls), {
      id: storyId,
      targetBranch: 'next',
      instead: 'main',
    })
    assert.notProperty(retried.handle, 'agentTargetBranch')

    const chosen = harness({ runner: '0.3.15', targetBranch: 'main' })
    await chosen.service.launch('user-1', sessionId, { project: next })
    assert.isEmpty(targets(chosen.calls).filter((input) => 'instead' in (input as object)))
  })

  test("a project's upload is prepared while its sandbox is made, never for another person", async ({
    assert,
  }) => {
    const upload = { sha256: 'b'.repeat(64), size: 42 }
    const making = harness({ host: 'provisioning' })
    await making.service.prepareProject('user-1', sessionId, upload)
    assert.deepEqual(kinds(making.calls), ['prepare'])
    for (const options of [{ owner: 'user-2' }, { host: 'destroyed' }])
      await assert.rejects(
        () => harness(options).service.prepareProject('user-1', sessionId, upload),
        /unavailable/
      )
    await assert.rejects(
      () => harness({ owner: 'user-2', runner: '0.3.15' }).service.launch('user-1', sessionId),
      /unavailable/
    )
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
