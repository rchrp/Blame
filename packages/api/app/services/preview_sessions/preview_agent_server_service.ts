import PreviewSessionRepository from '#services/preview_sessions/preview_session_repository'
import PreviewDistributedLock from '#services/preview_sessions/preview_distributed_lock'
import PreviewLeaseService from '#services/preview_sessions/preview_lease_service'
import { keepsAgentWork } from '#services/preview_sessions/preview_session_reuse'
import PreviewSessionService from '#services/preview_sessions/preview_session_service'
import PreviewCapabilityService from '#services/preview_gateway/preview_capability_service'
import { opaqueRouteId } from '#services/preview_gateway/preview_edge_route_service'
import ServerTokensService from '#services/server_tokens_service'
import ProjectGithubService from '#services/github/project_github_service'
import WorkspaceArtifactService from '#services/workspace_artifacts/workspace_artifact_service'
import VercelAgentServerDriver, {
  type AgentServerProviderRoute,
} from '#services/sandboxes/vercel_agent_server_driver'
import { sandboxStoppedProviderCode } from '#services/sandboxes/vercel_sandbox_support'
import User from '#models/user'
import UserStory from '#models/user_story'
import Project from '#models/project'
import { Exception } from '@adonisjs/core/exceptions'
import env from '#start/env'
import {
  agentServerSandbox,
  fenceRuntimeHandle,
  launchesAgents,
  PreviewRuntimeError,
  type AgentProjectSandboxSource,
  type RuntimeHandle,
} from '@blame/preview-runtime'
import { randomUUID } from 'node:crypto'

// The agent of a Cloud Sandbox story (~/Documents/Blame-server/AGENT-CLOUD.md):
// the Blame server in the story's own sandbox. Woken by the app when the
// story starts or the person talks to its agent; it gets a token of its own
// (`server:cloud-<story>`, the scope of every Blame server's) and this API's
// address, and keeps the sandbox awake while a turn runs (`keepAwake`).
// Apps reach it by WebSocket through a route of its own, with a capability
// as for every preview route.

type Driver = Pick<
  VercelAgentServerDriver,
  | 'agentProjectStatus'
  | 'agentServerStatus'
  | 'exportAgentProject'
  | 'importAgentProject'
  | 'keepAgentSandbox'
  | 'launchAgent'
  | 'uploadAgentProjectExport'
  | 'startAgentServer'
  | 'stopAgentServer'
>

type Artifacts = Pick<WorkspaceArtifactService, 'prepareProjectUpload' | 'projectDownload'>

export type PreviewAgentServerDependencies = {
  artifacts?: Artifacts
  capabilities?: Pick<PreviewCapabilityService, 'issue'>
  driver?: Driver
  lease?: Pick<PreviewLeaseService, 'renew'>
  lock?: Pick<PreviewDistributedLock, 'withLock'>
  repository?: Pick<
    PreviewSessionRepository,
    'get' | 'getRuntimeHandle' | 'latestForUserStory' | 'save' | 'setRuntimeHandle'
  >
  sessions?: Pick<PreviewSessionService, 'command'>
  tokens?: Pick<ServerTokensService, 'mint' | 'offer'>
  owner?: (ownerUserId: string) => Promise<User>
  apiUrl?: () => string
  story?: (ownerUserId: string, storyId: string) => Promise<{ projectId: string } | undefined>
  recordTargetBranch?: RecordTargetBranch
  github?: Pick<ProjectGithubService, 'issueAgentToken'>
}

// The longest a capability lives; the app asks for a new one before.
const capabilityTtlSeconds = 60

export type AgentGithubAccess = 'off' | 'read' | 'write'

/** The story's project, as the app uploaded it. */
export type UploadedProject = {
  artifactId: string
  targetBranch: string
  branch: string
  gitName?: string
  gitEmail?: string
}

// Where the story merges back, unless it has that already; or, when what it
// has was `instead` of it, in its place.
type RecordTargetBranch = (
  storyId: string,
  targetBranch: string,
  instead?: string
) => Promise<boolean>

type AgentHandle = RuntimeHandle & {
  agentGithubAccess?: AgentGithubAccess
  /** Recorded as the story's for an import that did not end yet. */
  agentTargetBranch?: string
}

