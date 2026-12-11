import assert from "node:assert/strict"
import test from "node:test"
import {
  engineImageSource,
  holdEngineImage,
  loadEngineImage,
  subscribeEngineImages,
} from "./engine-image.ts"

const connection = { url: "https://api.test", token: "t" }
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
let fetches: string[] = []
let status = 200
globalThis.fetch = (async (url: string) => {
  fetches.push(url)
  return new Response(status === 200 ? png : null, { status })
}) as typeof fetch

const id = (n: number) => n.toString(16).padStart(64, "0")
const arrived = () =>
  new Promise<void>((resolve) => {
    const stop = subscribeEngineImages(() => {
      stop()
      resolve()
    })
  })

test("an image is read once, and every view gets the same link", async () => {
  fetches = []
  const ready = arrived()
  loadEngineImage(connection, id(1))
  loadEngineImage(connection, id(1))
  await ready
  loadEngineImage(connection, id(1))
  assert.equal(fetches.length, 1)
  assert.match(engineImageSource(id(1)) ?? "", /^blob:/)
})

test("a missing image is not asked for again right away", async () => {
  fetches = []
  status = 500
  const ready = arrived()
  loadEngineImage(connection, id(2))
  await ready
  loadEngineImage(connection, id(2))
  status = 200
  assert.equal(engineImageSource(id(2)), null)
  assert.equal(fetches.length, 1)
})

test("past the limit the oldest images go, never one on screen", async () => {
  const shown = holdEngineImage(id(3))
  let ready = arrived()
  loadEngineImage(connection, id(3))
  await ready
  const first = engineImageSource(id(3))
  for (let n = 100; n < 140; n += 1) {
    ready = arrived()
    loadEngineImage(connection, id(n))
    await ready
  }
  assert.equal(engineImageSource(id(3)), first)
  assert.equal(engineImageSource(id(100)), undefined)
  assert.ok(engineImageSource(id(139)))
  shown()
})
