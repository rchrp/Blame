import {
  backgroundRunnerBusyProviderCode,
  backgroundRunnerCallOptions,
  effectiveSandboxTimeoutMinutes,
  handshakeFailure,
  ownedSnapshotIdForDeletion,
  providerFailure,
  providerResourceMissing,
  providerSnapshotMissing,
  retryableProviderError,
  vercelPlanLimits,
} from '#services/sandboxes/vercel_sandbox_support'
import { PreviewRuntimeError } from '@blame/preview-runtime'
import { currentWorkspaceSnapshotPolicy } from '@blame/preview-runtime/workspace-ignore'
import { test } from '@japa/runner'

test.group('The runner a sandbox has', () => {
  const pinned = {
    protocolVersion: 3,
    runnerVersion: '0.3.13',
    image: 'vcr.vercel.com/blame/runner@sha256:new',
  }
  const runner = (runnerVersion: string, protocolVersion = 3) =>
    ({
      protocolVersion,
      runnerVersion,
      imageDigest: 'unconfigured',
      capabilities: { workspaceSnapshotPolicies: [currentWorkspaceSnapshotPolicy] },
    }) as never

  test('is the pinned one, for a sandbox that can be made again', ({ assert }) => {
    const image = 'vcr.vercel.com/blame/runner@sha256:new'
    assert.isUndefined(handshakeFailure(runner('0.3.13'), image, pinned, false))
    assert.equal(
      handshakeFailure(runner('0.3.12'), image, pinned, false)?.code,
      'RUNNER_VERSION_INCOMPATIBLE'
    )
    assert.equal(
      handshakeFailure(runner('0.3.13'), 'blame/runner@sha256:old', pinned, false)?.code,
      'RUNNER_IMAGE_MISMATCH'
    )
  })

  test("may be older in a sandbox with its story's work, on the same protocol", ({ assert }) => {
    const image = 'vcr.vercel.com/blame/runner@sha256:old'
    assert.isUndefined(handshakeFailure(runner('0.3.12'), image, pinned, true))
    assert.equal(
      handshakeFailure(runner('0.3.12', 2), image, pinned, true)?.code,
      'RUNNER_PROTOCOL_INCOMPATIBLE'
    )
  })
})

test.group('Vercel sandbox provider errors', () => {
  test('reads SDK APIError response and JSON fields', ({ assert }) => {
    const error = apiError(
      403,
      'sandbox_not_enabled',
      'sfo1::request-1',
      'Access token=vcp_private and https://example.test/details are invalid'
    )
    const result = providerFailure('create', error)

    assert.instanceOf(result, PreviewRuntimeError)
    assert.equal(result.failure.code, 'PROVIDER_AUTH')
    assert.equal(result.failure.providerCode, 'sandbox_not_enabled')
    assert.equal(result.failure.correlationId, 'sfo1::request-1')
    assert.equal(
      result.failure.message,
      'Vercel Sandbox create failed: Access token=[redacted-token] and [redacted-url] are invalid'
    )
    assert.isFalse(result.failure.retryable)
    assert.isFalse(retryableProviderError(error))
  })

  test('recognizes nested retry and not-found statuses', ({ assert }) => {
    assert.isTrue(retryableProviderError(apiError(429, 'rate_limited')))
    assert.isTrue(providerResourceMissing(apiError(404, 'not_found')))
  })

  test('normalizes an expired baseline snapshot returned as a bad request', ({ assert }) => {
    const error = apiError(422, 'bad_request', undefined, 'Snapshot expired or deleted.')
    const result = providerFailure('baseline-restore', error)

    assert.equal(result.failure.code, 'PROVIDER_UNAVAILABLE')
    assert.equal(result.failure.providerCode, 'BASELINE_SNAPSHOT_NOT_FOUND')
    assert.isFalse(result.failure.retryable)
    assert.isTrue(providerSnapshotMissing(error))
    assert.isTrue(providerSnapshotMissing(result))
    assert.isFalse(
      providerSnapshotMissing(apiError(400, 'bad_request', undefined, 'Snapshot is malformed.'))
    )
    assert.isFalse(
      providerSnapshotMissing(
        apiError(500, 'internal_error', undefined, 'Snapshot temporarily unavailable.')
      )
    )
  })

  test('caps requested session duration to the configured Vercel plan', ({ assert }) => {
    assert.equal(effectiveSandboxTimeoutMinutes(60, 'hobby'), 45)
    assert.equal(effectiveSandboxTimeoutMinutes(60, 'pro'), 60)
    assert.deepEqual(vercelPlanLimits('enterprise'), {
      maxDurationMinutes: 24 * 60,
      maxVcpus: 32,
    })
  })

  test('bounds background runner inspection without delaying interactive commands', ({
    assert,
  }) => {
    assert.deepEqual(backgroundRunnerCallOptions(true), {
      busyProviderCode: backgroundRunnerBusyProviderCode,
      lockWaitSeconds: 1,
      timeoutMs: 5_000,
    })
    assert.isUndefined(backgroundRunnerCallOptions(false))
  })

  test('only deletes a snapshot owned by an inactive sandbox', ({ assert }) => {
    assert.equal(ownedSnapshotIdForDeletion('stopped', 'snap_private'), 'snap_private')
    assert.equal(ownedSnapshotIdForDeletion('failed', 'snap_private'), 'snap_private')
    assert.isUndefined(ownedSnapshotIdForDeletion('running', 'snap_shared_baseline'))
    assert.isUndefined(ownedSnapshotIdForDeletion('snapshotting', 'snap_private'))
  })
})

function apiError(status: number, code: string, requestId?: string, message?: string) {
  return {
    json: { error: { code, message } },
    response: {
      status,
      headers: {
        get: (name: string) => (name === 'x-vercel-id' ? (requestId ?? null) : null),
      },
    },
  }
}