export type AgentServerGrant = {
  sessionId: string
  url: string
  capability: string
  capabilityExpiresAt: string
  version?: string
  started: boolean
}

export default class PreviewAgentServerService {
  private readonly artifacts: Artifacts
  private readonly capabilities: Pick<PreviewCapabilityService, 'issue'>
  private readonly driver: Driver
  private readonly lease: Pick<PreviewLeaseService, 'renew'>
  private readonly lock: Pick<PreviewDistributedLock, 'withLock'>
  private readonly repository: NonNullable<PreviewAgentServerDependencies['repository']>
  private readonly sessions: Pick<PreviewSessionService, 'command'>
  private readonly tokens: Pick<ServerTokensService, 'mint' | 'offer'>
  private readonly owner: (ownerUserId: string) => Promise<User>
  private readonly apiUrl: () => string
  private readonly github: Pick<ProjectGithubService, 'issueAgentToken'>
  private readonly story: (
    ownerUserId: string,
    storyId: string
  ) => Promise<{ projectId: string } | undefined>
  private readonly recordTargetBranch: RecordTargetBranch

  constructor(dependencies: PreviewAgentServerDependencies = {}) {
    this.artifacts = dependencies.artifacts ?? new WorkspaceArtifactService()
    this.capabilities = dependencies.capabilities ?? new PreviewCapabilityService()
    this.driver = dependencies.driver ?? new VercelAgentServerDriver()
    this.lease = dependencies.lease ?? new PreviewLeaseService()
    this.lock = dependencies.lock ?? new PreviewDistributedLock()
    this.repository = dependencies.repository ?? new PreviewSessionRepository()
    this.sessions = dependencies.sessions ?? new PreviewSessionService()
    this.tokens = dependencies.tokens ?? new ServerTokensService()
    this.owner = dependencies.owner ?? ((id) => User.findOrFail(id))
    this.apiUrl = dependencies.apiUrl ?? publicApiUrl
    this.story = dependencies.story ?? ownedStory
    this.recordTargetBranch = dependencies.recordTargetBranch ?? recordStoryTargetBranch
    this.github = dependencies.github ?? new ProjectGithubService()
  }

  /**
   * Starts the story's agent in its running sandbox, unless it already runs
   * there: a running server keeps its token and its turn.
   */
  async start(
    ownerUserId: string,
    sessionId: string,
    githubAccess: AgentGithubAccess = 'off'
  ): Promise<AgentServerGrant> {
    await this.assertOwner(ownerUserId, sessionId)
    return this.lock.withLock(sessionId, async ({ fencingToken }) => {
      const { handle, storyId } = await this.runningHandle(ownerUserId, sessionId)
      fenceRuntimeHandle(handle, fencingToken)
      // What its server may ask GitHub for: the person's choice, now.
      ;(handle as AgentHandle).agentGithubAccess = githubAccess
      await this.repository.setRuntimeHandle(sessionId, handle)
      const route = await this.startServer(ownerUserId, sessionId, storyId, handle)
      // The handle now declares the reserved port, if it did not yet.
      await this.repository.setRuntimeHandle(sessionId, handle)
      await this.lease.renew(sessionId, ownerUserId)
      return this.grant(route)
    })
  }

  /**
   * The story's agent reached in its running sandbox, in as few calls to the
   * provider as its runner allows: its project first when the sandbox has
   * none, then its server unless it runs. Without a project there or given,
   * nothing starts: the app sends it. One its provider stopped (at its time
   * limit, say) is woken first, as any other.
   */
  async launch(ownerUserId: string, sessionId: string, input: LaunchInput = {}) {
    try {
      return await this.launchRunning(ownerUserId, sessionId, input)
    } catch (error) {
      if (
        !(error instanceof PreviewRuntimeError) ||
        error.failure.providerCode !== sandboxStoppedProviderCode
      )
        throw error
      await this.sessions.command(ownerUserId, sessionId, { type: 'resume-host' }, randomUUID())
      return this.launchRunning(ownerUserId, sessionId, input)
    }
  }

