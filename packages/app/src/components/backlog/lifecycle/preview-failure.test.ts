import assert from "node:assert/strict"
import test from "node:test"

import {
  previewFailureReport,
  type PreviewFailureKind,
} from "./preview-failure.ts"
import type { StoryPlace } from "./story-place.ts"

const places: StoryPlace[] = ["direct", "local", "server", "cloud"]

function report(
  message: string,
  { code, place = "local" }: { code?: string; place?: StoryPlace } = {}
) {
  return previewFailureReport(
    { message, ...(code ? { code } : {}) },
    { place, ...(place === "server" ? { server: { name: "my-vps" } } : {}) }
  )
}

test("a setup that is not the cause is never offered a repair", () => {
  const causes: Array<[string, PreviewFailureKind]> = [
    [
      "Error invoking remote method 'workspace:control-project-preview': ServerCallError: Compose run failed (exit code 1): Error: EACCES: permission denied, open '/workspace/_tmp_42_abc'",
      "files",
    ],
    [
      "npm error EPERM: operation not permitted, unlink '/workspace/a'",
      "files",
    ],
    [
      "mkdir: cannot create directory '/workspace/.next': Permission denied",
      "files",
    ],
    ["EROFS: read-only file system, mkdir '/workspace/dist'", "files"],
    [
      "Cannot connect to the Docker daemon at unix:///var/run/docker.sock.",
      "docker",
    ],
    [
      "permission denied while trying to connect to the Docker daemon socket",
      "docker",
    ],
    ["spawn docker ENOENT", "docker"],
    [
      "The Docker that runs this preview uses userns-remap: its containers run as other users of its computer, which cannot write to the story's files. The project's setup is not the cause and needs no change.",
      "docker-settings",
    ],
    ["write /var/lib/docker/tmp/x: no space left on device", "disk"],
    ["npm error code ENOSPC", "disk"],
    ["Bind for 127.0.0.1:3000 failed: port is already allocated", "port"],
    ["Another Blame runtime is using port 25463 on this Mac.", "runtime"],
    ["getaddrinfo EAI_AGAIN registry.npmjs.org", "network"],
    [
      "Compose run failed (exit code 1): Error: getaddrinfo EAI_AGAIN",
      "network",
    ],
    [
      "request to https://registry.npmjs.org/next failed, reason: connect ETIMEDOUT",
      "network",
    ],
    [
      'failed to resolve reference "docker.io/library/node:24": dial tcp: lookup registry-1.docker.io: no such host',
      "network",
    ],
    ["net/http: TLS handshake timeout", "network"],
    ["ServerCallError: The Blame server is not reachable.", "connection"],
    ["The Blame server connection closed.", "connection"],
    ["Failed to fetch", "connection"],
    ["The story's cloud sandbox is asleep.", "asleep"],
    ["Cloud preview request failed (401): Unauthorized access", "account"],
    ["Cloud preview request failed (429): Too many requests", "provider"],
    ["Cloud preview request failed (503): <html>", "provider"],
    [
      "Cloud preview request failed (500): ENOSPC: no space left on device",
      "disk",
    ],
    [
      "Set DATABASE_URL in the Variables tab, then start the preview.",
      "variable",
    ],
    [
      "ERR_PNPM_OUTDATED_LOCKFILE Cannot install with frozen-lockfile",
      "lockfile",
    ],
  ]
  for (const place of places)
    for (const [message, kind] of causes) {
      const shown = report(message, { place })
      assert.equal(shown.kind, kind, message)
      assert.equal(shown.repairable, false, message)
      assert.ok(shown.title && shown.detail, message)
    }
})

test("a start its own setup may explain is offered its repair", () => {
  for (const message of [
    "Preview container cannot become ready (exited): [dev] Error: Cannot find module 'next'",
    "Preview did not respond within 120 seconds",
    "Compose run failed (exit code 1): EnvValidationException",
    // Its database, its service names, its ports: what the setup wires up.
    "Error: connect ECONNREFUSED 127.0.0.1:5432",
    "getaddrinfo EAI_AGAIN postgres",
    "getaddrinfo ENOTFOUND db",
    "Error: listen EACCES: permission denied 0.0.0.0:80",
    "Error: listen EADDRINUSE: address already in use :::3000",
    "error: permission denied for table users",
  ])
    for (const place of places) {
      const shown = report(message, { place })
      assert.equal(shown.kind, "app", message)
      assert.equal(shown.repairable, true, message)
    }
})

test("a managed preview's code comes before its words", () => {
  const kinds: Array<[string, PreviewFailureKind, boolean]> = [
    ["INVALID_MANIFEST", "setup", true],
    ["UNSUPPORTED_CAPABILITY", "setup", true],
    ["PROVIDER_AUTH", "provider", false],
    ["PROVIDER_QUOTA", "provider", false],
    ["PROVIDER_UNAVAILABLE", "provider", false],
    ["PROVISION_FAILED", "provider", false],
    ["INTERNAL", "provider", false],
    ["SOURCE_SYNC_FAILED", "sync", false],
    ["SYNC_CONFLICT", "sync", false],
    ["PREVIEW_ACCESS_DENIED", "account", false],
    ["BUDGET_EXCEEDED", "account", false],
    ["ENGINE_START_FAILED", "app", true],
    ["HEALTHCHECK_FAILED", "app", true],
    ["ENDPOINT_NOT_LISTENING", "app", true],
    ["A_CODE_OF_A_NEWER_API", "app", true],
  ]
  for (const [code, kind, repairable] of kinds) {
    const shown = report("It failed", { code, place: "cloud" })
    assert.equal(shown.kind, kind, code)
    assert.equal(shown.repairable, repairable, code)
  }
  // A start's code says only that it failed: its output may say why.
  assert.equal(
    report("EACCES: permission denied, open '/workspace/a'", {
      code: "ENGINE_START_FAILED",
      place: "cloud",
    }).kind,
    "files"
  )
})

test("reads the code of a refused request, even when it is cut short", () => {
  const refused =
    "Error invoking remote method 'preview-runtime:command': CloudPreviewRequestError: Cloud preview request failed (503): " +
    JSON.stringify({
      failure: {
        code: "PROVIDER_QUOTA",
        message: "The sandbox quota is reached for this account.",
      },
    })
  for (const message of [refused, refused.slice(0, -12)]) {
    const shown = report(message, { place: "cloud" })
    assert.equal(shown.kind, "provider")
    assert.match(shown.detail, /^The sandbox quota is reached/)
    // Told again from what was kept of it, it is the same failure.
    assert.deepEqual(
      report(shown.detail, { code: shown.code, place: "cloud" }),
      shown
    )
  }
})

test("says where it happened", () => {
  const files = "EACCES: permission denied, open '/workspace/a'"
  assert.match(
    report(files, { place: "server" }).explanation!,
    /read or write them on my-vps/
  )
  assert.match(report(files, { place: "cloud" }).explanation!, /in its sandbox/)
  assert.match(
    report(files, { place: "local" }).explanation!,
    /on this computer/
  )
  assert.equal(
    report("The Blame server is not reachable.", { place: "server" }).title,
    "my-vps doesn't answer"
  )
})
