import assert from "node:assert/strict"
import test from "node:test"

import {
  searchSettings,
  settingsNavGroups,
  settingsSearchEntries,
  settingsSections,
} from "./settings-catalog.ts"

test("every section is in the sidebar once, and every setting the search knows is in one", () => {
  const ids = settingsNavGroups.flatMap((group) =>
    group.sections.map((section) => section.id)
  )
  assert.equal(new Set(ids).size, ids.length)
  assert.equal(ids.length, settingsSections.length)
  for (const entry of settingsSearchEntries)
    assert.ok(ids.includes(entry.section))
})

test("the search finds a setting by its name, its section or another word for it", () => {
  assert.equal(searchSettings("theme")[0]?.item, "theme")
  assert.equal(searchSettings("dark mode")[0]?.item, "theme")
  assert.equal(searchSettings("SKILL")[0]?.section, "skills")
  assert.equal(searchSettings("openai")[0]?.item, "providers")
  assert.equal(searchSettings("deepseek")[0]?.item, "providers")
  assert.equal(searchSettings("kimi")[0]?.item, "providers")
  assert.equal(searchSettings("beta")[0]?.item, "beta-channel")
  assert.equal(searchSettings("micro")[0]?.item, "microphone")
  // Every word must match somewhere.
  assert.deepEqual(searchSettings("theme ssh"), [])
  assert.deepEqual(searchSettings("   "), [])
})

test("a name match comes before a keyword match", () => {
  const results = searchSettings("update")
  assert.equal(results[0]?.title.toLowerCase().includes("update"), true)
})
