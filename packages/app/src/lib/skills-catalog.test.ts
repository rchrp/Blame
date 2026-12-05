import assert from "node:assert/strict"
import test from "node:test"

import {
  catalogOrigin,
  catalogSkillOf,
  catalogSkills,
  searchCatalog,
} from "./skills-catalog.ts"

test("every catalogue skill is pinned, open source and listed once", () => {
  assert.ok(catalogSkills.length > 20)
  const ids = new Set<string>()
  for (const skill of catalogSkills) {
    assert.match(skill.commit, /^[a-f0-9]{40}$/, skill.id)
    assert.match(
      skill.license,
      /^(?:Apache-2\.0|MIT|BSD-3-Clause|ISC|CC0-1\.0)$/
    )
    assert.ok(skill.name && skill.description, skill.id)
    assert.equal(skill.id, `${skill.repository}/${skill.path}`.toLowerCase())
    assert.ok(!ids.has(skill.id), skill.id)
    ids.add(skill.id)
  }
})

const skills = [
  {
    id: "o/r/skills/pdf",
    name: "pdf",
    description: "Read and fill PDF forms.",
    publisher: "Acme",
    repository: "o/r",
    path: "skills/pdf",
    commit: "a".repeat(40),
    license: "MIT",
    scripts: true,
  },
  {
    id: "p/q/skills/review",
    name: "review",
    description: "Review a pull request.",
    publisher: "Other",
    repository: "p/q",
    path: "skills/review",
    commit: "b".repeat(40),
    license: "MIT",
    scripts: false,
  },
]

test("a search matches every word, in names, descriptions and publishers", () => {
  assert.deepEqual(
    searchCatalog("PDF forms", undefined, skills).map((skill) => skill.name),
    ["pdf"]
  )
  assert.deepEqual(
    searchCatalog("other", undefined, skills).map((skill) => skill.name),
    ["review"]
  )
  assert.deepEqual(
    searchCatalog("", "Acme", skills).map((skill) => skill.name),
    ["pdf"]
  )
  assert.deepEqual(searchCatalog("pdf", "Other", skills), [])
})

test("an installed skill is matched to the catalogue skill it came from", () => {
  const source = {
    kind: "github" as const,
    repository: "O/R",
    path: "skills/pdf",
    url: "https://github.com/O/R",
  }
  assert.equal(catalogSkillOf(source, skills)?.name, "pdf")
  assert.equal(
    catalogSkillOf({ kind: "local", label: "x.zip" }, skills),
    undefined
  )
  assert.deepEqual(catalogOrigin(skills[0]!), {
    kind: "github",
    source: "o/r/skills/pdf",
    commit: "a".repeat(40),
  })
})
