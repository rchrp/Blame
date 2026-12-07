import GithubAppInstallation from '#models/github_app_installation'
import PreviewSession from '#models/preview_session'
import Project from '#models/project'
import ProjectDeployTarget from '#models/project_deploy_target'
import ProjectDeployment from '#models/project_deployment'
import VercelConnection from '#models/vercel_connection'
import WorkspaceTransferService from '#services/workspace_transfer_service'
import type { Account, Call } from '#tests/helpers/cross_account'
import {
  auditSnapshot,
  created,
  firstId,
  hex,
  message,
  onePixelPng,
  previewManifest,
  runConfiguration,
  sha256,
} from '#tests/helpers/cross_account_fixtures'
import { otherRequests } from '#tests/helpers/cross_account_requests'
import { DateTime } from 'luxon'
import { randomUUID } from 'node:crypto'

/**
 * The owner's records, made through the API wherever a test can, and the
 * list of requests that reach every route with them.
 */
export async function buildOwnerWorld(owner: Account, secret: string) {
  const calls: Call[] = []
  const refused: string[] = []
  const send = async (route: string, path: string, body?: unknown, raw?: Call['raw']) => {
    const call: Call = { route, path, json: body, raw }
    calls.push(call)
    const answer = await owner.send(call)
    if (answer.status >= 400)
      refused.push(
        `${route}: the owner could not set up (${answer.status} ${answer.text.slice(0, 300)})`
      )
    return { ...answer, json: () => JSON.parse(answer.text) as Record<string, any> }
  }
  const v1 = '/api/v1'
  const p = `${v1}/projects`

  const project = await send(`POST ${p}`, p, {
    name: `${secret} app`,
    repositoryFingerprint: `git:${secret}`,
    repositoryKeys: [`root:${hex(16)}`],
  })
  const projectId = project.json().data.id as string
  const pp = `${p}/${projectId}`

  const epic = await send(`POST ${p}/epics`, `${p}/epics`, {
    projectId,
    title: secret,
    goal: secret,
  })
  const epicId = epic.json().data.id as string
  const story = await send(`POST ${p}/user-stories`, `${p}/user-stories`, {
    projectId,
    title: secret,
    summary: secret,
    epicId,
  })
  const storyId = story.json().data.id as string
  const chatSessionId = `chat-${randomUUID()}`
  const chat = await send(`POST ${p}/quick-chats`, `${p}/quick-chats`, {
    projectId,
    title: secret,
    engineSessionId: chatSessionId,
  })
  const chatId = chat.json().data.id as string

  const sessionId = `session-${randomUUID()}`
  const records = { records: [created(1), message(2, secret)], projectId }
  await send(
    `POST ${v1}/engine/sessions/:id/records`,
    `${v1}/engine/sessions/${sessionId}/records`,
    undefined,
    {
      body: JSON.stringify(records),
      contentType: 'application/octet-stream',
    }
  )
  await send(
    `POST ${v1}/engine/sessions/:id/records`,
    `${v1}/engine/sessions/${chatSessionId}/records`,
    undefined,
    {
      body: JSON.stringify({ records: [created(1), message(2, secret)], projectId }),
      contentType: 'application/octet-stream',
    }
  )
  const blob = Buffer.from(`blob ${secret}`)
  const blobSha = sha256(blob)
  await send(
    `PUT ${v1}/engine/blobs/:sha256`,
    `${v1}/engine/blobs/${blobSha}?mediaType=text%2Fplain`,
    undefined,
    {
      body: blob,
      contentType: 'application/octet-stream',
    }
  )

  await send(`POST ${v1}/providers/credentials`, `${v1}/providers/credentials`, {
    providerId: 'openai',
    label: 'default',
    apiKey: secret,
  })
  await send(`POST ${v1}/providers/credentials/oauth`, `${v1}/providers/credentials/oauth`, {
    providerId: 'chatgpt',
    label: 'subscription',
    apiKey: secret,
    oauthCredentials: { access: secret, refresh: secret, expires: Date.now() + 86_400_000 },
  })
  const credentials = await send(`GET ${v1}/providers/credentials`, `${v1}/providers/credentials`)
  const credentialId = firstId(credentials.text)

  const attachmentId = randomUUID()
  const attachmentBytes = Buffer.from(`attachment ${secret}`)
  await send(`POST ${v1}/attachments/uploads`, `${v1}/attachments/uploads`, {
    id: attachmentId,
    checksumSha256: sha256(attachmentBytes),
    name: `${secret}.txt`,
    size: attachmentBytes.byteLength,
    type: 'text/plain',
  })
  await send(`POST ${v1}/attachments/:id/content`, `${v1}/attachments/${attachmentId}/content`, {
    content: attachmentBytes.toString('base64'),
  })

  const screenshotId = sha256(Buffer.from(onePixelPng, 'base64'))
  await send(
    `PUT ${p}/user-stories/:id/agent-screenshots/:screenshotId`,
    `${p}/user-stories/${storyId}/agent-screenshots/${screenshotId}`,
    { content: onePixelPng, mimeType: 'image/png', sessionId }
  )

  const memory = {
    files: [{ hash: hex(64), path: 'src/index.ts' }],
    objective: secret,
    sourceRevisionId: hex(40),
    storyId,
    summary: secret,
    symbols: [secret],
  }
  await send(`POST ${p}/:projectId/agent-memories`, `${pp}/agent-memories`, {
    ...memory,
    fingerprint: sha256(Buffer.from(JSON.stringify(memory))),
  })
  const auditId = randomUUID()
  await send(`PUT ${p}/:projectId/security-audits/:auditId`, `${pp}/security-audits/${auditId}`, {
    audit: auditSnapshot(projectId, auditId, secret),
  })
  await send(`POST ${p}/:projectId/initialization/start`, `${pp}/initialization/start`, {
    providerId: 'openai',
    modelId: 'model',
  })
  await send(`POST ${p}/:projectId/initialization/complete`, `${pp}/initialization/complete`, {
    previewManifest: previewManifest(),
    runConfigurations: [runConfiguration(secret)],
  })
  await send(
    `POST ${p}/:projectId/code-practice-analysis/start`,
    `${pp}/code-practice-analysis/start`,
    {
      providerId: 'openai',
      modelId: 'model',
    }
  )

  const serverId = `server-${hex(8)}`
  await send(
    `POST ${v1}/account/servers/:serverId/token`,
    `${v1}/account/servers/${serverId}/token`
  )
  await send(`PUT ${v1}/account/ai-preferences`, `${v1}/account/ai-preferences`, {
    agentModel: {
      providerId: 'openai',
      modelId: 'model',
      credentialLabel: 'default',
      reasoningEffort: null,
    },
    alternativeModel: {
      providerId: 'openai',
      modelId: 'model',
      credentialLabel: 'default',
      reasoningEffort: null,
    },
    personalization: {
      responseStyle: 'concise',
      experience: 'new',
      autonomy: 'ask',
      ambition: 'quick',
    },
  })
  await send(`PUT ${v1}/account/mcp-configurations`, `${v1}/account/mcp-configurations`, {
    servers: [
      {
        name: secret,
        transport: 'stdio',
        command: 'echo',
        disabled: false,
        secrets: { env: { TOKEN: secret } },
      },
    ],
  })
  await send(`PUT ${v1}/account/skill-configurations`, `${v1}/account/skill-configurations`, {
    skills: [
      {
        name: secret,
        description: secret,
        digest: hex(64),
        files: [{ path: 'SKILL.md', contentBase64: Buffer.from(secret).toString('base64') }],
      },
    ],
  })

  // Records a test cannot make through the API: they come from GitHub,
  // Vercel and the sandbox runner.
  const installation = await GithubAppInstallation.create({
    userId: owner.user.id,
    installationId: String(Date.now()),
    accountLogin: secret,
  })
  await Project.query().where('id', projectId).update({
    githubInstallationId: installation.id,
    githubRepositoryOwner: 'acme',
    githubRepositoryName: secret,
    githubAgentAccess: true,
  })
  const connection = await VercelConnection.create({
    userId: owner.user.id,
    configurationId: `icfg_${hex(8)}`,
    scopeType: 'personal',
    teamId: null,
    scopeKey: `user:${hex(8)}`,
    scopeDisplayName: secret,
    encryptedAccessToken: secret,
    status: 'active',
  })
  const target = await ProjectDeployTarget.create({
    projectId,
    vercelConnectionId: connection.id,
    vercelProjectId: `prj_${hex(8)}`,
    vercelProjectName: secret,
    rootDirectory: '.',
    deploymentManifest: {} as never,
  })
  const deploymentRecord = await ProjectDeployment.create({
    projectId,
    targetId: target.id,
    vercelConnectionId: connection.id,
    operationId: randomUUID(),
    sourceRevision: hex(40),
    sourceBranch: secret,
    workspaceHash: hex(64),
    manifestHash: hex(64),
    localChangeCount: 0,
    fileCount: 1,
    sourceBytes: 1,
    status: 'building',
  })
  const previewId = `pvs_${hex(16)}`
  await PreviewSession.create({
    id: previewId,
    userStoryId: storyId,
    ownerUserId: owner.user.id,
    profile: 'vercel-compose',
    desired: {},
    state: {},
    plan: {},
    planHash: hex(64),
    planVersion: 1,
    resourceVcpus: 2,
    resourceMemoryGb: 4,
    lastActivityAt: DateTime.utc(),
  } as never)

  const bundle = await new WorkspaceTransferService().export(owner.user.id)
  await send(`PUT ${v1}/account/workspace`, `${v1}/account/workspace`, bundle)

  const setupCount = calls.length
  calls.push(
    ...otherRequests({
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
      installationId: installation.id,
      connectionId: connection.id,
      targetId: target.id,
      deploymentId: deploymentRecord.id,
      previewId,
    })
  )

  return {
    calls,
    refused,
    setupCount,
    projectId,
    ids: [
      projectId,
      epicId,
      storyId,
      chatId,
      chatSessionId,
      sessionId,
      blobSha,
      credentialId,
      attachmentId,
      auditId,
      installation.id,
      connection.id,
      target.id,
      deploymentRecord.id,
      previewId,
    ],
  }
}
