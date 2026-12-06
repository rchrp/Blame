import {
  learnedKeys,
  matchingProject,
  maximumRepositoryKeys,
  type IdentifiedProject,
} from '#services/project_identity'
import { test } from '@japa/runner'

const root = (name: string) => `root:${name.padEnd(40, '0')}`
const origin = (name: string) => `origin:${name.padEnd(40, '0')}`
const remote = (name: string) => `remote:${name.padEnd(40, '0')}`

function project(
  id: string,
  keys: string[] = [],
  options: { fingerprint?: string; name?: string; usedAt?: number } = {}
): IdentifiedProject {
  return {
    id,
    name: options.name ?? 'Blame',
    repositoryFingerprint: options.fingerprint ?? null,
    repositoryKeys: keys,
    updatedAt: { toMillis: () => options.usedAt ?? 0 },
  }
}

test.group('project identity', () => {
  test('a clone over another protocol finds the project by its first commit and origin', ({
    assert,
  }) => {
    const blame = project('blame', [root('a'), origin('blame'), remote('blame')], {
      fingerprint: 'git:ssh',
    })
    const other = project('other', [root('b'), origin('other'), remote('other')])
    const found = matchingProject([other, blame], {
      fingerprint: 'git:https',
      keys: [root('a'), origin('blame'), remote('blame')],
    })
    assert.equal(found?.id, 'blame')
  })

  test('a moved repository is found by its first commit', ({ assert }) => {
    const blame = project('blame', [root('a'), origin('azerk0'), remote('azerk0')])
    const found = matchingProject([blame], {
      keys: [root('a'), origin('rchrp'), remote('rchrp')],
    })
    assert.equal(found?.id, 'blame')
  })

  test('a project made by an earlier version is found by its fingerprint', ({ assert }) => {
    const old = project('old', [], { fingerprint: 'git:492b59c3' })
    assert.equal(
      matchingProject([old], { fingerprint: 'git:492b59c3', keys: [root('a')] })?.id,
      'old'
    )
    // Once it learned the keys, the next clone finds it without the fingerprint.
    const learned = project('old', learnedKeys(old, { keys: [root('a')] }))
    assert.equal(matchingProject([learned], { keys: [root('a')] })?.id, 'old')
  })

  test('an earlier fingerprint learned as a key finds the project for older versions', ({
    assert,
  }) => {
    const blame = project('blame', [root('a')], { fingerprint: 'git:first' })
    const keys = learnedKeys(blame, { fingerprint: 'git:second', keys: [root('a')] })
    assert.include(keys, 'legacy:git:second')
    assert.notInclude(keys, 'legacy:git:first')
    assert.equal(
      matchingProject([project('blame', keys, { fingerprint: 'git:first' })], {
        fingerprint: 'git:second',
      })?.id,
      'blame'
    )
  })

  test('a folder with no history yet finds the project this computer knew', ({ assert }) => {
    const blame = project('blame')
    assert.equal(matchingProject([blame], { knownProjectId: 'blame' })?.id, 'blame')
    assert.isUndefined(matchingProject([blame], {}))
  })

  test('other code in a known folder is another project', ({ assert }) => {
    const blame = project('blame', [root('a'), origin('blame')])
    assert.isUndefined(
      matchingProject([blame], { keys: [root('b'), origin('other')], knownProjectId: 'blame' })
    )
    // A different first commit alone is enough to tell them apart.
    assert.isUndefined(
      matchingProject([blame], { keys: [root('b'), remote('blame')], knownProjectId: 'blame' })
    )
  })

  test('a rewritten history keeps its project through the origin', ({ assert }) => {
    const blame = project('blame', [root('a'), origin('blame'), remote('blame')])
    assert.equal(
      matchingProject([blame], { keys: [root('b'), origin('blame'), remote('blame')] })?.id,
      'blame'
    )
  })

  test('a shared remote alone is not enough', ({ assert }) => {
    // Another fork of the same upstream, with nothing else in common.
    const fork = project('fork', [origin('mine'), remote('mine'), remote('upstream')])
    assert.isUndefined(matchingProject([fork], { keys: [remote('upstream')] }))
  })

  test('a fork with its own project is told apart from the original', ({ assert }) => {
    const original = project('original', [root('a'), origin('upstream'), remote('upstream')], {
      usedAt: 2,
    })
    const fork = project('fork', [root('a'), origin('mine'), remote('mine')], { usedAt: 1 })
    assert.equal(
      matchingProject([original, fork], {
        keys: [root('a'), origin('mine'), remote('mine'), remote('upstream')],
      })?.id,
      'fork'
    )
  })

  test('the most recently used project wins a tie', ({ assert }) => {
    const older = project('older', [root('a')], { usedAt: 1 })
    const newer = project('newer', [root('a')], { usedAt: 2 })
    assert.equal(matchingProject([older, newer], { keys: [root('a')] })?.id, 'newer')
  })

  test('a project from before fingerprints is still found by name', ({ assert }) => {
    const named = project('named', [], { name: 'Alpha' })
    assert.equal(matchingProject([named], { fingerprint: 'git:alpha', name: 'Alpha' })?.id, 'named')
    assert.isUndefined(matchingProject([named], { name: 'Alpha' }))
  })

  test('a project keeps at most its maximum of keys', ({ assert }) => {
    const full = project(
      'full',
      Array.from(
        { length: maximumRepositoryKeys },
        (_, index) => `remote:${String(index).padStart(40, '0')}`
      )
    )
    assert.lengthOf(learnedKeys(full, { keys: [root('a')] }), maximumRepositoryKeys)
  })
})
