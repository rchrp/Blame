import { createHash, randomBytes, randomUUID } from 'node:crypto'

/** Request bodies and records for the cross-account isolation test. */

export function firstId(text: string) {
  const match = /"id":"([^"]+)"/.exec(text)
  if (!match) throw new Error(`No id in ${text}`)
  return match[1]
}

export function hex(length: number) {
  return randomBytes(Math.ceil(length / 2))
    .toString('hex')
    .slice(0, length)
}

export function sha256(bytes: Buffer) {
  return createHash('sha256').update(bytes).digest('hex')
}

export function created(seq: number) {
  return {
    seq,
    at_ms: 1_700_000_000_000 + seq,
    type: 'session_created',
    config: {
      purpose: 'development',
      workspace_root: '/work',
      model: { provider: 'anthropic', model: 'm' },
    },
  }
}

export function message(seq: number, text: string) {
  return {
    seq,
    at_ms: 1_700_000_000_000 + seq,
    type: 'user_message',
    turn: 'turn-1',
    input: [{ type: 'text', text }],
    delivery: 'turn',
  }
}

export function auditSnapshot(projectId: string, id: string, secret: string) {
  const now = new Date().toISOString()
  return {
    candidateCount: 1,
    findings: [{ fingerprint: secret, status: 'open', title: secret }],
    id,
    mode: 'standard',
    projectId,
    rejectedCandidateCount: 0,
    scannerVersions: {},
    scope: { type: 'repository' },
    sequence: 1,
    sessionIds: [],
    startedAt: now,
    status: 'completed',
    updatedAt: now,
    version: 1,
  }
}

export function previewManifest() {
  return {
    confidence: 'high',
    project: { root: '.' },
    setup: [],
    services: [
      {
        id: 'web',
        kind: 'preview',
        container: { image: 'node:22-bookworm' },
        command: 'pnpm dev',
        endpoints: [
          {
            id: 'http',
            protocol: 'http',
            port: 3000,
            healthcheck: { type: 'http', path: '/', timeoutMs: 30_000 },
          },
        ],
      },
    ],
    caches: [],
    risks: [],
    probes: [],
  }
}

export function runConfiguration(secret: string) {
  return {
    id: 'web',
    name: secret,
    command: 'pnpm dev',
    cwd: '.',
    default: true,
    category: 'web',
    services: ['web'],
    previewService: 'web',
    scopes: ['frontend'],
  }
}

export function practices(secret: string) {
  return ['coding_style', 'unit_tests', 'layered_architecture', 'commit_message_convention'].map(
    (practice) => ({ practice, detected: true, comment: secret })
  )
}

export function deploymentRequest(targetId: string) {
  return {
    targetId,
    operationId: randomUUID(),
    manifest: {},
    snapshot: {
      sourceRevision: hex(40),
      sourceBranch: 'main',
      detached: false,
      workspaceHash: hex(64),
      manifestHash: hex(64),
      localChangeCount: 0,
      fileCount: 1,
      sourceBytes: 1,
    },
    archive: { sha256: hex(64), size: 1 },
  }
}

export const onePixelPng =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
