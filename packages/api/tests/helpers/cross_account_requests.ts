import type { Call } from '#tests/helpers/cross_account'
import {
  deploymentRequest,
  hex,
  practices,
  previewManifest,
  runConfiguration,
} from '#tests/helpers/cross_account_fixtures'
import { randomUUID } from 'node:crypto'

/** The owner's records that the requests below name. */
export type OwnerRecords = {
  secret: string
  projectId: string
  epicId: string
  storyId: string
  chatId: string
  chatSessionId: string
  sessionId: string
  blobSha: string
  credentialId: string
  attachmentId: string
  screenshotId: string
  serverId: string
  installationId: string
  connectionId: string
  targetId: string
  deploymentId: string
  previewId: string
}

/**
 * A request to every route the owner's setup did not reach, with the
 * owner's records. Removals come last, so the others still find them.
 */
export function otherRequests(records: OwnerRecords): Call[] {
  const {
    secret,
    projectId,
    epicId,
    storyId,
    chatId,
    chatSessionId,
    sessionId,
    blobSha,
    credentialId,
    attachmentId,
    screenshotId,
    serverId,
    previewId,
  } = records
  const installation = { id: records.installationId }
  const connection = { id: records.connectionId }
  const target = { id: records.targetId }
  const deploymentRecord = { id: records.deploymentId }
  const v1 = '/api/v1'
  const p = `${v1}/projects`
  const pp = `${p}/${projectId}`
  const rest: Array<[string, string, unknown?]> = [
    ['GET /api/v1/account/profile', `${v1}/account/profile`],
    ['GET /api/v1/account/ai-preferences', `${v1}/account/ai-preferences`],
    ['GET /api/v1/account/mcp-configurations', `${v1}/account/mcp-configurations`],
    ['GET /api/v1/account/skill-configurations', `${v1}/account/skill-configurations`],
    ['GET /api/v1/account/servers', `${v1}/account/servers`],
    ['POST /api/v1/account/export', `${v1}/account/export`, { password: 'password123' }],
    ['GET /api/v1/projects', p],
    ['GET /api/v1/projects/epics', `${p}/epics?projectId=${projectId}`],
    ['GET /api/v1/projects/epics/:id', `${p}/epics/${epicId}`],
    ['PATCH /api/v1/projects/epics/:id', `${p}/epics/${epicId}`, { title: secret, goal: secret }],
    ['GET /api/v1/projects/user-stories', `${p}/user-stories?projectId=${projectId}&view=detail`],
    ['GET /api/v1/projects/user-stories/:id', `${p}/user-stories/${storyId}`],
    [
      'PATCH /api/v1/projects/user-stories/:id',
      `${p}/user-stories/${storyId}`,
      { summary: secret, epicId },
    ],
    [
      'GET /api/v1/projects/user-stories/:id/agent-screenshots/:screenshotId',
      `${p}/user-stories/${storyId}/agent-screenshots/${screenshotId}?sessionId=${sessionId}`,
    ],
    ['GET /api/v1/projects/quick-chats', `${p}/quick-chats?projectId=${projectId}`],
    ['GET /api/v1/projects/quick-chats/:id', `${p}/quick-chats/${chatId}`],
    ['PATCH /api/v1/projects/quick-chats/:id', `${p}/quick-chats/${chatId}`, { title: secret }],
    ['GET /api/v1/engine/sessions', `${v1}/engine/sessions`],
    [
      'GET /api/v1/engine/sessions/:id/records',
      `${v1}/engine/sessions/${sessionId}/records?after=0`,
    ],
    [
      'GET /api/v1/engine/sessions/:id/records',
      `${v1}/engine/sessions/${chatSessionId}/records?after=0`,
    ],
    ['GET /api/v1/engine/blobs/:sha256', `${v1}/engine/blobs/${blobSha}`],
    [
      'POST /api/v1/providers/credentials/local',
      `${v1}/providers/credentials/local`,
      { providerId: 'claude-code', label: 'local' },
    ],
    [
      'POST /api/v1/providers/credentials/resolve',
      `${v1}/providers/credentials/resolve`,
      { providerId: 'openai', label: 'default' },
    ],
    [
      'POST /api/v1/providers/recommendations',
      `${v1}/providers/recommendations`,
      {
        connected: ['openai'],
        models: [
          { providerId: 'openai', modelId: 'model', name: 'Model', cost: { input: 1, output: 1 } },
        ],
      },
    ],
    ['POST /api/v1/attachments/:id/complete', `${v1}/attachments/${attachmentId}/complete`],
    ['GET /api/v1/attachments/:id', `${v1}/attachments/${attachmentId}`],
    ['GET /api/v1/projects/:projectId/agent-memories', `${pp}/agent-memories`],
    ['GET /api/v1/projects/:projectId/code-practices', `${pp}/code-practices`],
    [
      'PATCH /api/v1/projects/:projectId/code-practices/:practice',
      `${pp}/code-practices/unit_tests`,
      { enabled: false },
    ],
    ['GET /api/v1/projects/:projectId/code-practice-analysis', `${pp}/code-practice-analysis`],
    [
      'POST /api/v1/projects/:projectId/code-practice-analysis/complete',
      `${pp}/code-practice-analysis/complete`,
      { practices: practices(secret) },
    ],
    [
      'POST /api/v1/projects/:projectId/code-practice-analysis/fail',
      `${pp}/code-practice-analysis/fail`,
      { error: secret },
    ],
    [
      'POST /api/v1/projects/:projectId/code-practice-analysis/viewed',
      `${pp}/code-practice-analysis/viewed`,
      {},
    ],
    ['GET /api/v1/projects/:projectId/security-audits', `${pp}/security-audits`],
    ['GET /api/v1/projects/:projectId/initialization', `${pp}/initialization`],
    [
      'POST /api/v1/projects/:projectId/initialization/check',
      `${pp}/initialization/check`,
      { commit: hex(40) },
    ],
    [
      'POST /api/v1/projects/:projectId/initialization/repair',
      `${pp}/initialization/repair`,
      {
        previewManifest: previewManifest(),
        runConfigurations: [runConfiguration(secret)],
        reason: secret,
      },
    ],
    [
      'POST /api/v1/projects/:projectId/initialization/fail',
      `${pp}/initialization/fail`,
      { error: secret },
    ],
    ['POST /api/v1/projects/:projectId/initialization/cancel', `${pp}/initialization/cancel`, {}],
    [
      'POST /api/v1/integrations/github/connect-intents',
      `${v1}/integrations/github/connect-intents`,
      {},
    ],
    ['GET /api/v1/integrations/github/installations', `${v1}/integrations/github/installations`],
    [
      'GET /api/v1/integrations/github/installations/:id/repositories',
      `${v1}/integrations/github/installations/${installation.id}/repositories`,
    ],
    [
      'POST /api/v1/integrations/github/installations/:id/clone-token',
      `${v1}/integrations/github/installations/${installation.id}/clone-token`,
      { name: 'repo' },
    ],
    ['GET /api/v1/projects/:projectId/github', `${pp}/github`],
    [
      'PUT /api/v1/projects/:projectId/github/agent-access',
      `${pp}/github/agent-access`,
      { enabled: true },
    ],
    [
      'POST /api/v1/projects/:projectId/github/agent-token',
      `${pp}/github/agent-token`,
      { level: 'read' },
    ],
    [
      'PUT /api/v1/projects/:projectId/github/repository',
      `${pp}/github/repository`,
      { installationId: installation.id, owner: 'acme', name: 'repo' },
    ],
    [
      'POST /api/v1/projects/:projectId/github/repository/auto',
      `${pp}/github/repository/auto`,
      { candidates: [{ owner: 'acme', name: 'repo' }] },
    ],
    [
      'POST /api/v1/integrations/vercel/connect-intents',
      `${v1}/integrations/vercel/connect-intents`,
      {},
    ],
    ['GET /api/v1/integrations/vercel/connections', `${v1}/integrations/vercel/connections`],
    [
      'GET /api/v1/integrations/vercel/connections/:id/projects',
      `${v1}/integrations/vercel/connections/${connection.id}/projects`,
    ],
    ['GET /api/v1/projects/:projectId/deploy-target', `${pp}/deploy-target`],
    [
      'PUT /api/v1/projects/:projectId/deploy-target',
      `${pp}/deploy-target`,
      { connectionId: connection.id, providerProjectName: secret, manifest: {} },
    ],
    ['GET /api/v1/projects/:projectId/deployments', `${pp}/deployments`],
    [
      'POST /api/v1/projects/:projectId/deployments',
      `${pp}/deployments`,
      deploymentRequest(target.id),
    ],
    ['GET /api/v1/projects/:projectId/deployments/:id', `${pp}/deployments/${deploymentRecord.id}`],
    [
      'GET /api/v1/projects/:projectId/deployments/:id/logs',
      `${pp}/deployments/${deploymentRecord.id}/logs`,
    ],
    [
      'POST /api/v1/projects/:projectId/deployments/:id/source/complete',
      `${pp}/deployments/${deploymentRecord.id}/source/complete`,
      { artifactId: randomUUID() },
    ],
    [
      'POST /api/v1/projects/:projectId/deployments/:id/cancel',
      `${pp}/deployments/${deploymentRecord.id}/cancel`,
      {},
    ],
    [
      'GET /api/v1/preview-sessions',
      `${v1}/preview-sessions?profile=vercel-compose&userStoryId=${storyId}`,
    ],
    [
      'POST /api/v1/preview-sessions',
      `${v1}/preview-sessions`,
      {
        userStoryId: storyId,
        profile: 'vercel-compose',
        previewManifest: previewManifest(),
        cloudUploadConsentAt: new Date().toISOString(),
        operationId: randomUUID(),
      },
    ],
    ['GET /api/v1/preview-sessions/:id', `${v1}/preview-sessions/${previewId}`],
    ['GET /api/v1/preview-sessions/:id/logs', `${v1}/preview-sessions/${previewId}/logs`],
    ['GET /api/v1/preview-sessions/:id/events', `${v1}/preview-sessions/${previewId}/events`],
    [
      'POST /api/v1/preview-sessions/:id/actions',
      `${v1}/preview-sessions/${previewId}/actions`,
      { command: { type: 'stop-agent' }, operationId: randomUUID() },
    ],
    [
      'POST /api/v1/preview-sessions/:id/surface-action',
      `${v1}/preview-sessions/${previewId}/surface-action`,
      { serviceId: 'web', arguments: { action: 'screenshot' } },
    ],
    [
      'POST /api/v1/preview-sessions/:id/source/import',
      `${v1}/preview-sessions/${previewId}/source/import`,
      {
        action: 'negotiate',
        sourceRevision: hex(40),
        sanitizedTreeHash: hex(64),
        lockfileHash: hex(64),
        workspaceHash: hex(64),
      },
    ],
    [
      'POST /api/v1/preview-sessions/:id/source/export',
      `${v1}/preview-sessions/${previewId}/source/export`,
      {},
    ],
    [
      'POST /api/v1/preview-sessions/:id/access-ticket',
      `${v1}/preview-sessions/${previewId}/access-ticket`,
      {},
    ],
    [
      'POST /api/v1/preview-sessions/:id/bridge-grant',
      `${v1}/preview-sessions/${previewId}/bridge-grant`,
      {},
    ],
    [
      'POST /api/v1/preview-sessions/:id/component-preview',
      `${v1}/preview-sessions/${previewId}/component-preview`,
      { action: 'stop' },
    ],
    [
      'POST /api/v1/preview-sessions/:id/agent-server',
      `${v1}/preview-sessions/${previewId}/agent-server`,
      { action: 'start' },
    ],
    ['POST /api/v1/preview-sessions/keep-awake', `${v1}/preview-sessions/keep-awake`, { storyId }],
    ['GET /api/v1/billing', `${v1}/billing`],
    ['POST /api/v1/web/search', `${v1}/web/search`, { query: secret }],
    [
      'POST /api/v1/speech/transcriptions',
      `${v1}/speech/transcriptions`,
      { data: 'AAAA', format: 'webm' },
    ],
    ['DELETE /api/v1/projects/:projectId/github/repository', `${pp}/github/repository`],
    [
      'DELETE /api/v1/integrations/vercel/connections/:id/link',
      `${v1}/integrations/vercel/connections/${connection.id}/link`,
    ],
    ['DELETE /api/v1/account/servers/:serverId/token', `${v1}/account/servers/${serverId}/token`],
    ['DELETE /api/v1/providers/credentials/:id', `${v1}/providers/credentials/${credentialId}`],
    ['DELETE /api/v1/engine/sessions/:id', `${v1}/engine/sessions/${sessionId}`],
    ['DELETE /api/v1/projects/quick-chats/:id', `${p}/quick-chats/${chatId}`],
    ['DELETE /api/v1/projects/user-stories/:id', `${p}/user-stories/${storyId}`],
    ['DELETE /api/v1/projects/epics/:id', `${p}/epics/${epicId}`],
  ]
  return rest.map(([route, path, json]) => ({ route, path, json }))
}
