import { createHash, createPrivateKey, createPublicKey } from 'node:crypto'
import { currentWorkspaceSnapshotPolicy } from '@blame/preview-runtime/workspace-ignore'
import {
  agentServerSandbox,
  PreviewRuntimeError,
  type PreviewExecutionPlan,
  type RuntimeHandle,
  type RuntimeObservation,
  type RuntimeProtocolHandshake,
} from '@blame/preview-runtime'

export type VercelRuntimeHandle = {
  kind: 'vercel-sandbox'
  sandboxName: string
  sessionId: string
  generation: number
  fencingToken: number
  gatewayPorts: number[]
  resourceVcpus?: number
}

export type VercelPlan = 'hobby' | 'pro' | 'enterprise'

export type RunnerCallOptions = {
  busyProviderCode?: string
  lockWaitSeconds?: number
  timeoutMs?: number
}

export const backgroundRunnerBusyProviderCode = 'BACKGROUND_RUNNER_BUSY'

export function backgroundRunnerCallOptions(background: boolean) {
  return background
    ? {
        busyProviderCode: backgroundRunnerBusyProviderCode,
        lockWaitSeconds: 1,
        timeoutMs: 5_000,
      }
    : undefined
}

export function vercelPlanLimits(plan: VercelPlan) {
  return plan === 'hobby'
    ? { maxDurationMinutes: 45, maxVcpus: 4 }
    : plan === 'pro'
      ? { maxDurationMinutes: 24 * 60, maxVcpus: 8 }
      : { maxDurationMinutes: 24 * 60, maxVcpus: 32 }
}

export function effectiveSandboxTimeoutMinutes(requestedMinutes: number, plan: VercelPlan) {
  return Math.min(requestedMinutes, vercelPlanLimits(plan).maxDurationMinutes)
}

export function vercelHandle(handle: RuntimeHandle): VercelRuntimeHandle {
  const value = handle as unknown as Partial<VercelRuntimeHandle>
  if (
    value.kind !== 'vercel-sandbox' ||
    !value.sandboxName ||
    !value.sessionId ||
    !Number.isSafeInteger(value.fencingToken) ||
    Number(value.fencingToken) < 1
  ) {
    throw new Error('Invalid Vercel runtime handle.')
  }
  return value as VercelRuntimeHandle
}

/** A Cloud Sandbox story's sandbox: its agent's server was started in it. */
export function hasAgentServer(handle: Pick<VercelRuntimeHandle, 'gatewayPorts'>) {
  return handle.gatewayPorts.includes(agentServerSandbox.gatewayPort)
}

/** Its provider stopped a sandbox the account has as running. */
export const sandboxStoppedProviderCode = 'sandbox_stopped'

/** The same, as the provider says: what a sandbox with no handle publishes. */
export function publishesAgentServer(sandbox: { routes?: Array<{ port?: number }> }) {
  return Boolean(sandbox.routes?.some(({ port }) => port === agentServerSandbox.gatewayPort))
}

/**
 * Why a sandbox's runner cannot be used, if it cannot. A sandbox that keeps
 * its story's work is woken with the runner it was made with, whatever the
 * one pinned since, as long as they speak the same protocol: another sandbox
 * would not have that work.
 */
