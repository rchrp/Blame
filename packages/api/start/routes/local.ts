import { middleware } from '#start/kernel'
import router from '@adonisjs/core/services/router'
const WorkspaceTransferController = () => import('#controllers/workspace_transfer_controller')
const LocalServerTokensController = () => import('#controllers/local_server_tokens_controller')

/**
 * Routes only the local API registers, under /api/v1: exporting its
 * workspace for an account, and the tokens of the Blame servers linked to
 * this computer.
 */
export function localRoutes() {
  router
    .group(() => {
      router.get('workspace', [WorkspaceTransferController, 'export'])
      router.post('servers/:serverId/token', [LocalServerTokensController, 'store'])
      router.delete('servers/:serverId/token', [LocalServerTokensController, 'destroy'])
    })
    .prefix('account')
    .as('local_workspace')
    .use(middleware.auth())
}
