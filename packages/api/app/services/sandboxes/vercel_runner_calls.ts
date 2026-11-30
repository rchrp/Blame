import {
  delay,
  providerFailure,
  retryableProviderError,
  runnerFailure,
  type RunnerCallOptions,
} from '#services/sandboxes/vercel_sandbox_support'
import { PreviewRuntimeError } from '@blame/preview-runtime'
import type { Sandbox } from '@vercel/sandbox'
import { randomUUID } from 'node:crypto'

// How a request reaches a sandbox's runner: as a file only root opens, under
// the runner's lock. Each call to the provider takes 200 ms or more, so a
// request takes as few as it can.

export const runnerBinary = '/opt/blame/bin/blame-sandbox-runner'
const runnerControlBinary = '/opt/blame/bin/blame-runnerctl'
const runnerRequestDirectory = '/run/blame/control/requests'
const runnerLock = '/run/blame/control/runner.lock'
const lockedExitCode = 75
const bootstrapFailedExitCode = 90

type RunnerResponse<T> =
  { ok: true; result: T } | { ok: false; error: { code: string; message: string } }

export type RunnerRequestBody = Record<string, unknown> & { fencingToken: number }

// Requests of identities and flags alone. They go in their command's own
// arguments, which the sandbox's other processes can read: one that carries
// a token, a signed address or a variable is never one of these.
const openOperations = new Set([
  'agent-project-status',
  'agent-server-status',
  'agent-server-stop',
  'endpoints',
  'handshake',
  'inspect',
  'resume-host',
  'stop-services',
])

// `$1` the request's file, `$2` the request, `$3` how long to wait for the lock.
const runRequest = `umask 077 && printf %s "$2" > "$1" && exec flock --exclusive --conflict-exit-code ${lockedExitCode} --wait "$3" ${runnerLock} ${runnerControlBinary} --request "$1"`
const bootstrapThenRunRequest = `${runnerBinary} bootstrap >&2 || exit ${bootstrapFailedExitCode}; ${runRequest}`

/** Asks the runner of a sandbox that has booted. */
export async function requestRunner<T>(
  sandbox: Sandbox,
  request: RunnerRequestBody,
  options: RunnerCallOptions = {}
): Promise<T> {
  if (openOperations.has(String(request.operation))) {
    return runnerResult<T>(await runOpenRequest(sandbox, runRequest, request, options), options)
  }
  const path = requestPath()
  // The image's user is root, as its requests' folder needs: the file is
  // root's alone as written. (`asUser('root')` would look up root's group
  // and set the file's owner again: two more calls to the provider.)
  await sandbox.writeFiles([{ path, content: JSON.stringify(request), mode: 0o600 }])
  const command = await providerCall('runner', () =>
    sandbox.runCommand({
      cmd: 'flock',
      args: [
        '--exclusive',
        '--conflict-exit-code',
        String(lockedExitCode),
        '--wait',
        lockWait(options),
        runnerLock,
        runnerControlBinary,
        '--request',
        path,
      ],
      sudo: true,
      timeoutMs: options.timeoutMs ?? 120_000,
    })
  )
  return runnerResult<T>(command, options)
}

/** Boots the runner, then asks it, in one command. */
export async function bootstrapRunner<T>(sandbox: Sandbox, request: RunnerRequestBody): Promise<T> {
  if (!openOperations.has(String(request.operation)))
    throw new Error('A runner boots with a request that holds no secret.')
  const command = await runOpenRequest(sandbox, bootstrapThenRunRequest, request)
  if (command.exitCode === bootstrapFailedExitCode)
    throw runnerFailure('RUNNER_BOOTSTRAP_FAILED', 'Sandbox runner bootstrap failed.')
  return runnerResult<T>(command)
}

function runOpenRequest(
  sandbox: Sandbox,
  script: string,
  request: RunnerRequestBody,
  options: RunnerCallOptions = {}
) {
  return providerCall('runner', () =>
    sandbox.runCommand({
      cmd: 'bash',
      args: [
        '-c',
        script,
        'blame-runner',
        requestPath(),
        JSON.stringify(request),
        lockWait(options),
      ],
      sudo: true,
      timeoutMs: options.timeoutMs ?? 120_000,
    })
  )
}

async function runnerResult<T>(
  command: { exitCode: number; stdout(): Promise<string> },
  options: RunnerCallOptions = {}
): Promise<T> {
  if (command.exitCode === lockedExitCode && options.busyProviderCode) {
    throw new PreviewRuntimeError({
      code: 'PROVIDER_UNAVAILABLE',
      message: 'The preview runner is busy with an interactive operation.',
      providerCode: options.busyProviderCode,
      retryable: true,
    })
  }
  const output = await command.stdout()
  let response: RunnerResponse<T>
  try {
    response = JSON.parse(output) as RunnerResponse<T>
  } catch {
    if (command.exitCode !== 0) {
      throw runnerFailure('RUNNER_COMMAND_FAILED', 'Sandbox runner request failed.')
    }
    throw runnerFailure('RUNNER_PROTOCOL_INVALID', 'Sandbox runner returned an invalid response.')
  }
  if (!response.ok) throw runnerFailure(response.error.code, response.error.message)
  if (command.exitCode !== 0) {
    throw runnerFailure('RUNNER_COMMAND_FAILED', 'Sandbox runner request failed.')
  }
  return response.result
}

/** A call to the provider, tried again when the provider may answer later. */
export async function providerCall<T>(operation: string, callback: () => Promise<T>) {
  let lastError: unknown
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      return await callback()
    } catch (error) {
      lastError = error
      if (!retryableProviderError(error) || attempt === 3) break
      await delay(Math.min(2000, 150 * 2 ** attempt + Math.floor(Math.random() * 100)))
    }
  }
  throw providerFailure(operation, lastError)
}

function requestPath() {
  return `${runnerRequestDirectory}/${randomUUID()}.json`
}

function lockWait(options: RunnerCallOptions) {
  return String(options.lockWaitSeconds ?? 120)
}