export function handshakeFailure(
  runner: RuntimeProtocolHandshake,
  sandboxImage: string | undefined,
  pinned: { protocolVersion: number; runnerVersion: string; image?: string },
  keepsWork: boolean
) {
  if (runner.protocolVersion !== pinned.protocolVersion) {
    return {
      code: 'RUNNER_PROTOCOL_INCOMPATIBLE',
      message: `Runner protocol ${runner.protocolVersion} is incompatible with control plane protocol ${pinned.protocolVersion}.`,
    }
  }
  if (keepsWork) return undefined
  if (runner.runnerVersion !== pinned.runnerVersion) {
    return {
      code: 'RUNNER_VERSION_INCOMPATIBLE',
      message: `Runner version ${runner.runnerVersion} is incompatible with control plane version ${pinned.runnerVersion}.`,
    }
  }
  if (!runner.capabilities.workspaceSnapshotPolicies?.includes(currentWorkspaceSnapshotPolicy)) {
    return {
      code: 'RUNNER_WORKSPACE_POLICY_INCOMPATIBLE',
      message: `Runner ${runner.runnerVersion} does not support ${currentWorkspaceSnapshotPolicy}. Publish and pin the updated sandbox runner before using cloud previews.`,
    }
  }
  if (pinned.image && sandboxImage?.split('@').at(-1) !== pinned.image.split('@')[1]) {
    return {
      code: 'RUNNER_IMAGE_MISMATCH',
      message: 'Runner image digest does not match the pinned image.',
    }
  }
  return undefined
}

export function desiredPorts(plan: PreviewExecutionPlan) {
  const ports = Array.from(
    new Set(plan.networking.gatewayListeners.map(({ sandboxPort }) => sandboxPort))
  )
  if (ports.length !== plan.networking.publishedPortCount || ports.length > 15) {
    throw new PreviewRuntimeError({
      code: 'UNSUPPORTED_CAPABILITY',
      message: 'The preview gateway port plan is invalid.',
      retryable: false,
    })
  }
  return ports
}

export function inactiveObservation(
  generation: number,
  host: RuntimeObservation['host'],
  engine: RuntimeObservation['engine']
): RuntimeObservation {
  return { host, engine, generation, services: [] }
}

/**
 * How long a sandbox has run in all, up to `now`. The provider's total has
 * its runs that ended, sleeps left out; the one it is in is added while the
 * provider says it runs (its total has it once it ends). What CPU and
 * traffic the run uses is only known then.
 */
export function sandboxRunMs(
  sandbox: {
    status: string
    totalDurationMs?: number
    currentSession(): { startedAt?: Date; requestedAt?: Date; stoppedAt?: Date }
  },
  now: number
) {
  const ended = Math.max(0, sandbox.totalDurationMs ?? 0)
  if (sandbox.status !== 'running') return ended
  try {
    const run = sandbox.currentSession()
    const startedAt = (run.startedAt ?? run.requestedAt)?.getTime()
    if (run.stoppedAt || !startedAt || !Number.isFinite(startedAt)) return ended
    return ended + Math.max(0, now - startedAt)
  } catch {
    return ended
  }
}

export function sandboxNameFor(sessionId: string) {
  return `blame-${createHash('sha256').update(sessionId).digest('hex').slice(0, 24)}`
}

export function shortTag(value: string) {
  return createHash('sha256').update(value).digest('hex').slice(0, 24)
}

export function ownedSnapshotIdForDeletion(
  status: 'pending' | 'running' | 'stopping' | 'stopped' | 'failed' | 'aborted' | 'snapshotting',
  currentSnapshotId?: string
) {
  return ['stopped', 'aborted', 'failed'].includes(status) ? currentSnapshotId : undefined
}

export function runnerFailure(code: string, message: string) {
  return new PreviewRuntimeError({
    code: /HEALTH|PROBE/.test(code) ? 'HEALTHCHECK_FAILED' : 'ENGINE_START_FAILED',
    message,
    providerCode: code,
    retryable: false,
  })
}

export function providerFailure(operation: string, error: unknown) {
  const status = providerStatus(error)
  const code =
    operation === 'baseline-restore' && providerSnapshotMissing(error)
      ? 'BASELINE_SNAPSHOT_NOT_FOUND'
      : status === 404
        ? 'SANDBOX_NOT_FOUND'
        : providerCode(error)
  const reason = providerMessage(error)
  return new PreviewRuntimeError({
    code:
      status === 401 || status === 403
        ? 'PROVIDER_AUTH'
        : status === 429
          ? 'PROVIDER_QUOTA'
          : 'PROVIDER_UNAVAILABLE',
    message: `Vercel Sandbox ${operation} failed${reason ? `: ${reason}` : '.'}`,
    providerCode: code.slice(0, 80),
    correlationId: providerRequestId(error)?.slice(0, 120),
    retryable: status === 429 || status >= 500 || status === 0,
  })
}

