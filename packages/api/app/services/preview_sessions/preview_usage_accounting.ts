// What a preview session used, from samples of its provider's counters.
//
// The counters are a machine's: they grow across its runs, sleeps included.
// A session's generation changes each time its machine wakes, and also when
// another machine replaces it, whose counters start over. So a generation
// adds to what came before only when it is another machine's.

/** What the samples of one generation say, whatever their number. */
export type GenerationUsage = {
  generation: number
  leastMemoryGbSeconds: number
  mostMemoryGbSeconds: number
  mostEstimatedCostUsd: number
}

export type UsageSample = {
  generation: number
  memoryGbSeconds: number
  cumulativeEstimatedCostUsd: number
}

// A waking machine's counters may be a little behind what its running time
// was estimated at: they are another machine's only when clearly lower.
const sameMachineSeconds = 60

/** The generations with a sample added to theirs. */
export function withUsageSample(
  generations: readonly GenerationUsage[],
  sample: UsageSample
): GenerationUsage[] {
  const memoryGbSeconds = nonNegativeFinite(sample.memoryGbSeconds)
  const estimatedCostUsd = nonNegativeFinite(sample.cumulativeEstimatedCostUsd)
  const known = generations.find(({ generation }) => generation === sample.generation)
  return [
    ...generations.filter((each) => each !== known),
    {
      generation: sample.generation,
      leastMemoryGbSeconds: Math.min(
        known?.leastMemoryGbSeconds ?? memoryGbSeconds,
        memoryGbSeconds
      ),
      mostMemoryGbSeconds: Math.max(known?.mostMemoryGbSeconds ?? 0, memoryGbSeconds),
      mostEstimatedCostUsd: Math.max(known?.mostEstimatedCostUsd ?? 0, estimatedCostUsd),
    },
  ]
}

/** The generations whose counters are clearly below what came before them. */
export function loweredGenerations(generations: readonly GenerationUsage[], memoryGb: number) {
  let most = 0
  const lowered: number[] = []
  for (const each of inOrder(generations)) {
    if (nonNegativeFinite(each.leastMemoryGbSeconds) + sameMachineSeconds * memory(memoryGb) < most)
      lowered.push(each.generation)
    most = Math.max(most, nonNegativeFinite(each.mostMemoryGbSeconds))
  }
  return lowered
}

/**
 * The session's whole use: each machine's most, added up. It never goes
 * down as samples are added. `newMachines` are the generations that began
 * on another machine.
 */
export function summarizeUsage(
  generations: readonly GenerationUsage[],
  memoryGb: number,
  newMachines: ReadonlySet<number> = new Set()
) {
  const total = { memoryGbSeconds: 0, estimatedCostUsd: 0 }
  const machine = { memoryGbSeconds: 0, estimatedCostUsd: 0 }
  const endMachine = () => {
    total.memoryGbSeconds += machine.memoryGbSeconds
    total.estimatedCostUsd += machine.estimatedCostUsd
    Object.assign(machine, { memoryGbSeconds: 0, estimatedCostUsd: 0 })
  }
  for (const each of inOrder(generations)) {
    if (newMachines.has(each.generation)) endMachine()
    machine.memoryGbSeconds = Math.max(
      machine.memoryGbSeconds,
      nonNegativeFinite(each.mostMemoryGbSeconds)
    )
    machine.estimatedCostUsd = Math.max(
      machine.estimatedCostUsd,
      nonNegativeFinite(each.mostEstimatedCostUsd)
    )
  }
  endMachine()
  return {
    activeSeconds: Math.round(total.memoryGbSeconds / memory(memoryGb)),
    estimatedCostUsd: total.estimatedCostUsd,
  }
}

/** What a sample adds to the session's cost: none when it adds nothing new. */
export function addedCostUsd(
  before: readonly GenerationUsage[],
  after: readonly GenerationUsage[],
  memoryGb: number,
  newMachines: ReadonlySet<number>
) {
  return Math.max(
    0,
    summarizeUsage(after, memoryGb, newMachines).estimatedCostUsd -
      summarizeUsage(before, memoryGb, newMachines).estimatedCostUsd
  )
}

function inOrder(generations: readonly GenerationUsage[]) {
  return [...generations].sort((left, right) => left.generation - right.generation)
}

function memory(memoryGb: number) {
  return Math.max(1, memoryGb)
}

function nonNegativeFinite(value: number) {
  return Number.isFinite(value) && value > 0 ? value : 0
}