  private async launchRunning(
    ownerUserId: string,
    sessionId: string,
    input: LaunchInput
  ): Promise<AgentServerGrant | { needsProject: true }> {
    await this.assertOwner(ownerUserId, sessionId)
    return this.lock.withLock(sessionId, async ({ fencingToken }) => {
      const { handle, storyId, runnerVersion } = await this.runningHandle(ownerUserId, sessionId)
      fenceRuntimeHandle(handle, fencingToken)
      // What its server may ask GitHub for: the person's choice, now.
      ;(handle as AgentHandle).agentGithubAccess = input.githubAccess ?? 'off'
      await this.repository.setRuntimeHandle(sessionId, handle)
      const launch = { ownerUserId, sessionId, storyId, handle, project: input.project }
      const route = launchesAgents(runnerVersion)
        ? await this.launchAtOnce(launch)
        : await this.launchInSteps(launch)
      if (!route) return { needsProject: true }
      delete (handle as AgentHandle).agentTargetBranch
      // The handle now declares the reserved port, if it did not yet.
      await this.repository.setRuntimeHandle(sessionId, handle)
      await this.lease.renew(sessionId, ownerUserId)
      return this.grant(route)
    })
  }

  private async launchAtOnce(launch: Launch): Promise<AgentServerProviderRoute | undefined> {
    const { ownerUserId, sessionId, storyId, handle, project } = launch
    let recorded = false
    let source: AgentProjectSandboxSource | undefined
    if (project) {
      const { artifactId, ...rest } = project
      source = {
        ...rest,
        ...(await this.artifacts.projectDownload(artifactId, ownerUserId, sessionId)),
      }
      // Both before its agent may start: its work makes the sandbox one
      // nothing may replace, and it reads where its story merges back.
      await this.holdWorkspace(sessionId)
      recorded = await this.recordUploadedBranch(launch, project.targetBranch)
    } else if (!(await this.holdFoundProject(ownerUserId, sessionId, handle))) {
      return undefined
    }
    const offer = await this.tokens.offer(await this.owner(ownerUserId), cloudServerId(storyId))
    const request = {
      api: { url: this.apiUrl(), token: offer.token },
      storyId,
      routeId: agentServerRouteId(sessionId),
    }
    let launched = await this.driver.launchAgent(handle, {
      ...request,
      ...(source ? { project: source } : {}),
    })
    if (!launched.launched && launched.project) {
      // There already, from another branch: that is where it merges back.
      if (recorded)
        await this.recordTargetBranch(storyId, launched.project.targetBranch, project!.targetBranch)
      launched = await this.driver.launchAgent(handle, request)
    }
    if (!launched.launched || !launched.started) await offer.unused()
    else await offer.used()
    if (!launched.launched) return undefined
    await this.imported(ownerUserId, sessionId, launched.project)
    return launched
  }

  // As before `agent-launch`, for a sandbox with an older runner.
  private async launchInSteps(launch: Launch): Promise<AgentServerProviderRoute | undefined> {
    const { ownerUserId, sessionId, storyId, handle, project } = launch
    if (!(await this.driver.agentProjectStatus(handle))) {
      if (!project) return undefined
      const { artifactId, ...rest } = project
      await this.imported(
        ownerUserId,
        sessionId,
        await this.driver.importAgentProject(handle, {
          ...(await this.artifacts.projectDownload(artifactId, ownerUserId, sessionId)),
          ...rest,
          storyId,
        })
      )
    }
    return this.startServer(ownerUserId, sessionId, storyId, handle)
  }

  // A running server keeps its token and its turn.
  private async startServer(
    ownerUserId: string,
    sessionId: string,
    storyId: string,
    handle: RuntimeHandle
  ) {
    await this.holdFoundProject(ownerUserId, sessionId, handle)
    const status = await this.driver.agentServerStatus(handle)
    const token = status.running
      ? undefined
      : await this.tokens.mint(await this.owner(ownerUserId), cloudServerId(storyId))
    return this.driver.startAgentServer(handle, {
      ...(token ? { api: { url: this.apiUrl(), token } } : {}),
      storyId,
      routeId: agentServerRouteId(sessionId),
    })
  }

