import type {
  PreviewExecutionPlan,
  PreviewSessionCommand,
  PreviewSessionView,
} from '@blame/preview-runtime'
import type { PreviewRuntimeConfig } from '#config/preview_runtime'
import type { PreviewBaselineSourceMetadata } from '#services/preview_baselines/preview_project_baseline_service'

export function sourceImportUnchanged(
  session: Pick<
    PreviewSessionView,
    'state' | 'pendingDeltaArtifactId' | 'workspaceHash' | 'sourceRevision'
  >,
  metadata: PreviewBaselineSourceMetadata
) {
  return (
    session.state.sync === 'clean' &&
    !session.pendingDeltaArtifactId &&
    session.workspaceHash === metadata.workspaceHash &&
    session.sourceRevision === metadata.baseRevision &&
    ['running', 'suspended'].includes(session.state.host)
  )
}

// A Cloud Sandbox story's sandbox has the only copy of its work (its Git,
// its agent's conversation): neither a preview setup that changed, nor a
// newer runner, nor the retention of sleeping previews may replace it.
export function keepsAgentWork(session: { state: { sync: string } }) {
  return session.state.sync === 'agent'
}

/** The statuses a story still has work in: what its sandbox holds is needed. */
export const openStoryStatuses = ['ready', 'in-progress', 'in-review'] as const

/**
 * What a person's command does to a sandbox. Stopping a preview, or closing
 * the app, suspends a sandbox that has only a preview; one whose agent may
 * be at work keeps running, with its preview stopped, and sleeps once its
 * agent is done (the reaper's, which suspends by itself).
 */
export function commandForSandbox(
  command: PreviewSessionCommand,
  session: { state: { sync: string } },
  storyOpen: boolean
): PreviewSessionCommand {
  return command.type === 'suspend-host' && keepsAgentWork(session) && storyOpen
    ? { type: 'stop-services' }
    : command
}

export function samePublishedPorts(left: PreviewExecutionPlan, right: PreviewExecutionPlan) {
  const ports = (plan: PreviewExecutionPlan) =>
    [...new Set(plan.networking.gatewayListeners.map(({ sandboxPort }) => sandboxPort))]
      .sort((one, other) => one - other)
      .join()
  return ports(left) === ports(right)
}

// A sandbox started with another runner fails its handshake, so it is recreated.
export function usesCurrentRunner(
  session: { runnerVersion?: string; imageDigest?: string },
  sandbox: Pick<PreviewRuntimeConfig['sandbox'], 'image' | 'runnerVersion'>
) {
  const digest = sandbox.image?.split('@')[1]
  if (session.runnerVersion && session.runnerVersion !== sandbox.runnerVersion) return false
  return !digest || !session.imageDigest || session.imageDigest === digest
}
