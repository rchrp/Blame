import assert from "node:assert/strict"
import test from "node:test"
import type {
  PreviewManifest,
  ProjectRunConfiguration,
} from "@blame/agent-runtime"

import {
  previewStartSetup,
  type StorySetupFiles,
} from "./preview-start-setup.ts"

const manifest = (id: string) =>
  ({ services: [{ id }] }) as unknown as PreviewManifest
const configuration = (services: string[], id = "web") =>
  ({ id, services }) as ProjectRunConfiguration

const picked = configuration(["web"])
const known = { accountManifest: manifest("account"), configuration: picked }
const unreadable = async () => {
  throw new Error("The story's cloud sandbox is asleep.")
}
const missing: StorySetupFiles = {
  last: undefined,
  manifest: unreadable,
  runtime: unreadable,
}

test("a start with no file of the story uses the project's setup", async () => {
  assert.deepEqual(await previewStartSetup(missing, known), {
    configuration: picked,
    manifest: known.accountManifest,
  })
  await assert.rejects(
    previewStartSetup(missing, { ...known, accountManifest: null }),
    /Set up the project's preview environment first/
  )
})

test("awake, the files its agent repaired come first", async () => {
  const repaired = configuration(["web", "worker"])
  const setup = await previewStartSetup(
    {
      last: manifest("old"),
      manifest: async () => manifest("repaired"),
      runtime: async () => ({
        configurations: [configuration(["docs"], "docs"), repaired],
      }),
    },
    known
  )
  assert.deepEqual(setup.manifest, manifest("repaired"))
  assert.deepEqual(setup.configuration.services, ["web", "worker"])
  // The one that was picked, even when its own setup no longer has it.
  const other = await previewStartSetup(
    { ...missing, runtime: async () => ({ configurations: [] }) },
    known
  )
  assert.equal(other.configuration, picked)
})

test("what it last read is better than the project's", async () => {
  const setup = await previewStartSetup(
    { ...missing, last: manifest("last") },
    known
  )
  assert.deepEqual(setup.manifest, manifest("last"))
})

test("a machine that does not answer never holds a start back", async () => {
  const never = () => new Promise<never>(() => undefined)
  const startedAt = Date.now()
  const setup = await previewStartSetup(
    { last: undefined, manifest: never, runtime: never },
    known,
    20
  )
  assert.equal(setup.manifest, known.accountManifest)
  assert.ok(Date.now() - startedAt < 1_000)
})
