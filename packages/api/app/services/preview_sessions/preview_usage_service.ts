import PreviewEvent from '#models/preview_event'
import PreviewSession from '#models/preview_session'
import PreviewUsageSample from '#models/preview_usage_sample'
import type PreviewSessionRepository from '#services/preview_sessions/preview_session_repository'
import {
  addedCostUsd,
  loweredGenerations,
  summarizeUsage,
  withUsageSample,
  type GenerationUsage,
} from '#services/preview_sessions/preview_usage_accounting'
import db from '@adonisjs/lucid/services/db'
import type { QueryClientContract } from '@adonisjs/lucid/types/database'
import type { PreviewRuntimeDriver } from '@blame/preview-runtime'
import { DateTime } from 'luxon'

// How long a preview session's sandbox has run, the run it is in included,
// and what it cost: samples of its provider's counters, added up
// (preview_usage_accounting.ts). Budgets add up what each sample added.

const sampleEveryMs = 2_000

export default class PreviewUsageService {
  constructor(
    private readonly repository: Pick<PreviewSessionRepository, 'get' | 'getRuntimeHandle'>,
    private readonly drivers: ReadonlyMap<string, Pick<PreviewRuntimeDriver, 'usage'>>
  ) {}

  /** Adds a sample of what the sandbox used until now, unless one is as recent. */
  async sample(sessionId: string, profile: string) {
    // Never rejects: not everyone who asks for a sample waits for it.
    try {
      const handle = await this.repository.getRuntimeHandle(sessionId)
      const session = await this.repository.get(sessionId)
      const driver = this.drivers.get(profile)
      if (!handle || !session || !driver) return
      if (await sampledNow(sessionId, session.generation)) return
      const usage = await driver.usage(handle)
      const { memoryGb } = session.resourceSize
      await db.transaction(async (client) => {
        // Reads at the same time would each add the same cost: one at a time.
        await PreviewSession.query({ client }).where('id', sessionId).forUpdate().firstOrFail()
        if (await sampledNow(sessionId, session.generation, client)) return
        const before = await generationUsages(sessionId, client)
        const after = withUsageSample(before, {
          generation: session.generation,
          memoryGbSeconds: Math.round(usage.memoryGbSeconds),
          cumulativeEstimatedCostUsd: usage.estimatedCostUsd,
        })
        const machines = await newMachines(sessionId, after, memoryGb, client)
        await PreviewUsageSample.create(
          {
            sessionId,
            generation: session.generation,
            activeCpuSeconds: Math.round(usage.activeCpuSeconds),
            memoryGbSeconds: Math.round(usage.memoryGbSeconds),
            ingressBytes: Math.round(usage.ingressBytes),
            egressBytes: Math.round(usage.egressBytes),
            snapshotBytes: Math.round(usage.snapshotBytes),
            estimatedCostUsd: addedCostUsd(before, after, memoryGb, machines),
            cumulativeEstimatedCostUsd: usage.estimatedCostUsd,
            observedAt: DateTime.fromISO(usage.observedAt),
          },
          { client }
        )
      })
    } catch {
      // Usage reconciliation is retried by the reaper and must not hide lifecycle results.
    }
  }

  /** The whole use up to the last sample: the time since is the reader's to add. */
  async summary(sessionId: string, memoryGb: number) {
    const generations = await generationUsages(sessionId)
    const last = await PreviewUsageSample.query()
      .where('sessionId', sessionId)
      .orderBy('observedAt', 'desc')
      .first()
    return {
      ...summarizeUsage(generations, memoryGb, await newMachines(sessionId, generations, memoryGb)),
      observedAt: last?.observedAt.toUTC().toISO() ?? DateTime.utc().toISO()!,
    }
  }
}

async function sampledNow(sessionId: string, generation: number, client?: QueryClientContract) {
  const latest = await PreviewUsageSample.query(client ? { client } : {})
    .where('sessionId', sessionId)
    .where('generation', generation)
    .orderBy('observedAt', 'desc')
    .first()
  return (
    Boolean(latest) &&
    DateTime.utc().diff(latest!.observedAt, 'milliseconds').milliseconds < sampleEveryMs
  )
}

async function generationUsages(
  sessionId: string,
  client?: QueryClientContract
): Promise<GenerationUsage[]> {
  const rows = (await (client ?? db)
    .from('preview_usage_samples')
    .where('session_id', sessionId)
    .groupBy('generation')
    .select('generation')
    .min('memory_gb_seconds as least')
    .max('memory_gb_seconds as most')
    .max('cumulative_estimated_cost_usd as cost')) as Array<Record<string, unknown>>
  return rows.map((row) => ({
    generation: Number(row.generation),
    leastMemoryGbSeconds: Number(row.least),
    mostMemoryGbSeconds: Number(row.most),
    mostEstimatedCostUsd: Number(row.cost),
  }))
}

/**
 * The generations another machine was made for: counters that start over,
 * as the recorded states confirm. Without any recorded, the counters alone
 * tell. Read only when some do start over, which is rare.
 */
async function newMachines(
  sessionId: string,
  generations: readonly GenerationUsage[],
  memoryGb: number,
  client?: QueryClientContract
) {
  const lowered = loweredGenerations(generations, memoryGb)
  if (!lowered.length) return new Set<number>()
  const events = await PreviewEvent.query(client ? { client } : {})
    .where('sessionId', sessionId)
    .whereIn('generation', lowered)
    .select('generation', 'state')
  return new Set(
    lowered.filter((generation) => {
      const recorded = events.filter((event) => Number(event.generation) === generation)
      return !recorded.length || recorded.some(({ state }) => hostOf(state) === 'provisioning')
    })
  )
}

function hostOf(state: string) {
  try {
    return (JSON.parse(state) as { host?: unknown }).host
  } catch {
    return undefined
  }
}
