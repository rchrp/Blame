import assert from "node:assert/strict"
import test from "node:test"

import {
  composerDraftStorageKey,
  emptyComposerDraft,
  readComposerDraft,
  writeComposerDraft,
  type ComposerDraft,
} from "./composer-draft-storage.ts"
import { giveBackUnsent, openComposer, withUnsent } from "./unsent-drafts.ts"

const key = composerDraftStorageKey("project", "backlog", "story")
const other = composerDraftStorageKey("project", "backlog", "other")
const code = {
  content: "a()",
  endLine: 1,
  id: "code",
  path: "a.ts",
  startLine: 1,
}
const file = (id: string) => ({
  content: "aGVsbG8=",
  id,
  name: `${id}.txt`,
  size: 5,
  type: "text/plain",
})
const unsent: ComposerDraft = {
  codeSelectionAttachments: [code],
  fileAttachments: [file("unsent")],
  markdown: "Make it blue",
}

function device(room = Number.POSITIVE_INFINITY) {
  const values = new Map<string, string>()
  return {
    getItem: (name: string) => values.get(name) ?? null,
    removeItem: (name: string) => void values.delete(name),
    setItem(name: string, value: string) {
      if (value.length > room) throw new Error("QuotaExceededError")
      values.set(name, value)
    },
  }
}

test("a message that could not be sent goes back to its own story, wherever the person is", () => {
  const storage = device()
  // Another story is open by then.
  const shown: ComposerDraft[] = []
  const close = openComposer(other, (draft) => void shown.push(draft))
  giveBackUnsent(storage, key, unsent)
  assert.deepEqual(readComposerDraft(storage, key), unsent)
  assert.equal(readComposerDraft(storage, other), undefined)
  assert.deepEqual(shown, [])
  close()
})

test("its composer, opened again meanwhile, shows it at once", () => {
  const storage = device()
  const first: ComposerDraft[] = []
  const second: ComposerDraft[] = []
  const closeFirst = openComposer(key, (draft) => void first.push(draft))
  // The next one may open before the first one is gone.
  const closeSecond = openComposer(key, (draft) => void second.push(draft))
  closeFirst()
  giveBackUnsent(storage, key, unsent)
  assert.deepEqual([first, second], [[], [unsent]])
  assert.equal(readComposerDraft(storage, key), undefined)
  closeSecond()
  giveBackUnsent(storage, key, unsent)
  assert.equal(second.length, 1)
  assert.deepEqual(readComposerDraft(storage, key), unsent)
})

test("what was written since is kept after it", () => {
  const storage = device()
  const since: ComposerDraft = {
    ...emptyComposerDraft,
    fileAttachments: [file("since")],
    markdown: "And bigger",
  }
  writeComposerDraft(storage, key, since)
  giveBackUnsent(storage, key, { ...unsent, markdown: "Make it blue\n" })
  assert.deepEqual(readComposerDraft(storage, key), {
    codeSelectionAttachments: [code],
    fileAttachments: [file("unsent"), file("since")],
    markdown: "Make it blue\n\nAnd bigger",
  })
  assert.deepEqual(withUnsent(unsent, undefined), unsent)
  assert.deepEqual(withUnsent(unsent, emptyComposerDraft), unsent)
  assert.equal(withUnsent(emptyComposerDraft, since).markdown, "And bigger")
})

test("its text comes back even without room for its files", () => {
  const storage = device(300)
  giveBackUnsent(storage, key, {
    ...unsent,
    fileAttachments: [{ ...file("large"), content: "a".repeat(400) }],
  })
  const draft = readComposerDraft(storage, key)
  assert.equal(draft?.markdown, "Make it blue")
  assert.deepEqual(draft?.codeSelectionAttachments, [code])
  assert.deepEqual(draft?.fileAttachments, [])
})
