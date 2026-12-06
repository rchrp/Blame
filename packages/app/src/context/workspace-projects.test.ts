import assert from "node:assert/strict"
import test from "node:test"

import type { CloudProject } from "./cloud-auth.ts"
import type { Project } from "../lib/projects.ts"
import { projectsInWorkspace, reresolvedProject } from "./workspace-projects.ts"

const project = (id: string, fields: Partial<Project> = {}): Project => ({
  id,
  name: "Watercooling-Custom",
  path: `/Users/me/${id}`,
  repositoryFingerprint: `repo-${id}`,
  initials: "WC",
  color: "bg-sky-500",
  ...fields,
})

const cloud = (id: string, fields: Partial<CloudProject> = {}) => ({
  id,
  userId: "user",
  name: "Watercooling-Custom",
  repositoryFingerprint: `repo-${id}`,
  createdAt: "2026-11-28T00:00:00.000Z",
  updatedAt: null,
  ...fields,
})

test("a project the account absorbed takes the account's id", () => {
  const local = project("local", { repositoryFingerprint: "repo" })
  const state = projectsInWorkspace({ active: "local", recent: [local] }, [
    cloud("account", { repositoryFingerprint: "repo" }),
  ])
  assert.equal(state.active, "account")
  assert.deepEqual(state.recent, [{ ...local, id: "account" }])
})

test("projects that keep their id stay the same objects", () => {
  const open = project("a")
  const other = project("b")
  const state = projectsInWorkspace({ active: "a", recent: [open, other] }, [
    cloud("b"),
    cloud("a"),
  ])
  assert.equal(state.active, "a")
  assert.equal(state.recent[0], open)
  assert.equal(state.recent[1], other)
})

test("a project the workspace lacks stays recent but is no longer open", () => {
  const gone = project("gone")
  const state = projectsInWorkspace({ active: "gone", recent: [gone] }, [
    cloud("else", { name: "Else" }),
  ])
  assert.equal(state.active, undefined)
  assert.deepEqual(state.recent, [gone])
})

test("a name never matches a project of another repository", () => {
  const mine = project("mine")
  const state = projectsInWorkspace({ recent: [mine] }, [cloud("theirs")])
  assert.deepEqual(state.recent, [mine])
})

test("a project without a repository is found by name", () => {
  const local = project("local", { repositoryFingerprint: null })
  const state = projectsInWorkspace({ active: "local", recent: [local] }, [
    cloud("account"),
  ])
  assert.equal(state.active, "account")
  assert.equal(state.recent[0]?.id, "account")
})

test("choosing the open project again switches only when its id changed", () => {
  const open = project("local")
  assert.equal(reresolvedProject(open, { ...open }), undefined)
  const moved = { ...open, id: "account" }
  assert.equal(reresolvedProject(open, moved), moved)
})
