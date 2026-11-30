import { PreviewRuntimeError } from '@blame/preview-runtime'
import { DateTime } from 'luxon'
import { createHash } from 'node:crypto'

// What identifies a managed preview (its plan, the request that made it),
// and the checks of what a request gives.

export function stableHash(value: unknown) {
  return createHash('sha256').update(stableJson(value)).digest('hex')
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`)
      .join(',')}}`
  }
  return JSON.stringify(value)
}

export function idempotentSessionId(ownerUserId: string, operationId: string) {
  const suffix = createHash('sha256')
    .update(`${ownerUserId}\0${operationId}`)
    .digest('hex')
    .slice(0, 32)
  return `preview_${suffix}`
}

export function validRecentConsent(value: string) {
  const consent = DateTime.fromISO(value)
  if (!consent.isValid || consent > DateTime.utc().plus({ minutes: 1 })) {
    throw new PreviewRuntimeError({
      code: 'PREVIEW_ACCESS_DENIED',
      message: 'Cloud upload consent is invalid.',
      retryable: false,
    })
  }
  return consent.toUTC().toISO()!
}

export function validateOperationId(value: string) {
  if (!/^[A-Za-z0-9:_-]{8,80}$/.test(value)) throw new Error('Invalid operation ID.')
}
