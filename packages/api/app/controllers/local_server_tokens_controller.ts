import LocalSessionService from '#services/local_session_service'
import type { HttpContext } from '@adonisjs/core/http'

const serverIdPattern = /^[A-Za-z0-9_-]{1,64}$/

/**
 * A Blame server's token on the local API, asked by the app on this
 * computer when it links a server: the server's engine reaches this API
 * through the app's SSH tunnel with it. Only the app's own token mints one.
 */
export default class LocalServerTokensController {
  async store({ auth, params, response }: HttpContext) {
    const refusal = refuse(auth.user?.currentAccessToken?.abilities, params.serverId)
    if (refusal) return response.status(refusal.status).send(refusal.body)
    return { token: await new LocalSessionService().serverToken(params.serverId) }
  }

  async destroy({ auth, params, response }: HttpContext) {
    const refusal = refuse(auth.user?.currentAccessToken?.abilities, params.serverId)
    if (refusal) return response.status(refusal.status).send(refusal.body)
    await new LocalSessionService().revokeServer(params.serverId)
    return response.noContent()
  }
}

function refuse(abilities: string[] | undefined, serverId: unknown) {
  if (!abilities?.includes('*'))
    return { status: 403, body: { message: 'Only the app on this computer can link a server.' } }
  if (typeof serverId !== 'string' || !serverIdPattern.test(serverId))
    return { status: 422, body: { message: 'The server id is not valid.' } }
  return undefined
}
