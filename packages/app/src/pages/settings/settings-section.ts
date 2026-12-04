import { navigate } from "@/components/navigation/navigation"

export type SettingsSectionId =
  | "general"
  | "account"
  | "models"
  | "personalization"
  | "voice"
  | "mcp"
  | "skills"
  | "previews"
  | "github"
  | "runtime"
  | "servers"
  | "updates"

/**
 * Ids an older build, or an older agent timeline, may still name: "desktop"
 * held updates, the runtime and GitHub before they got sections of their own.
 */
const legacySections: Record<string, SettingsSectionId> = {
  desktop: "runtime",
}

export function settingsSectionId(value: string): SettingsSectionId | undefined {
  if (value in legacySections) return legacySections[value]
  return (sectionIds as readonly string[]).includes(value)
    ? (value as SettingsSectionId)
    : undefined
}

const sectionIds = [
  "general",
  "account",
  "models",
  "personalization",
  "voice",
  "mcp",
  "skills",
  "previews",
  "github",
  "runtime",
  "servers",
  "updates",
] as const satisfies readonly SettingsSectionId[]

/**
 * A setting inside a section (a row's or group's `data-setting-id`): Settings
 * scrolls to it and marks it for a moment when it opens there.
 */
export type SettingsItemId = string

// The section (and item) the next opening of Settings shows, then forgotten.
let requestedSection: SettingsSectionId | undefined
let requestedItem: SettingsItemId | undefined

export function openSettings(
  section?: SettingsSectionId,
  item?: SettingsItemId
) {
  requestedSection = section
  requestedItem = item
  navigate("/settings")
}

/** Settings on the form where the person's own OpenRouter key goes. */
export function openSpeechKeySettings() {
  openSettings("voice", "speech-own-key")
}

export function requestedSettingsItem() {
  return requestedItem
}

export function requestedSettingsSection() {
  return requestedSection
}

export function clearRequestedSettingsSection() {
  requestedSection = undefined
  requestedItem = undefined
}
