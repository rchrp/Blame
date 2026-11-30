import {
  readComposerDraft,
  writeComposerDraft,
  type ComposerDraft,
} from "./composer-draft-storage.ts"

// A message leaves its composer as it is sent. One that could not be sent,
// minutes later at times (its sandbox had to wake), goes back to its own
// conversation: to its composer if it is open, else to its draft.

type Composer = (unsent: ComposerDraft) => void

const composers = new Map<string, Composer>()

/** The composer of a draft is open: what could not be sent goes back to it. */
export function openComposer(key: string, composer: Composer) {
  composers.set(key, composer)
  return () => {
    if (composers.get(key) === composer) composers.delete(key)
  }
}

export function giveBackUnsent(
  storage: Pick<Storage, "getItem" | "removeItem" | "setItem">,
  key: string,
  unsent: ComposerDraft
) {
  const composer = composers.get(key)
  if (composer) return composer(unsent)
  const draft = withUnsent(unsent, readComposerDraft(storage, key))
  try {
    writeComposerDraft(storage, key, draft)
  } catch {
    // No room for its files: what the person wrote comes first.
    writeComposerDraft(storage, key, { ...draft, fileAttachments: [] })
  }
}

/** What could not be sent, then what was written since. */
export function withUnsent(
  unsent: ComposerDraft,
  since: ComposerDraft | undefined
): ComposerDraft {
  if (!since) return unsent
  return {
    codeSelectionAttachments: [
      ...unsent.codeSelectionAttachments,
      ...since.codeSelectionAttachments,
    ],
    fileAttachments: [...unsent.fileAttachments, ...since.fileAttachments],
    markdown: [unsent.markdown.trimEnd(), since.markdown]
      .filter((text) => text.trim())
      .join("\n\n"),
  }
}
