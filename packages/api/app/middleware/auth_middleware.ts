import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import type { Authenticators } from '@adonisjs/auth/types'
import AccountClosureLedgerService from '#services/account_closure_ledger_service'
import { authenticateBetterAuthSession } from '#lib/authenticate_better_auth_session'
import { deployment } from '#lib/deployment'
import { serverMayUse, serverTokenAbility } from '#lib/server_token_scope'

/**
 * Auth middleware is used authenticate HTTP requests and deny
 * access to unauthenticated users.
 */
export default class AuthMiddleware {
  async handle(
    ctx: HttpContext,
    next: NextFn,
    options: {
      guards?: (keyof Authenticators)[]
    } = {}
  ) {
    if (!ctx.auth.isAuthenticated) {
      try {
        await ctx.auth.authenticateUsing(options.guards)
      } catch {
        const authenticated = await authenticateBetterAuthSession(ctx)
        if (!authenticated) {
          return ctx.response.unauthorized({ message: 'Authentication required' })
        }
      }
    }
    // A Blame server's token opens only what an agent's turn needs.
    const token = ctx.auth.user?.currentAccessToken
    if (token && !token.abilities.includes('*')) {
      const path = ctx.request.url()
      if (
        !token.abilities.includes(serverTokenAbility) ||
        !serverMayUse(ctx.request.method(), path, token.name)
      ) {
        ctx.logger.warn({ method: ctx.request.method(), path }, 'refused for a server token')
        return ctx.response.forbidden({
          code: 'SERVER_TOKEN_SCOPE',
          message: 'A Blame server cannot do this on this computer.',
        })
      }
    }
    // The local API has a single user and no account to close.
    if (!deployment.hostedServices) return next()
    const user = ctx.auth.getUserOrFail()
    const closureLedger = new AccountClosureLedgerService()
    if (user.closureRequestedAt || (await closureLedger.hasUser(user.id))) {
      return ctx.response.forbidden({
        code: 'ACCOUNT_CLOSURE_IN_PROGRESS',
        message: 'This account is closed and no longer accepts requests',
      })
    }
    return next()
  }
}
