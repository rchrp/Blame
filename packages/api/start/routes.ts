/*
|--------------------------------------------------------------------------
| Routes file
|--------------------------------------------------------------------------
|
| The routes file is used for defining the HTTP routes.
|
*/

import { middleware } from '#start/kernel'
import router from '@adonisjs/core/services/router'
import { controllers } from '#generated/controllers'
import { deployment } from '#lib/deployment'
import { accountRequiredRoutes, hostedRoutes, previewEdgeRoutes } from '#start/routes/hosted'
import { localRoutes } from '#start/routes/local'

const ProviderCredentialsController = () => import('#controllers/provider_credentials_controller')
const ModelRecommendationsController = () => import('#controllers/model_recommendations_controller')
const ProjectCodePracticesController = () =>
  import('#controllers/project_code_practices_controller')
const ProjectAgentMemoriesController = () =>
  import('#controllers/project_agent_memories_controller')
const ProjectCodePracticeAnalysesController = () =>
  import('#controllers/project_code_practice_analyses_controller')
const ProjectInitializationsController = () =>
  import('#controllers/project_initializations_controller')
const SecurityAuditsController = () => import('#controllers/security_audits_controller')
const QuickChatsController = () => import('#controllers/quick_chats_controller')
const UserAiPreferencesController = () => import('#controllers/user_ai_preferences_controller')
const UserMcpConfigurationsController = () =>
  import('#controllers/user_mcp_configurations_controller')
const UserSkillConfigurationsController = () =>
  import('#controllers/user_skill_configurations_controller')
const FileAttachmentsController = () => import('#controllers/file_attachments_controller')
const ServerTokensController = () => import('#controllers/server_tokens_controller')

router.get('/', () => {
  return { hello: 'world' }
})