  /**
   * Where the app uploads the story's project: a Git bundle of its target
   * branch, with its history. Its sandbox may still be made or woken.
   */
  async prepareProject(
    ownerUserId: string,
    sessionId: string,
    input: { sha256: string; size: number }
  ) {
    await this.ownedSession(ownerUserId, sessionId)
    return this.artifacts.prepareProjectUpload({ sessionId, ownerUserId, ...input })
  }

  /**
   * Clones the uploaded project into the workspace on the story's branch;
   * a workspace that holds the story already is kept (its agent's work).
   */
  async importProject(
    ownerUserId: string,
    sessionId: string,
    input: {
      artifactId: string
      targetBranch: string
      branch: string
      gitName?: string
      gitEmail?: string
    }
  ) {
    await this.assertOwner(ownerUserId, sessionId)
    return this.lock.withLock(sessionId, async ({ fencingToken }) => {
      const { handle, storyId } = await this.runningHandle(ownerUserId, sessionId)
      fenceRuntimeHandle(handle, fencingToken)
      await this.repository.setRuntimeHandle(sessionId, handle)
      const bundle = await this.artifacts.projectDownload(input.artifactId, ownerUserId, sessionId)
      const imported = await this.driver.importAgentProject(handle, {
        ...bundle,
        storyId,
        targetBranch: input.targetBranch,
        branch: input.branch,
        ...(input.gitName && input.gitEmail
          ? { gitName: input.gitName, gitEmail: input.gitEmail }
          : {}),
      })
      return this.imported(ownerUserId, sessionId, imported)
    })
  }

  /**
   * With no app open (cloud_agent_scheduler.ts): the project cloned from
   * GitHub with a read token of the GitHub App, which does not stay.
   */
  async importProjectFromGithub(
    ownerUserId: string,
    sessionId: string,
    input: { projectId: string; targetBranch?: string; branch: string }
  ) {
    await this.assertOwner(ownerUserId, sessionId)
    return this.lock.withLock(sessionId, async ({ fencingToken }) => {
      const { handle, storyId } = await this.runningHandle(ownerUserId, sessionId)
      fenceRuntimeHandle(handle, fencingToken)
      await this.repository.setRuntimeHandle(sessionId, handle)
      const issued = await this.github.issueAgentToken(ownerUserId, input.projectId, 'read')
      const imported = await this.driver.importAgentProject(handle, {
        github: { repository: issued.repository, token: issued.token },
        storyId,
        ...(input.targetBranch ? { targetBranch: input.targetBranch } : {}),
        branch: input.branch,
      })
      return this.imported(ownerUserId, sessionId, imported)
    })
  }

  // Whether the sandbox has its story's project. One whose import ended
  // without an answer (the API restarted, the provider's was lost) has it
  // unmarked: marked before its agent starts, whose work is only there.
  private async holdFoundProject(ownerUserId: string, sessionId: string, handle: RuntimeHandle) {
    const session = await this.repository.get(sessionId)
    if (session && keepsAgentWork(session)) return true
    const project = await this.driver.agentProjectStatus(handle)
    if (project) await this.imported(ownerUserId, sessionId, project)
    return Boolean(project)
  }

  // Where the story merges back, recorded before an import that may fail. A
  // later try from another branch takes its place, never that of a branch
  // the person chose.
  private async recordUploadedBranch({ storyId, sessionId, handle }: Launch, targetBranch: string) {
    const earlier = (handle as AgentHandle).agentTargetBranch
    if (earlier === targetBranch) return true
    const recorded =
      (await this.recordTargetBranch(storyId, targetBranch)) ||
      (earlier !== undefined && (await this.recordTargetBranch(storyId, targetBranch, earlier)))
    if (recorded) {
      ;(handle as AgentHandle).agentTargetBranch = targetBranch
      await this.repository.setRuntimeHandle(sessionId, handle)
    }
    return recorded
  }

  // Its sandbox is never replaced from now, nor its snapshots let go.
  private async holdWorkspace(sessionId: string) {
    const session = await this.repository.get(sessionId)
    if (!session || session.state.sync === 'agent') return
    session.state.sync = 'agent'
    await this.repository.save(session, session.revision)
  }

