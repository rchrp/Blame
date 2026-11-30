import {
  addedCostUsd,
  loweredGenerations,
  summarizeUsage,
  withUsageSample,
  type GenerationUsage,
  type UsageSample,
} from '#services/preview_sessions/preview_usage_accounting'
import { test } from '@japa/runner'

const memoryGb = 4
const sample = (
  generation: number,
  seconds: number,
  cumulativeEstimatedCostUsd = 0
): UsageSample => ({ generation, memoryGbSeconds: seconds * memoryGb, cumulativeEstimatedCostUsd })

/** The usage after each sample, as a person would read it. */
function readings(samples: UsageSample[], newMachines: number[] = []) {
  let generations: GenerationUsage[] = []
  let billed = 0
  return samples.map((each) => {
    const after = withUsageSample(generations, each)
    billed += addedCostUsd(generations, after, memoryGb, new Set(newMachines))
    generations = after
    return { ...summarizeUsage(after, memoryGb, new Set(newMachines)), billed }
  })
}

test.group('preview usage accounting', () => {
  test('a machine adds up across its sleeps, which count once', ({ assert }) => {
    // As a real sandbox reported it: 12.9 s, a sleep, then 10.5 s more.
    const read = readings([sample(0, 5), sample(0, 13), sample(1, 14), sample(1, 23)])
    assert.deepEqual(
      read.map(({ activeSeconds }) => activeSeconds),
      [5, 13, 14, 23]
    )
  })

  test('the time and the cost never go down, and no cost is billed twice', ({ assert }) => {
    const read = readings([
      sample(0, 60, 0.1),
      sample(0, 600, 0.3),
      // Going to sleep: its run is not in the total yet, nor running.
      sample(0, 0, 0),
      sample(0, 598, 0.45),
      // Awake again, its clock a little behind what was estimated.
      sample(1, 590, 0.45),
      sample(1, 700, 0.5),
    ])
    for (const [index, now] of read.entries()) {
      const before = read[index - 1]
      assert.isAtLeast(now.activeSeconds, before?.activeSeconds ?? 0)
      assert.isAtLeast(now.estimatedCostUsd, before?.estimatedCostUsd ?? 0)
      assert.closeTo(now.billed, now.estimatedCostUsd, 1e-9)
    }
    assert.equal(read.at(-1)!.activeSeconds, 700)
    assert.closeTo(read.at(-1)!.billed, 0.5, 1e-9)
  })

  test("what the provider's own number adds at the end of a run is billed once", ({ assert }) => {
    // Its memory is estimated while it runs; its CPU is known once it ends.
    const read = readings([sample(0, 900, 0.0212), sample(0, 947, 0.0238), sample(0, 947, 0.0238)])
    assert.closeTo(read.at(-1)!.billed, 0.0238, 1e-9)
  })

  test("another machine's use adds to what came before", ({ assert }) => {
    const samples = [sample(0, 600, 0.3), sample(1, 5, 0.01), sample(1, 100, 0.05)]
    const generations = samples.reduce<GenerationUsage[]>(withUsageSample, [])
    assert.deepEqual(loweredGenerations(generations, memoryGb), [1])
    const read = readings(samples, [1])
    assert.deepEqual(
      read.map(({ activeSeconds }) => activeSeconds),
      [600, 605, 700]
    )
    assert.closeTo(read.at(-1)!.billed, 0.35, 1e-9)
  })

  test('a woken machine is not another one, even with its clock a little behind', ({ assert }) => {
    const generations = [sample(0, 600), sample(1, 545)].reduce<GenerationUsage[]>(
      withUsageSample,
      []
    )
    assert.isEmpty(loweredGenerations(generations, memoryGb))
  })

  test('samples from before runs were counted still add up', ({ assert }) => {
    // Those stayed at what had ended: 0, then the run once it slept.
    const read = readings([sample(0, 0), sample(0, 947), sample(1, 947), sample(1, 1500)])
    assert.deepEqual(
      read.map(({ activeSeconds }) => activeSeconds),
      [0, 947, 947, 1500]
    )
  })

  test('numbers that make no sense count for nothing', ({ assert }) => {
    const read = readings([sample(0, Number.NaN, Number.NaN), sample(0, -5, -1), sample(0, 2, 0.1)])
    assert.equal(read.at(-1)!.activeSeconds, 2)
    assert.closeTo(read.at(-1)!.billed, 0.1, 1e-9)
  })
})
