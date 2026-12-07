import GithubAppInstallation from '#models/github_app_installation'
import type Project from '#models/project'
import ProjectsService from '#services/projects_service'
import { githubAppCredentials } from '#config/github_app'
import { agentTokenPermissions, GithubApiError, type AgentTokenLevel } from './github_app_client.js'
import { githubRequest, requiredGithubAppClient } from './github_app_access.js'
import { Exception } from '@adonisjs/core/exceptions'

export type LinkGithubRepositoryInput = {
  installationId: string
  owner: string
  name: string
}

export type GithubRepositoryCandidate = { owner: string; name: string }

/**
 * What linking from the folder's remotes did, for the settings to say why
 * the person has to link by hand:
 * - `linked`: linked now; `already`: the project had a repository;
 * - `declined`: the person unlinked it, so it stays unlinked;
 * - `unavailable`: this server has no GitHub App;
 * - `no-candidate`: no remote on GitHub;
 * - `no-installation`: the app is not installed on the owner, or not connected;
 * - `not-covered`: installed on the owner, without the repository.
 */
export type GithubAutoLinkResult =
  | { status: 'linked' | 'already'; owner: string; name: string }
  | { status: 'declined' | 'unavailable' | 'no-candidate' }
  | { status: 'no-installation'; owner: string; name: string }
  | { status: 'not-covered'; owner: string; name: string; accountLogin: string }

/**
 * A project's GitHub repository and the agent's access to it. In cloud
 * sessions the agent gets a one-hour installation token limited to that
 * repository, issued on demand and never stored.
 */
export default class ProjectGithubService {
  show(userId: string, projectId: string) {
    return new ProjectsService().findForUser(userId, projectId)
  }

  async linkRepository(userId: string, projectId: string, input: LinkGithubRepositoryInput) {
    // Another account's project is refused before saying how this server is set up.
    const project = await new ProjectsService().findForUser(userId, projectId)
    const { client } = requiredGithubAppClient()
    const installation = await GithubAppInstallation.query()
      .where('id', input.installationId)
      .where('userId', userId)
      .first()
    if (!installation) {
      throw new Exception('Connect this GitHub installation to your account first.', {
        status: 404,
        code: 'E_GITHUB_INSTALLATION_NOT_FOUND',
      })
    }
    const covering = await githubRequest(() =>
      client.repositoryInstallationId(input.owner, input.name)
    )
    if (covering !== installation.installationId) {
      throw new Exception(
        `The Blame GitHub App installation on ${installation.accountLogin} does not include ${input.owner}/${input.name}. Add the repository to the installation on GitHub.`,
        { status: 422, code: 'E_GITHUB_REPOSITORY_NOT_INSTALLED' }
      )
    }
    project.merge({
      githubInstallationId: installation.id,
      githubRepositoryOwner: input.owner,
      githubRepositoryName: input.name,
      githubAutoLinkDeclined: false,
    })
    await project.save()
    return project
  }

  /**
   * Links the first of the folder's GitHub repositories (its `origin` first)
   * that one of the person's installations covers. Never refuses: what it
   * could not do comes back as the result's status.
   */
  async autoLinkRepository(
    userId: string,
    projectId: string,
    candidates: readonly GithubRepositoryCandidate[]
  ): Promise<{ project: Project; result: GithubAutoLinkResult }> {
    const project = await new ProjectsService().findForUser(userId, projectId)
    const linked = linkedRepository(project)
    if (linked)
      return { project, result: { status: 'already', owner: linked.owner, name: linked.name } }
    if (project.githubAutoLinkDeclined) return { project, result: { status: 'declined' } }
    if (!githubAppCredentials()) return { project, result: { status: 'unavailable' } }
    if (candidates.length === 0) return { project, result: { status: 'no-candidate' } }
    const { client } = requiredGithubAppClient()

    const installations = await GithubAppInstallation.query().where('userId', userId)
    let notCovered: GithubAutoLinkResult | undefined
    for (const candidate of candidates) {
      const owned = installations.filter(
        ({ accountLogin }) => accountLogin.toLowerCase() === candidate.owner.toLowerCase()
      )
      if (owned.length === 0) continue
      const covering = await githubRequest(() =>
        client.repositoryInstallationId(candidate.owner, candidate.name)
      )
      const installation = owned.find(({ installationId }) => installationId === covering)
      if (!installation) {
        notCovered ??= {
          status: 'not-covered',
          owner: owned[0]!.accountLogin,
          name: candidate.name,
          accountLogin: owned[0]!.accountLogin,
        }
        continue
      }
      // The installation's login carries GitHub's own case for the owner.
      project.merge({
        githubInstallationId: installation.id,
        githubRepositoryOwner: installation.accountLogin,
        githubRepositoryName: candidate.name,
      })
      await project.save()
      return {
        project,
        result: { status: 'linked', owner: installation.accountLogin, name: candidate.name },
      }
    }
    return {
      project,
      result: notCovered ?? {
        status: 'no-installation',
        owner: candidates[0]!.owner,
        name: candidates[0]!.name,
      },
    }
  }

