import Project from '#models/project'
import ProjectInitialization from '#models/project_initialization'
import UserStory from '#models/user_story'
import PreviewSession from '#models/preview_session'
import PremiumService from '#services/premium_service'
import PreviewAgentServerService from '#services/preview_sessions/preview_agent_server_service'
import PreviewSessionRepository from '#services/preview_sessions/preview_session_repository'
import PreviewSessionService from '#services/preview_sessions/preview_session_service'
import { randomUUID } from 'node:crypto'

// Cloud Sandbox stories that start while no app is open
// (~/Documents/Blame-server/AGENT-CLOUD.md): a story queued for the cloud
// whose stories it starts after are done gets its sandbox (created, from
// the project's preview manifest and the person's earlier consent to the
// cloud, or woken), its project (cloned from GitHub with a read token of
// the GitHub App; a project not on GitHub waits for the app, which sends
// it), and its agent's server, which then starts it. Run every minute, as
// `previews:reap` is: each run moves each story one step on.

export type CloudAgentStep =
  | 'waiting-for-stories'
  | 'needs-blame-cloud'
  | 'needs-preview-setup'
  | 'needs-cloud-consent'
  | 'created'
  | 'waking'
  | 'waiting-for-app'
  | 'started'
  | 'failed'

export type CloudAgentSchedulerDependencies = {
  premium?: Pick<PremiumService, 'denial'>
  sessions?: Pick<PreviewSessionService, 'create' | 'command'>
  repository?: Pick<PreviewSessionRepository, 'latestForUserStory'>
  agentServers?: Pick<
    PreviewAgentServerService,
    'projectStatus' | 'importProjectFromGithub' | 'start'
  >
  queued?: (limit: number) => Promise<UserStory[]>
  status?: (storyIds: string[]) => Promise<Map<string, string>>
  project?: (projectId: string) => Promise<Project | null>
  manifest?: (projectId: string) => Promise<unknown | null>
  consent?: (ownerUserId: string) => Promise<string | undefined>
}

export default class CloudAgentScheduler {
  private readonly dependencies: Required<CloudAgentSchedulerDependencies>

  constructor(dependencies: CloudAgentSchedulerDependencies = {}) {
    this.dependencies = {
      premium: dependencies.premium ?? new PremiumService(),
      sessions: dependencies.sessions ?? new PreviewSessionService(),
      repository: dependencies.repository ?? new PreviewSessionRepository(),
      agentServers: dependencies.agentServers ?? new PreviewAgentServerService(),
      queued: dependencies.queued ?? queuedCloudStories,
      status: dependencies.status ?? storyStatuses,
      project: dependencies.project ?? ((id) => Project.find(id)),
      manifest: dependencies.manifest ?? latestManifest,
      consent: dependencies.consent ?? earlierConsent,
    }
  }

  async run(limit = 20) {
    const results: Array<{ storyId: string; step: CloudAgentStep; failure?: string }> = []
    for (const story of await this.dependencies.queued(limit)) {
      try {
        results.push({ storyId: story.id, step: await this.step(story) })
      } catch (error) {
        results.push({
          storyId: story.id,
          step: 'failed',
          failure: error instanceof Error ? error.message : String(error),
        })
      }
    }
    return results
  }

  private async step(story: UserStory): Promise<CloudAgentStep> {
    const deps = this.dependencies
    const after = story.startsAfter ?? []
    if (after.length) {
      const statuses = await deps.status(after)
      if (after.some((id) => statuses.get(id) !== 'done')) return 'waiting-for-stories'
    }
    const project = await deps.project(story.projectId)
    if (!project) return 'failed'
    const owner = project.userId
    if (await deps.premium.denial(owner, 'cloud_preview')) return 'needs-blame-cloud'
    let session = await deps.repository.latestForUserStory(owner, story.id, 'vercel-compose')
    if (!session) {
      const manifest = await deps.manifest(project.id)
      if (!manifest) return 'needs-preview-setup'
      const consentAt = await deps.consent(owner)
      if (!consentAt) return 'needs-cloud-consent'
      await deps.sessions.create(
        owner,
        {
          userStoryId: story.id,
          profile: 'vercel-compose',
          previewManifest: manifest as never,
          cloudUploadConsentAt: consentAt,
          agentServer: true,
        },
        randomUUID()
      )
      return 'created'
    }
    if (session.state.host !== 'running') {
      if (!['provisioning', 'resuming'].includes(session.state.host))
        await deps.sessions.command(owner, session.id, { type: 'resume-host' }, randomUUID())
      return 'waking'
    }
    const { project: imported } = await deps.agentServers.projectStatus(owner, session.id)
    if (!imported) {
      // Only GitHub has the project without the app; and only if the person
      // let the agent reach it.
      if (!project.githubAgentAccess || !project.githubRepositoryName) return 'waiting-for-app'
      await deps.agentServers.importProjectFromGithub(owner, session.id, {
        projectId: project.id,
        ...(story.targetBranch ? { targetBranch: story.targetBranch } : {}),
        branch: story.branch ?? storyBranchName(story),
      })
    }
    await deps.agentServers.start(owner, session.id, project.githubAgentAccess ? 'read' : 'off')
    return 'started'
  }
}

// The branch the app would name: `blame/story-<id>-<title slug>`.
export function storyBranchName(story: Pick<UserStory, 'id' | 'title'>) {
  const slug =
    story.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'story'
  return `blame/story-${story.id}-${slug}`
}

function queuedCloudStories(limit: number) {
  return UserStory.query()
    .where('runMode', 'vercel-compose')
    .where('status', 'ready')
    .whereNull('engineSessionId')
    .orderBy('updatedAt', 'asc')
    .limit(limit)
}

async function storyStatuses(storyIds: string[]) {
  const rows = await UserStory.query().whereIn('id', storyIds).select('id', 'status')
  return new Map(rows.map((row) => [row.id, String(row.status)]))
}

async function latestManifest(projectId: string) {
  const initialization = await ProjectInitialization.query()
    .where('projectId', projectId)
    .orderBy('createdAt', 'desc')
    .first()
  return initialization?.previewManifest ?? null
}

// The person agreed to send projects to the cloud when their first cloud
// sandbox was made: that agreement stands.
async function earlierConsent(ownerUserId: string) {
  const session = await PreviewSession.query()
    .where('ownerUserId', ownerUserId)
    .where('profile', 'vercel-compose')
    .orderBy('createdAt', 'asc')
    .first()
  return session?.createdAt?.toISO() ?? undefined
}
