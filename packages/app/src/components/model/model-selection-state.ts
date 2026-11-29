import type { ModelKey } from "./model-selection"

// What the model pickers remember in this browser: recent and hidden
// models, the account picked per provider, the provider filter.
export type ModelSelectionState = {
  recent: ModelKey[]
  hidden: ModelKey[]
  accounts: Record<string, string>
  providerFilter?: string
}

export function isModelState(value: unknown): value is ModelSelectionState {
  if (!value || typeof value !== "object") return false
  if (!("recent" in value) || !Array.isArray(value.recent)) return false
  if ("hidden" in value && !Array.isArray(value.hidden)) return false
  if ("providerFilter" in value && typeof value.providerFilter !== "string")
    return false
  if (
    "accounts" in value &&
    (!value.accounts ||
      typeof value.accounts !== "object" ||
      !Object.values(value.accounts).every((item) => typeof item === "string"))
  )
    return false
  const state = value as {
    recent: unknown[]
    hidden?: unknown[]
    accounts?: Record<string, string>
  }
  return (
    state.recent.every(isModelKey) && (state.hidden ?? []).every(isModelKey)
  )
}

export function isModelKey(value: unknown): value is ModelKey {
  if (!value || typeof value !== "object") return false
  if (!("providerID" in value) || typeof value.providerID !== "string")
    return false
  if (!("modelID" in value) || typeof value.modelID !== "string") return false
  return (
    !("credentialLabel" in value) ||
    value.credentialLabel === undefined ||
    typeof value.credentialLabel === "string"
  )
}
