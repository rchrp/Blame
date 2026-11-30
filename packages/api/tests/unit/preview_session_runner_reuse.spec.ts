import { test } from '@japa/runner'
import {
  commandForSandbox,
  keepsAgentWork,
  samePublishedPorts,
  usesCurrentRunner,
} from '#services/preview_sessions/preview_session_reuse'

const sandbox = { image: 'vcr.vercel.com/blame/runner@sha256:new', runnerVersion: '0.3.2' }

test.group('Preview session runner reuse', () => {
  test('reuses a preview started with the pinned runner', ({ assert }) => {
    assert.isTrue(usesCurrentRunner({ runnerVersion: '0.3.2', imageDigest: 'sha256:new' }, sandbox))
    assert.isTrue(usesCurrentRunner({}, sandbox))
  })

  test("a sandbox with its story's work is kept, and takes a new preview setup on the same ports", ({
    assert,
  }) => {
    assert.isTrue(keepsAgentWork({ state: { sync: 'agent' } }))
    assert.isFalse(keepsAgentWork({ state: { sync: 'clean' } }))
    const plan = (...ports: number[]) =>
      ({
        networking: { gatewayListeners: ports.map((sandboxPort) => ({ sandboxPort })) },
      }) as never
    assert.isTrue(samePublishedPorts(plan(43_000, 43_001), plan(43_001, 43_000)))
    assert.isFalse(samePublishedPorts(plan(43_000), plan(43_000, 43_001)))
  })

  test("stopping a preview or closing the app never puts an open story's agent to sleep", ({
    assert,
  }) => {
    const agent = { state: { sync: 'agent' } }
    const preview = { state: { sync: 'clean' } }
    const suspend = { type: 'suspend-host' } as const
    assert.deepEqual(commandForSandbox(suspend, agent, true), { type: 'stop-services' })
    // Its story is over, or it has only a preview: it sleeps at once.
    assert.deepEqual(commandForSandbox(suspend, agent, false), suspend)
    assert.deepEqual(commandForSandbox(suspend, preview, true), suspend)
    const resume = { type: 'resume-host' } as const
    assert.deepEqual(commandForSandbox(resume, agent, true), resume)
  })

  test('recreates a preview started with another runner', ({ assert }) => {
    assert.isFalse(usesCurrentRunner({ runnerVersion: '0.3.1' }, sandbox))
    assert.isFalse(
      usesCurrentRunner({ runnerVersion: '0.3.2', imageDigest: 'sha256:old' }, sandbox)
    )
  })
})