export function retryableProviderError(error: unknown) {
  const status = providerStatus(error)
  return (
    status === 0 ||
    status === 429 ||
    status >= 500 ||
    providerCode(error) === 'SANDBOX_SNAPSHOTTING'
  )
}

export function providerResourceMissing(error: unknown) {
  if (error instanceof PreviewRuntimeError) {
    return error.failure.providerCode === 'SANDBOX_NOT_FOUND'
  }
  return providerStatus(error) === 404 || providerCode(error).includes('NOT_FOUND')
}

export function providerSnapshotMissing(error: unknown) {
  if (error instanceof PreviewRuntimeError) {
    return error.failure.providerCode === 'BASELINE_SNAPSHOT_NOT_FOUND'
  }
  const status = providerStatus(error)
  const code = providerCode(error).toUpperCase()
  if (status === 404 || code.includes('SNAPSHOT_NOT_FOUND')) return true
  if (status < 400 || status >= 500) return false
  const message = providerMessage(error)?.toLowerCase() ?? ''
  return (
    message.includes('snapshot') &&
    ['expired', 'deleted', 'not found', 'does not exist'].some((reason) => message.includes(reason))
  )
}

function providerStatus(error: unknown) {
  const details = objectValue(error)
  const response = objectValue(details?.response)
  return Number(response?.status ?? details?.status ?? details?.statusCode ?? 0)
}

function providerCode(error: unknown) {
  const details = objectValue(error)
  const json = objectValue(details?.json)
  const bodyError = objectValue(json?.error)
  const cause = objectValue(details?.cause)
  return String(bodyError?.code ?? json?.code ?? details?.code ?? cause?.code ?? 'VERCEL_UNKNOWN')
}

function providerRequestId(error: unknown) {
  const details = objectValue(error)
  const json = objectValue(details?.json)
  const bodyError = objectValue(json?.error)
  const headers = objectValue(objectValue(details?.response)?.headers) as
    { get?: (name: string) => string | null } | undefined
  const header = headers?.get?.('x-vercel-id') ?? headers?.get?.('x-request-id')
  const value = bodyError?.requestId ?? json?.requestId ?? details?.requestId ?? header
  return typeof value === 'string' ? value : undefined
}

function providerMessage(error: unknown) {
  const details = objectValue(error)
  const json = objectValue(details?.json)
  const bodyError = objectValue(json?.error)
  const value = bodyError?.message ?? json?.message ?? details?.text
  if (typeof value !== 'string') return undefined
  const sanitized = value
    .replace(/https?:\/\/[^\s"']+/gi, '[redacted-url]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/\bvcp_[A-Za-z0-9._-]+\b/g, '[redacted-token]')
    .replace(
      /\b(access[_-]?token|api[_-]?key|password|secret)\s*[:=]\s*[^\s,;]+/gi,
      '$1=[redacted]'
    )
    .replace(/\s+/g, ' ')
    .trim()
  return sanitized ? sanitized.slice(0, 240) : undefined
}

function objectValue(value: unknown) {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined
}

export function delay(milliseconds: number) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

export function capabilityKeysMatch(publicPem: string | undefined, privatePem: string | undefined) {
  if (!publicPem || !privatePem) return false
  try {
    const privateKey = createPrivateKey(privatePem)
    const publicKey = createPublicKey(publicPem)
    if (privateKey.asymmetricKeyType !== 'ed25519' || publicKey.asymmetricKeyType !== 'ed25519') {
      return false
    }
    const expected = createPublicKey(privateKey).export({ type: 'spki', format: 'der' })
    const actual = publicKey.export({ type: 'spki', format: 'der' })
    return expected.equals(actual)
  } catch {
    return false
  }
}