router
  .group(() => {
    if (deployment.hostedServices) hostedRoutes()
    else {
      accountRequiredRoutes()
      localRoutes()
    }

    router
      .group(() => {
        router.get('profile', [controllers.Profile, 'show'])
        router.get('ai-preferences', [UserAiPreferencesController, 'show'])
        router.put('ai-preferences', [UserAiPreferencesController, 'update'])
        router.get('mcp-configurations', [UserMcpConfigurationsController, 'show'])
        router.put('mcp-configurations', [UserMcpConfigurationsController, 'update'])
        router.get('skill-configurations', [UserSkillConfigurationsController, 'show'])
        router.put('skill-configurations', [UserSkillConfigurationsController, 'update'])
        router.post('logout', [controllers.AccessTokens, 'destroy'])
        // The person's Blame servers: their tokens, minted by the app.
        router.get('servers', [ServerTokensController, 'index'])
        router.post('servers/:serverId/token', [ServerTokensController, 'store'])
        router.delete('servers/:serverId/token', [ServerTokensController, 'destroy'])
      })
      .prefix('account')
      .as('profile')
      .use(middleware.auth())

    router
      .group(() => {
        router.get('/', [controllers.Projects, 'index'])
        router.post('/', [controllers.Projects, 'store'])
        router.get('/:projectId/agent-memories', [ProjectAgentMemoriesController, 'index'])
        router.post('/:projectId/agent-memories', [ProjectAgentMemoriesController, 'store'])
        router.get('/:projectId/code-practices', [ProjectCodePracticesController, 'index'])
        router.patch('/:projectId/code-practices/:practice', [
          ProjectCodePracticesController,
          'update',
        ])
        router.get('/:projectId/code-practice-analysis', [
          ProjectCodePracticeAnalysesController,
          'show',
        ])
        router.post('/:projectId/code-practice-analysis/start', [
          ProjectCodePracticeAnalysesController,
          'start',
        ])
        router.post('/:projectId/code-practice-analysis/complete', [
          ProjectCodePracticeAnalysesController,
          'complete',
        ])
        router.post('/:projectId/code-practice-analysis/fail', [
          ProjectCodePracticeAnalysesController,
          'fail',
        ])
        router.post('/:projectId/code-practice-analysis/viewed', [
          ProjectCodePracticeAnalysesController,
          'viewed',
        ])
        router.get('/:projectId/security-audits', [SecurityAuditsController, 'index'])
        router.put('/:projectId/security-audits/:auditId', [SecurityAuditsController, 'update'])
        router.get('/:projectId/initialization', [ProjectInitializationsController, 'show'])
        router.post('/:projectId/initialization/start', [ProjectInitializationsController, 'start'])
        router.post('/:projectId/initialization/complete', [
          ProjectInitializationsController,
          'complete',
        ])
        router.post('/:projectId/initialization/fail', [ProjectInitializationsController, 'fail'])
        router.post('/:projectId/initialization/cancel', [
          ProjectInitializationsController,
          'cancel',
        ])
        router.post('/:projectId/initialization/repair', [
          ProjectInitializationsController,
          'repair',
        ])
        router.post('/:projectId/initialization/check', [ProjectInitializationsController, 'check'])
      })
      .prefix('projects')
      .as('projects')
      .use(middleware.auth())

    router
      .group(() => {
        router.post('recommendations', [ModelRecommendationsController, 'store'])
        router.get('credentials', [ProviderCredentialsController, 'index'])
        router.post('credentials', [ProviderCredentialsController, 'store'])
        router.post('credentials/oauth', [ProviderCredentialsController, 'storeOAuth'])
        router.post('credentials/local', [ProviderCredentialsController, 'storeLocal'])
        router.post('credentials/resolve', [ProviderCredentialsController, 'resolve'])
        router.delete('credentials/:id', [ProviderCredentialsController, 'destroy'])
      })
      .prefix('providers')
      .as('providers')
      .use(middleware.auth())

    router
      .group(() => {
        router
          .post('/uploads', [FileAttachmentsController, 'createUpload'])
          .use(middleware.premium({ feature: 'cloud_storage' }))
        router.post('/:id/complete', [FileAttachmentsController, 'complete'])
        router
          .post('/:id/content', [FileAttachmentsController, 'uploadContent'])
          .use(middleware.premium({ feature: 'cloud_storage' }))
        router.get('/:id', [FileAttachmentsController, 'show'])
      })
      .prefix('attachments')
      .as('attachments')
      .use(middleware.auth())

    // The agent engine's session logs and blobs, kept for the user across machines.
    router
      .group(() => {
        router.get('/sessions', [controllers.EngineSessions, 'index'])
        router.get('/sessions/:id/records', [controllers.EngineSessions, 'pull'])
        router.post('/sessions/:id/records', [controllers.EngineSessions, 'push'])
        router.delete('/sessions/:id', [controllers.EngineSessions, 'destroy'])
        router.get('/blobs/:sha256', [controllers.EngineBlobs, 'show'])
        router.put('/blobs/:sha256', [controllers.EngineBlobs, 'store'])
      })
      .prefix('engine')
      .as('engine')
      .use(middleware.auth())

    router
      .group(() => {
        router.get('/', [QuickChatsController, 'index'])
        router.post('/', [QuickChatsController, 'store'])
        router.get('/:id', [QuickChatsController, 'show'])
        router.patch('/:id', [QuickChatsController, 'update'])
        router.delete('/:id', [QuickChatsController, 'destroy'])
      })
      .prefix('projects/quick-chats')
      .as('projects.quick_chats')
      .use(middleware.auth())

    router
      .group(() => {
        router.get('/', [controllers.Epics, 'index'])
        router.post('/', [controllers.Epics, 'store'])
        router.get('/:id', [controllers.Epics, 'show'])
        router.patch('/:id', [controllers.Epics, 'update'])
        router.delete('/:id', [controllers.Epics, 'destroy'])
      })
      .prefix('projects/epics')
      .as('projects.epics')
      .use(middleware.auth())

    router
      .group(() => {
        router.get('/', [controllers.UserStories, 'index'])
        router.post('/', [controllers.UserStories, 'store'])
        router.get('/:id', [controllers.UserStories, 'show'])
        router.patch('/:id', [controllers.UserStories, 'update'])
        router.delete('/:id', [controllers.UserStories, 'destroy'])
        router.put('/:id/agent-screenshots/:screenshotId', [
          controllers.UserStories,
          'storeScreenshot',
        ])
        router.get('/:id/agent-screenshots/:screenshotId', [
          controllers.UserStories,
          'showScreenshot',
        ])
      })
      .prefix('projects/user-stories')
      .as('projects.user_stories')
      .use(middleware.auth())
  })
  .prefix('/api/v1')

if (deployment.hostedServices) previewEdgeRoutes()