  // The workspace is the agent's from now: never sent back, never replaced
  // by a preview's source.
  private async imported<Imported extends { head: string; storyId: string; targetBranch: string }>(
    ownerUserId: string,
    sessionId: string,
    imported: Imported
  ) {
    // Before its agent starts, which reads where its story merges back: in
    // the sandbox, the branch checked out is the story's own.
    await this.recordTargetBranch(imported.storyId, imported.targetBranch)
    const session = await this.repository.get(sessionId)
    if (session && (session.state.sync !== 'agent' || !session.sourceRevision)) {
      session.state.sync = 'agent'
      session.sourceRevision = `agent:${imported.head}`
      await this.repository.save(session, session.revision)
    }
    await this.lease.renew(sessionId, ownerUserId)
    return imported
  }

  /**
   * The story's branch for the person's computer, which merges a project
   * with no GitHub remote: bundled in the sandbox, uploaded, and given back
   * as a download.
   */
  async exportProject(ownerUserId: string, sessionId: string, branch: string) {
    await this.assertOwner(ownerUserId, sessionId)
    return this.lock.withLock(sessionId, async ({ fencingToken }) => {
      const { handle } = await this.runningHandle(ownerUserId, sessionId)
      fenceRuntimeHandle(handle, fencingToken)
      await this.repository.setRuntimeHandle(sessionId, handle)
      const exported = await this.driver.exportAgentProject(handle, branch)
      const upload = await this.artifacts.prepareProjectUpload({
        sessionId,
        ownerUserId,
        sha256: exported.sha256,
        size: exported.size,
        kind: 'project-export',
      })
      await this.driver.uploadAgentProjectExport(handle, upload)
      const download = await this.artifacts.projectDownload(
        upload.artifactId,
        ownerUserId,
        sessionId,
        'project-export'
      )
      await this.lease.renew(sessionId, ownerUserId)
      return { ...download, branch: exported.branch, head: exported.head }
    })
  }

  /** The story whose Git the sandbox holds, if its project was imported. */
  async projectStatus(ownerUserId: string, sessionId: string) {
    const { handle } = await this.runningHandle(ownerUserId, sessionId)
    return { project: await this.driver.agentProjectStatus(handle) }
  }

  /**
   * A Cloud Sandbox server's GitHub token: refused for another project
   * than its story's, or above the level the person chose for it.
   */
  async assertGithubLevel(
    ownerUserId: string,
    tokenName: string,
    projectId: string,
    level: 'read' | 'write'
  ) {
    const storyId = tokenName.startsWith('server:cloud-')
      ? tokenName.slice('server:cloud-'.length)
      : ''
    const story = storyId ? await this.story(ownerUserId, storyId) : undefined
    if (!story || story.projectId !== projectId)
      throw githubDenied('This server works for another project.')
    const session = await this.repository.latestForUserStory(ownerUserId, storyId, 'vercel-compose')
    const handle = session ? await this.repository.getRuntimeHandle(session.id) : undefined
    const allowed = (handle as AgentHandle | undefined)?.agentGithubAccess ?? 'off'
    if (allowed === 'off' || (level === 'write' && allowed !== 'write'))
      throw githubDenied(
        allowed === 'off'
          ? 'GitHub access for the agent is off for this project.'
          : 'GitHub access for the agent is read-only for this project.'
      )
  }

  /** Keeps the sandbox awake while its agent works: its server's own call. */
  async keepAwake(ownerUserId: string, storyId: string) {
    const session = await this.repository.latestForUserStory(ownerUserId, storyId, 'vercel-compose')
    if (!session) throw denied('This story has no cloud sandbox.')
    await this.lease.renew(session.id, ownerUserId)
    // The provider ends a sandbox at its own time limit, whatever its lease.
    const handle = await this.repository.getRuntimeHandle(session.id)
    if (handle && session.state.host === 'running') await this.driver.keepAgentSandbox(handle)
    return { sessionId: session.id }
  }

  async stop(ownerUserId: string, sessionId: string) {
    await this.assertOwner(ownerUserId, sessionId)
    return this.lock.withLock(sessionId, async ({ fencingToken }) => {
      const session = await this.repository.get(sessionId)
      if (!session || session.ownerUserId !== ownerUserId) {
        throw denied('This cloud sandbox is unavailable.')
      }
      const handle = await this.repository.getRuntimeHandle(sessionId)
      if (!handle) return { stopped: false }
      fenceRuntimeHandle(handle, fencingToken)
      await this.repository.setRuntimeHandle(sessionId, handle)
      return this.driver.stopAgentServer(handle)
    })
  }