  async unlinkRepository(userId: string, projectId: string) {
    const project = await new ProjectsService().findForUser(userId, projectId)
    project.merge({
      githubInstallationId: null,
      githubRepositoryOwner: null,
      githubRepositoryName: null,
      githubAutoLinkDeclined: true,
    })
    await project.save()
    return project
  }

  async setAgentAccess(userId: string, projectId: string, enabled: boolean) {
    const project = await new ProjectsService().findForUser(userId, projectId)
    project.githubAgentAccess = enabled
    await project.save()
    return project
  }

  async issueAgentToken(userId: string, projectId: string, level: AgentTokenLevel) {
    // Another account's project is refused before saying how this server is set up.
    const project = await new ProjectsService().findForUser(userId, projectId)
    const { client } = requiredGithubAppClient()
    if (!project.githubAgentAccess) {
      throw new Exception('GitHub access for the agent is turned off for this project.', {
        status: 403,
        code: 'E_GITHUB_AGENT_ACCESS_DISABLED',
      })
    }
    const repository = linkedRepository(project)
    if (!repository) {
      throw new Exception('Link this project to a GitHub repository first.', {
        status: 409,
        code: 'E_GITHUB_REPOSITORY_NOT_LINKED',
      })
    }
    const installation = await GithubAppInstallation.query()
      .where('id', repository.installationId)
      .where('userId', userId)
      .first()
    if (!installation) throw installationRevoked(repository)
    const issued = await githubRequest(async () => {
      try {
        return await client.createRepositoryToken(
          installation.installationId,
          repository.name,
          level
        )
      } catch (error) {
        // GitHub refuses an installation that was removed, suspended or lost the repository.
        if (error instanceof GithubApiError && [401, 403, 404, 422].includes(error.status)) {
          throw installationRevoked(repository)
        }
        throw error
      }
    })
    if (
      issued.repositories.length !== 1 ||
      issued.repositories[0]!.toLowerCase() !== repository.name.toLowerCase()
    ) {
      throw new Exception('GitHub returned a token that is not limited to the repository.', {
        status: 502,
        code: 'E_GITHUB_TOKEN_SCOPE_INVALID',
      })
    }
    return {
      token: issued.token,
      expiresAt: issued.expiresAt,
      repository: `${repository.owner}/${repository.name}`,
      permissions: agentTokenPermissions[level],
    }
  }
}

export function serializeProjectGithub(project: Project) {
  const repository = linkedRepository(project)
  return {
    available: Boolean(githubAppCredentials()),
    agentAccess: project.githubAgentAccess,
    repository: repository
      ? {
          installationId: repository.installationId,
          owner: repository.owner,
          name: repository.name,
        }
      : null,
  }
}

function linkedRepository(project: Project) {
  const { githubInstallationId, githubRepositoryOwner, githubRepositoryName } = project
  if (!githubInstallationId || !githubRepositoryOwner || !githubRepositoryName) return undefined
  return {
    installationId: githubInstallationId,
    owner: githubRepositoryOwner,
    name: githubRepositoryName,
  }
}

function installationRevoked(repository: { owner: string; name: string }) {
  return new Exception(
    `The Blame GitHub App no longer has access to ${repository.owner}/${repository.name}. Reconnect GitHub and link the repository again.`,
    { status: 409, code: 'E_GITHUB_INSTALLATION_INVALID' }
  )
}
