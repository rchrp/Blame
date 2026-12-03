// The voice note being transcribed, kept on this computer until its text is
// back, so a failed transcription or a closed app never loses it.

import type { SpeechTarget } from "./speech-session-store"

export type SavedSpeechRecording = {
  audio: Blob
  key: string
  target?: SpeechTarget
}

const databaseName = "blame.app.speech"
const storeName = "recordings"
// There is one recorder, so there is at most one recording to keep.
const recordId = "pending"

// Storage that fails leaves the recording in memory, where Retry still has it.
export async function saveSpeechRecording(recording: SavedSpeechRecording) {
  await run("readwrite", (store) => store.put(recording, recordId)).catch(
    () => undefined
  )
}

export async function removeSpeechRecording() {
  await run("readwrite", (store) => store.delete(recordId)).catch(
    () => undefined
  )
}

export async function readSpeechRecording() {
  const value = await run("readonly", (store) => store.get(recordId)).catch(
    () => undefined
  )
  return value as SavedSpeechRecording | undefined
}

async function run(
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => IDBRequest
) {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(storeName)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  try {
    return await new Promise<unknown>((resolve, reject) => {
      const transaction = database.transaction(storeName, mode)
      const request = operation(transaction.objectStore(storeName))
      transaction.oncomplete = () => resolve(request.result)
      transaction.onabort = () => reject(transaction.error)
    })
  } finally {
    database.close()
  }
}
