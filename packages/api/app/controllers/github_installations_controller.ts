import GithubInstallationsService, {
  serializeGithubInstallation,
} from '#services/github/github_installations_service'
import GithubRepositoriesService from '#services/github/github_repositories_service'
import { issueGithubCloneTokenValidator } from '#validators/github'
import type { HttpContext } from '@adonisjs/core/http'
import { Exception } from '@adonisjs/core/exceptions'

export default class GithubInstallationsController {
  // `install: true` opens GitHub's installation page, to add another account.
  async createIntent({ auth, request }: HttpContext) {
    const intent = new GithubInstallationsService().createIntent(auth.getUserOrFail().id, {
      install: request.input('install') === true,
    })
    return { url: intent.url, expiresAt: intent.expiresAt.toISO() }
  }

  // GitHub's callback after an authorization or an installation, with the
  // user's authorization code.
  async callback({ request, response }: HttpContext) {
    const state = callbackInput(request.input('state'), 4_096)
    const code = callbackInput(request.input('code'), 512)
    const setupAction = request.input('setup_action')
    const result = await new GithubInstallationsService().callback({
      state,
      code,
      setupAction: typeof setupAction === 'string' && setupAction ? setupAction : undefined,
    })
    response.header('Cache-Control', 'no-store')
    // The request's query, with its code, stays out of GitHub's URL.
    if (result.next) return response.redirect().withQs(false).toPath(result.next)
    response.header('Content-Type', 'text/plain; charset=utf-8')
    return result.connected
      ? 'GitHub is connected to Blame. You can close this page and go back to Blame.'
      : 'GitHub did not list any installation of the Blame GitHub App for your account. Install the app on GitHub, then try again from Blame.'
  }

  async index({ auth }: HttpContext) {
    const installations = await new GithubInstallationsService().list(auth.getUserOrFail().id)
    return { installations: installations.map(serializeGithubInstallation) }
  }

  // The repositories the installation covers, to pick one to clone.
  async repositories({ auth, params }: HttpContext) {
    return new GithubRepositoriesService().list(auth.getUserOrFail().id, params.id)
  }

  // A short token that reads one repository, for the clone alone.
  async cloneToken({ auth, params, request, response }: HttpContext) {
    const { name } = await request.validateUsing(issueGithubCloneTokenValidator)
    const token = await new GithubRepositoriesService().cloneToken(
      auth.getUserOrFail().id,
      params.id,
      name
    )
    response.header('Cache-Control', 'no-store')
    return token
  }
}

function callbackInput(value: unknown, maximum: number) {
  if (typeof value !== 'string' || !value || value.length > maximum) {
    throw new Exception(
      'GitHub did not send an authorization with this installation. Enable "Request user authorization (OAuth) during installation" for the app, then try again.',
      { status: 400, code: 'E_GITHUB_CALLBACK_INVALID' }
    )
  }
  return value
}
