import VercelSandboxDriver, {
  measureRuntimePhase,
  type ComponentPreviewProviderRoute,
} from '#services/sandboxes/vercel_sandbox_driver'
import {
  backgroundRunnerCallOptions,
  sandboxStoppedProviderCode,
  vercelHandle,
  type VercelRuntimeHandle,
} from '#services/sandboxes/vercel_sandbox_support'
import {
  agentServerSandbox,
  PreviewRuntimeError,
  withAgentServerGatewayPort,
  type AgentLaunchSandboxResult,
  type AgentProjectSandboxSource,
  type AgentProjectSandboxState,
  type AgentServerSandboxStart,
  type AgentServerSandboxStatus,
  type RuntimeHandle,
} from '@blame/preview-runtime'

// The agent of a Cloud Sandbox story in its Vercel sandbox
// (~/Documents/Blame-server/AGENT-CLOUD.md): the story's project cloned for
// it, and the Blame server that runs it, through the sandbox's runner.

export type AgentProjectRunnerState = AgentProjectSandboxState

export type AgentLaunch =
  | { launched: false; project: AgentProjectSandboxState | null }
  | (AgentServerProviderRoute & {
      launched: true
      project: AgentProjectSandboxState & { imported: boolean }
    })

export type AgentServerProviderRoute = ComponentPreviewProviderRoute &
  AgentServerSandboxStatus & { started: boolean }

// Its server asks every five minutes of a turn (keepSandboxAwake).
const agentTimeoutExtensionMs = 30 * 60_000

export function needsMoreTime(expiresAt: Date | undefined, now = Date.now()) {
  return Boolean(expiresAt) && expiresAt!.getTime() - now < 15 * 60_000
}

export default class VercelAgentServerDriver {
  private readonly driver: VercelSandboxDriver

  constructor(driver: VercelSandboxDriver = new VercelSandboxDriver()) {
    this.driver = driver
  }

  // The agent of a Cloud Sandbox story: the Blame server in the story's
  // sandbox, started with the API and the token given (a running one is
  // kept), behind a route of its own on a port declared now if it was not
  // yet. The caller saves the handle.
  async startAgentServer(
    handle: RuntimeHandle,
    input: AgentServerSandboxStart & { routeId: string }
  ): Promise<AgentServerProviderRoute> {
    const payload = vercelHandle(handle)
    const sandbox = await this.portedSandbox(payload)
    const started = await this.driver.runnerCallWithSandbox<
      AgentServerSandboxStatus & { started: boolean }
    >(sandbox, handle, {
      operation: 'agent-server-start',
      api: input.api,
      storyId: input.storyId,
      routeId: input.routeId,
      // No preview may have given the sandbox its session and key yet.
      sessionId: payload.sessionId,
      generation: payload.generation,
      capabilityPublicKey: this.driver.capabilityPublicKey(),
    })
    return {
      ...started,
      generation: payload.generation,
      providerUrl: sandbox.domain(agentServerSandbox.gatewayPort),
      sessionId: payload.sessionId,
    }
  }

  // The two below in one request, for a runner that knows it
  // (`launchesAgents`): the story's project first, when it is not there yet
  // and one is given. The API's token is used only if no server runs.
  async launchAgent(
    handle: RuntimeHandle,
    input: Required<AgentServerSandboxStart> & {
      routeId: string
      project?: AgentProjectSandboxSource
    }
  ): Promise<AgentLaunch> {
    const payload = vercelHandle(handle)
    const sandbox = await this.portedSandbox(payload)
    const launch = await measureRuntimePhase('workspace.agent-launch', () =>
      this.driver.runnerCallWithSandbox<AgentLaunchSandboxResult>(sandbox, handle, {
        operation: 'agent-launch',
        ...input,
        sessionId: payload.sessionId,
        generation: payload.generation,
        capabilityPublicKey: this.driver.capabilityPublicKey(),
      })
    )
    return launch.launched
      ? {
          ...launch,
          generation: payload.generation,
          providerUrl: sandbox.domain(agentServerSandbox.gatewayPort),
          sessionId: payload.sessionId,
        }
      : launch
  }

