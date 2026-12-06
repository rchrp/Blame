import ProjectGithubService, {
  serializeProjectGithub,
} from '#services/github/project_github_service'
import {
  autoLinkGithubRepositoryValidator,
  issueGithubAgentTokenValidator,
  linkGithubRepositoryValidator,
  updateGithubAgentAccessValidator,
} from '#validators/github'
import PreviewAgentServerService from '#services/preview_sessions/preview_agent_server_service'
import { serverTokenAbility } from '#lib/server_token_scope'
import type { HttpContext } from '@adonisjs/core/http'

export default class ProjectGithubController {
  async show({ auth, params }: HttpContext) {
    const project = await new ProjectGithubService().show(auth.getUserOrFail().id, params.projectId)
    return { github: serializeProjectGithub(project) }
  }

  async linkRepository({ auth, params, request }: HttpContext) {
    const project = await new ProjectGithubService().linkRepository(
      auth.getUserOrFail().id,
      params.projectId,
      await request.validateUsing(linkGithubRepositoryValidator)
    )
    return { github: serializeProjectGithub(project) }
  }

  async autoLinkRepository({ auth, params, request }: HttpContext) {
    const { candidates } = await request.validateUsing(autoLinkGithubRepositoryValidator)
    const { project, result } = await new ProjectGithubService().autoLinkRepository(
      auth.getUserOrFail().id,
      params.projectId,
      candidates
    )
    return { github: serializeProjectGithub(project), autoLink: result }
  }

  async unlinkRepository({ auth, params }: HttpContext) {
    const project = await new ProjectGithubService().unlinkRepository(
      auth.getUserOrFail().id,
      params.projectId
    )
    return { github: serializeProjectGithub(project) }
  }

  async updateAgentAccess({ auth, params, request }: HttpContext) {
    const { enabled } = await request.validateUsing(updateGithubAgentAccessValidator)
    const project = await new ProjectGithubService().setAgentAccess(
      auth.getUserOrFail().id,
      params.projectId,
      enabled
    )
    return { github: serializeProjectGithub(project) }
  }

  async agentToken({ auth, params, request, response }: HttpContext) {
    const { level } = await request.validateUsing(issueGithubAgentTokenValidator)
    const user = auth.getUserOrFail()
    // A Cloud Sandbox story's server: its story's project only, at the
    // level the person chose when its sandbox was woken.
    const current = user.currentAccessToken
    if (current && current.abilities.includes(serverTokenAbility))
      await new PreviewAgentServerService().assertGithubLevel(
        user.id,
        String(current.name ?? ''),
        params.projectId,
        level
      )
    const token = await new ProjectGithubService().issueAgentToken(user.id, params.projectId, level)
    response.header('Cache-Control', 'no-store')
    return token
  }
}
