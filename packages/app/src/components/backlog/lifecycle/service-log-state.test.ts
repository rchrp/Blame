import assert from "node:assert/strict"
import test from "node:test"

import { previewState, type PreviewStateInput } from "./preview-state.ts"
import { serviceLogState } from "./service-log-state.ts"
import type { StoryPlace } from "./story-place.ts"

const places: StoryPlace[] = ["direct", "local", "server", "cloud"]

function logs(
  place: StoryPlace,
  preview: Partial<PreviewStateInput>,
  input: Partial<Parameters<typeof serviceLogState>[0]> = {}
) {
  return serviceLogState({
    loading: false,
    service: "web",
    services: undefined,
    state: previewState({
      link: "connected",
      place,
      server: { name: "my-vps", state: "connected" },
      setup: { status: "ready" },
      workspace: true,
      ...preview,
    }),
    stopped: false,
    ...input,
  })
}

test("services not known yet load, and are never said to be missing", () => {
  for (const place of places) {
    assert.deepEqual(logs(place, { setup: { status: "loading" } }), {
      loading: true,
      title: "",
    })
    assert.equal(logs(place, {}, { services: 0 }).title, "No services")
  }
})

test("a service is never said to be stopped before it is known", () => {
  for (const place of places)
    assert.deepEqual(
      logs(place, { unknown: true }, { services: 2, stopped: true }),
      { title: "Loading logs…" }
    )
})

test("what keeps the logs away is said, not a wait or an empty list", () => {
  for (const place of places) {
    assert.equal(
      logs(place, { setup: { status: "none" } }).title,
      "No preview environment yet"
    )
    assert.equal(
      logs(place, { setup: { status: "preparing" } }).title,
      "Setting up the preview environment"
    )
    const unreadable = logs(place, {
      setup: { error: "Error: Bad gateway", status: "failed" },
    })
    assert.equal(unreadable.title, "The preview setup couldn't be read")
    assert.equal(unreadable.description, "Bad gateway")
  }
  const asleep = logs("cloud", { link: "asleep" }, { services: 2 })
  assert.equal(asleep.title, "The sandbox is asleep")
  assert.match(asleep.description!, /^Start the preview to wake it/)
  assert.equal(
    logs(
      "server",
      { link: "away", server: { name: "my-vps", state: "unreachable" } },
      { services: 2 }
    ).title,
    "my-vps is not connected"
  )
})

test("a known service says why it has no output", () => {
  const known = { services: 2 }
  for (const place of places) {
    assert.equal(
      logs(place, {}, { ...known, error: "late", stopped: true }).title,
      "Service not started",
      "a stopped service has no logs to fail to read"
    )
    const failed = logs(
      place,
      {},
      {
        ...known,
        error:
          "Error invoking remote method 'workspace:logs': Error: No such container",
      }
    )
    assert.equal(failed.title, "The logs couldn't be read")
    assert.equal(failed.description, "No such container")
    assert.equal(
      logs(place, {}, { ...known, loading: true }).title,
      "Loading logs…"
    )
    assert.equal(
      logs(place, {}, known).description,
      "web hasn't written anything yet."
    )
  }
})
