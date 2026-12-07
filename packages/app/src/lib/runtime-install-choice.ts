import * as React from "react"

import type { RuntimeInstallChoice } from "./runtime-lifecycle.ts"

// Whether the Blame Runtime installs on its own (see RuntimeInstallChoice).
// Kept on this computer: the runtime is this computer's.

const storageKey = "blame.runtime-install.v1"
const eventName = "blame:runtime-install-choice"
const choices = new Set(["auto", "declined", "done"])

export function readRuntimeInstallChoice(): RuntimeInstallChoice {
  try {
    const value = localStorage.getItem(storageKey)
    return value && choices.has(value) ? (value as RuntimeInstallChoice) : undefined
  } catch {
    return undefined
  }
}

export function saveRuntimeInstallChoice(choice: Exclude<RuntimeInstallChoice, undefined>) {
  if (readRuntimeInstallChoice() === choice) return
  try {
    localStorage.setItem(storageKey, choice)
  } catch {
    // This window still acts on it; another asks again.
  }
  window.dispatchEvent(new Event(eventName))
}

/** First run: install by default, unless the person already chose. */
export function installRuntimeByDefault() {
  if (readRuntimeInstallChoice() === undefined) saveRuntimeInstallChoice("auto")
}

function subscribe(callback: () => void) {
  window.addEventListener(eventName, callback)
  window.addEventListener("storage", callback)
  return () => {
    window.removeEventListener(eventName, callback)
    window.removeEventListener("storage", callback)
  }
}

export function useRuntimeInstallChoice(): RuntimeInstallChoice {
  return React.useSyncExternalStore(subscribe, readRuntimeInstallChoice, () => undefined)
}
