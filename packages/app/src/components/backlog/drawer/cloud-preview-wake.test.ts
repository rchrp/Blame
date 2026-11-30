import assert from "node:assert/strict"
import test from "node:test"
import type { PreviewSessionView } from "@blame/preview-runtime"

import { wakeCloudPreview } from "./cloud-preview-wake.ts"

function session(host: string, message?: string) {
  return {
    desired: { host: "active" },
    id: "preview_a",
    state: { host },
    ...(message ? { failure: { message } } : {}),
  } as PreviewSessionView
}

function sandbox(answers: Array<PreviewSessionView | Error>) {
  const commands: string[] = []
  let time = 0
  return {
    commands,
    client: {
      async command(input: { command: { type: string } }) {
        commands.push(input.command.type)
        return session("resuming")
      },
      async get() {
        const answer = answers.length > 1 ? answers.shift()! : answers[0]!
        if (answer instanceof Error) throw answer
        return answer
      },
    } as unknown as Parameters<typeof wakeCloudPreview>[0],
    clock: {
      now: () => time,
      wait: async (milliseconds: number) => {
        time += milliseconds
      },
    },
  }
}

test("waking shows each state, past an answer that did not come", async () => {
  const { client, clock, commands } = sandbox([
    session("resuming"),
    new TypeError("Failed to fetch"),
    session("running"),
  ])
  const shown: string[] = []
  const woken = await wakeCloudPreview(
    client,
    session("suspended"),
    (next) => {
      shown.push(next.state.host)
      return next
    },
    clock
  )
  assert.equal(woken.state.host, "running")
  assert.deepEqual(commands, ["resume-host"])
  assert.deepEqual(shown, ["resuming", "resuming", "running"])
})

test("a sandbox already awake is left alone", async () => {
  const { client, clock, commands } = sandbox([session("running")])
  const awake = session("running")
  assert.equal(
    await wakeCloudPreview(client, awake, (next) => next, clock),
    awake
  )
  assert.deepEqual(commands, [])
})

test("one that cannot wake says why, and never loads for ever", async () => {
  const failed = sandbox([session("failed", "The runner was replaced.")])
  await assert.rejects(
    wakeCloudPreview(
      failed.client,
      session("suspended"),
      (next) => next,
      failed.clock
    ),
    /The runner was replaced/
  )
  const slow = sandbox([session("resuming")])
  await assert.rejects(
    wakeCloudPreview(
      slow.client,
      session("suspended"),
      (next) => next,
      slow.clock
    ),
    /did not wake in time/
  )
  const lost = sandbox([new TypeError("Failed to fetch")])
  await assert.rejects(
    wakeCloudPreview(
      lost.client,
      session("suspended"),
      (next) => next,
      lost.clock
    ),
    /Failed to fetch/
  )
})
