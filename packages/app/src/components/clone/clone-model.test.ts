import assert from "node:assert/strict"
import test from "node:test"

import {
  addressError,
  cloneTarget,
  filterRepositories,
  updatedLabel,
} from "./clone-model.ts"
import type { GithubRepository } from "../../lib/github-cloud-api.ts"

const repository = (
  name: string,
  fields: Partial<GithubRepository> = {}
): GithubRepository => ({
  name,
  owner: "acme",
  isPrivate: false,
  description: null,
  defaultBranch: "main",
  pushedAt: null,
  archived: false,
  ...fields,
})

test("a public GitHub repository is cloned over https, without a token", () => {
  const target = cloneTarget({
    kind: "github",
    installationId: "i1",
    repository: repository("web"),
  })
  assert.deepEqual(target, {
    url: "https://github.com/acme/web.git",
    folderName: "web",
    label: "acme/web",
    github: undefined,
  })
})

test("a private one asks for a token for that repository", () => {
  const target = cloneTarget({
    kind: "github",
    installationId: "i1",
    repository: repository("web", { isPrivate: true }),
  })
  assert.deepEqual(target?.github, { installationId: "i1", name: "web" })
})

test("an address gives its own folder name, or nothing while it is wrong", () => {
  assert.equal(
    cloneTarget({ kind: "address", url: "git@github.com:acme/api.git" })
      ?.folderName,
    "api"
  )
  assert.equal(cloneTarget({ kind: "address", url: "acme/api" }), undefined)
})

test("an address is only called wrong once something is typed", () => {
  assert.equal(addressError(""), undefined)
  assert.equal(addressError("   "), undefined)
  assert.equal(addressError("https://github.com/acme/web.git"), undefined)
  assert.match(addressError("nonsense") ?? "", /repository address/)
})

test("filters by every typed word, in the name, owner or description", () => {
  const list = [
    repository("web", { description: "The marketing site" }),
    repository("api"),
    repository("web-admin"),
  ]
  assert.deepEqual(
    filterRepositories(list, "WEB").map((item) => item.name),
    ["web", "web-admin"]
  )
  assert.deepEqual(
    filterRepositories(list, "web market").map((item) => item.name),
    ["web"]
  )
  assert.deepEqual(
    filterRepositories(list, "acme/api").map((item) => item.name),
    ["api"]
  )
  assert.equal(filterRepositories(list, "  "), list)
})

test("says how long ago a repository changed", () => {
  const now = new Date("2026-12-06T12:00:00Z")
  assert.equal(updatedLabel(null, now), undefined)
  assert.equal(updatedLabel("2026-12-06T08:00:00Z", now), "Updated today")
  assert.equal(updatedLabel("2026-12-05T08:00:00Z", now), "Updated yesterday")
  assert.equal(updatedLabel("2026-12-01T08:00:00Z", now), "Updated 5 days ago")
  assert.equal(
    updatedLabel("2026-09-01T08:00:00Z", now),
    "Updated 3 months ago"
  )
  assert.equal(updatedLabel("2024-12-01T08:00:00Z", now), "Updated 2 years ago")
})
