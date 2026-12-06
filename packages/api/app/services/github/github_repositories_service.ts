import GithubAppInstallation from '#models/github_app_installation'
import { GithubApiError } from './github_app_client.js'
import { githubRequest, requiredGithubAppClient } from './github_app_access.js'
import { Exception } from '@adonisjs/core/exceptions'

/**
 * The repositories of a person's connected GitHub accounts, for cloning. The
 * app's installation lists them and issues a short token that reads one
 * repository's code; nothing is stored.
 */
export default class GithubRepositoriesService {
  async list(userId: string, installationId: string) {
    const installation = await this.installation(userId, installationId)
    const { client } = requiredGithubAppClient()
    const result = await githubRequest(() =>
      client.listInstallationRepositories(installation.installationId)
    ).catch((error) => {
      throw revokedInstallation(error, installation)
    })
    return { accountLogin: installation.accountLogin, ...result }
  }

  async cloneToken(userId: string, installationId: string, name: string) {
    const installation = await this.installation(userId, installationId)
    const { client } = requiredGithubAppClient()
    const issued = await githubRequest(() =>
      client.createCloneToken(installation.installationId, name)
    ).catch((error) => {
      throw revokedInstallation(error, installation)
    })
    if (
      issued.repositories.length !== 1 ||
      issued.repositories[0]!.toLowerCase() !== name.toLowerCase()
    ) {
      throw new Exception('GitHub returned a token that is not limited to the repository.', {
        status: 502,
        code: 'E_GITHUB_TOKEN_SCOPE_INVALID',
      })
    }
    return {
      token: issued.token,
      expiresAt: issued.expiresAt,
      repository: `${installation.accountLogin}/${name}`,
    }
  }

  private async installation(userId: string, installationId: string) {
    const installation = await GithubAppInstallation.query()
      .where('id', installationId)
      .where('userId', userId)
      .first()
    if (!installation) {
      throw new Exception('Connect this GitHub account to Blame first.', {
        status: 404,
        code: 'E_GITHUB_INSTALLATION_NOT_FOUND',
      })
    }
    return installation
  }
}

// GitHub refuses an installation that was removed, suspended or lost the repository.
function revokedInstallation(error: unknown, installation: GithubAppInstallation) {
  const cause = error instanceof Exception ? error.cause : error
  if (cause instanceof GithubApiError && [401, 403, 404, 422].includes(cause.status)) {
    return new Exception(
      `The Blame GitHub App no longer has access to ${installation.accountLogin}, or to that repository. Reconnect GitHub, or add the repository to the installation on GitHub.`,
      { status: 409, code: 'E_GITHUB_INSTALLATION_INVALID' }
    )
  }
  return error
}