  // The story's project, cloned with its history into the workspace for
  // its agent; kept as it is once there (the agent's work).
  async importAgentProject(
    handle: RuntimeHandle,
    input: AgentProjectSandboxSource & { storyId: string }
  ) {
    return measureRuntimePhase('workspace.agent-project', () =>
      this.driver.runnerCall<AgentProjectRunnerState & { imported: boolean }>(handle, {
        operation: 'agent-project-import',
        ...input,
      })
    )
  }

  /** The story's branch since the import, bundled in the sandbox. */
  async exportAgentProject(handle: RuntimeHandle, branch: string) {
    return this.driver.runnerCall<{
      branch: string
      head: string
      sha256: string
      size: number
    }>(handle, { operation: 'agent-project-export', branch })
  }

  async uploadAgentProjectExport(
    handle: RuntimeHandle,
    upload: { url: string; headers: Record<string, string>; expiresAt: string }
  ) {
    return this.driver.runnerCall<{ uploaded: boolean }>(handle, {
      operation: 'agent-project-export-upload',
      upload,
    })
  }

  async agentProjectStatus(handle: RuntimeHandle) {
    return this.driver.runnerCall<AgentProjectRunnerState | null>(handle, {
      operation: 'agent-project-status',
    })
  }

  async agentServerStatus(handle: RuntimeHandle): Promise<AgentServerSandboxStatus> {
    const payload = vercelHandle(handle)
    const sandbox = await this.driver.findSandbox(payload, false)
    if (sandbox?.status !== 'running') return { running: false }
    return this.driver.runnerCallWithSandbox<AgentServerSandboxStatus>(
      sandbox,
      handle,
      { operation: 'agent-server-status' },
      backgroundRunnerCallOptions(true)
    )
  }

  async stopAgentServer(handle: RuntimeHandle) {
    const payload = vercelHandle(handle)
    const sandbox = await this.driver.findSandbox(payload, false)
    if (sandbox?.status !== 'running') return { stopped: false }
    return this.driver.runnerCallWithSandbox<{ stopped: boolean }>(sandbox, handle, {
      operation: 'agent-server-stop',
    })
  }

  /**
   * While its agent works: the provider's time limit, moved further before
   * it ends the sandbox and the turn with it. A plan's own maximum stays.
   */
  async keepAgentSandbox(handle: RuntimeHandle) {
    const sandbox = await this.driver.findSandbox(vercelHandle(handle), false)
    if (sandbox?.status !== 'running' || !needsMoreTime(sandbox.expiresAt)) return false
    return sandbox.extendTimeout(agentTimeoutExtensionMs).then(
      () => true,
      () => false
    )
  }

  // The running sandbox, with the agent server's port declared.
  private async portedSandbox(payload: VercelRuntimeHandle) {
    const sandbox = await this.driver.findSandbox(payload, false)
    if (sandbox?.status !== 'running') {
      throw new PreviewRuntimeError({
        code: 'ENDPOINT_NOT_LISTENING',
        message: 'Start the cloud sandbox before its agent.',
        providerCode: sandboxStoppedProviderCode,
        retryable: true,
      })
    }
    if (payload.gatewayPorts.includes(agentServerSandbox.gatewayPort)) return sandbox
    const ports = withAgentServerGatewayPort(payload.gatewayPorts)
    if (!ports.includes(agentServerSandbox.gatewayPort)) {
      throw new PreviewRuntimeError({
        code: 'UNSUPPORTED_CAPABILITY',
        message: `This cloud sandbox publishes ${payload.gatewayPorts.length} ports, the most a sandbox allows: none is left for its agent.`,
        retryable: false,
      })
    }
    await this.driver.providerCall('update', () =>
      sandbox.update({
        ports,
        networkPolicy: this.driver.networkPolicy(ports),
        // Its story's work is only here: it goes with the story, never with
        // time (PreviewSessionRepository.listSuspendedSnapshotCandidates).
        snapshotExpiration: 0,
      })
    )
    payload.gatewayPorts = ports
    return this.driver.sandbox(payload, false)
  }
}
