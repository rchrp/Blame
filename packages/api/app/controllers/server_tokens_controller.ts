import ServerTokensService from '#services/server_tokens_service'
import type { HttpContext } from '@adonisjs/core/http'

/**
 * The tokens of a person's Blame servers, in the account's API and in the
 * local one: minted and revoked by the app on their computer, with its own
 * token only (a server's token cannot mint another).
 */
export default class ServerTokensController {
  async index({ auth, response }: HttpContext) {
    const user = auth.getUserOrFail()
    if (!user.currentAccessToken?.abilities.includes('*'))
      return response.forbidden({ message: 'Only the app can list your servers.' })
    return { servers: await new ServerTokensService().list(user) }
  }

  async store({ auth, params, response }: HttpContext) {
    const refusal = refuse(auth.user?.currentAccessToken?.abilities, params.serverId)
    if (refusal) return response.status(refusal.status).send(refusal.body)
    return { token: await new ServerTokensService().mint(auth.getUserOrFail(), params.serverId) }
  }

  async destroy({ auth, params, response }: HttpContext) {
    const refusal = refuse(auth.user?.currentAccessToken?.abilities, params.serverId)
    if (refusal) return response.status(refusal.status).send(refusal.body)
    await new ServerTokensService().revoke(auth.getUserOrFail(), params.serverId)
    return response.noContent()
  }
}

function refuse(abilities: string[] | undefined, serverId: unknown) {
  if (!abilities?.includes('*'))
    return { status: 403, body: { message: 'Only the app on your computer can link a server.' } }
  if (!ServerTokensService.validId(serverId))
    return { status: 422, body: { message: 'The server id is not valid.' } }
  return undefined
}