  private grant(route: AgentServerProviderRoute): AgentServerGrant {
    const routeId = agentServerRouteId(route.sessionId)
    const { serviceId, endpointId } = agentServerSandbox
    const capability = this.capabilities.issue(
      { sessionId: route.sessionId, routeId, serviceId, endpointId, generation: route.generation },
      capabilityTtlSeconds
    )
    return {
      sessionId: route.sessionId,
      url: route.providerUrl.replace(/^http/, 'ws'),
      capability: capability.token,
      capabilityExpiresAt: new Date(capability.expiresAt * 1000).toISOString(),
      ...(route.version ? { version: route.version } : {}),
      started: route.started,
    }
  }

  private async runningHandle(
    ownerUserId: string,
    sessionId: string
  ): Promise<{ handle: RuntimeHandle; storyId: string; runnerVersion?: string }> {
    const session = await this.ownedSession(ownerUserId, sessionId)
    const handle =
      session.state.host === 'running'
        ? await this.repository.getRuntimeHandle(sessionId)
        : undefined
    if (!handle) {
      throw new PreviewRuntimeError({
        code: 'ENDPOINT_NOT_LISTENING',
        message: 'Wake the cloud sandbox first: its agent runs there.',
        retryable: true,
      })
    }
    return { handle, storyId: session.userStoryId, runnerVersion: session.runnerVersion }
  }

  /** Before the lock: taking it bumps the session's fencing token. */
  private async assertOwner(ownerUserId: string, sessionId: string) {
    const session = await this.repository.get(sessionId)
    if (!session || session.ownerUserId !== ownerUserId) {
      throw denied('This cloud sandbox is unavailable.')
    }
  }

  private async ownedSession(ownerUserId: string, sessionId: string) {
    const session = await this.repository.get(sessionId)
    if (!session || session.ownerUserId !== ownerUserId || session.state.host === 'destroyed') {
      throw denied('This cloud sandbox is unavailable.')
    }
    return session
  }
}

type LaunchInput = { githubAccess?: AgentGithubAccess; project?: UploadedProject }

type Launch = {
  ownerUserId: string
  sessionId: string
  storyId: string
  handle: RuntimeHandle
  project?: UploadedProject
}

/** The name of a Cloud Sandbox story's server token: one per story. */
export function cloudServerId(storyId: string) {
  return `cloud-${storyId}`.slice(0, 64)
}

export function agentServerRouteId(sessionId: string) {
  return opaqueRouteId(sessionId, agentServerSandbox.serviceId, agentServerSandbox.endpointId)
}

// The sandbox reaches this API over the internet, with its token.
function publicApiUrl() {
  const url = env.get('APP_URL').replace(/\/$/, '')
  if (!url.startsWith('https://')) {
    throw new PreviewRuntimeError({
      code: 'UNSUPPORTED_CAPABILITY',
      message: 'APP_URL must be the public HTTPS address of this API for Cloud Sandbox.',
      retryable: false,
    })
  }
  return `${url}/api/v1`
}

async function ownedStory(ownerUserId: string, storyId: string) {
  const story = await UserStory.query()
    .where('id', storyId)
    .whereIn('projectId', Project.query().select('id').where('userId', ownerUserId))
    .first()
  return story ? { projectId: story.projectId } : undefined
}

// Where a story with no branch chosen started from, so it merges back there.
async function recordStoryTargetBranch(storyId: string, targetBranch: string, instead?: string) {
  const story = UserStory.query().where('id', storyId)
  if (instead === undefined) story.whereNull('targetBranch')
  else story.where('targetBranch', instead)
  const updated: unknown = await story.update({ targetBranch })
  return Number(Array.isArray(updated) ? updated[0] : updated) > 0
}

function githubDenied(message: string) {
  return new Exception(message, { status: 403, code: 'E_GITHUB_AGENT_ACCESS_DENIED' })
}

function denied(message: string) {
  return new PreviewRuntimeError({ code: 'PREVIEW_ACCESS_DENIED', message, retryable: false })
}
