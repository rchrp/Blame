import {
  BoxIcon,
  BrainCircuitIcon,
  GitBranchIcon,
  MicIcon,
  MonitorDownIcon,
  MonitorPlayIcon,
  ServerCogIcon,
  ServerIcon,
  Settings2Icon,
  SparklesIcon,
  UserRoundIcon,
  WandSparklesIcon,
  type LucideIcon,
} from "lucide-react"

import type { SettingsItemId, SettingsSectionId } from "./settings-section"

export type SettingsSection = {
  description: string
  icon: LucideIcon
  id: SettingsSectionId
  title: string
}

export type SettingsNavGroup = {
  /** Absent for the first group, which needs no heading. */
  title?: string
  sections: SettingsSection[]
}

// The sidebar, top to bottom: what everyone looks for first, then the agents'
// brain, what they connect to, where stories run, and the app itself.
export const settingsNavGroups: SettingsNavGroup[] = [
  {
    sections: [
      {
        description: "Appearance, windows, notifications and power.",
        icon: Settings2Icon,
        id: "general",
        title: "General",
      },
      {
        description: "Your Blame account, plan and data.",
        icon: UserRoundIcon,
        id: "account",
        title: "Account",
      },
    ],
  },
  {
    title: "AI",
    sections: [
      {
        description: "Connect providers and choose the models Blame uses.",
        icon: BrainCircuitIcon,
        id: "models",
        title: "Models",
      },
      {
        description:
          "How your agents talk and work, in every story and conversation.",
        icon: SparklesIcon,
        id: "personalization",
        title: "Personalization",
      },
      {
        description: "Dictation: the microphone and the transcription service.",
        icon: MicIcon,
        id: "voice",
        title: "Voice",
      },
    ],
  },
  {
    title: "Connectors",
    sections: [
      {
        description: "Servers that give agents external tools and context.",
        icon: ServerCogIcon,
        id: "mcp",
        title: "MCP servers",
      },
      {
        description:
          "Instructions agents load when a task calls for them, and the / commands they add.",
        icon: WandSparklesIcon,
        id: "skills",
        title: "Skills",
      },
    ],
  },
  {
    title: "Stories",
    sections: [
      {
        description: "When story previews start and how they are served.",
        icon: MonitorPlayIcon,
        id: "previews",
        title: "Previews",
      },
      {
        description:
          "The open project's repository, and what agents may do on GitHub.",
        icon: GitBranchIcon,
        id: "github",
        title: "GitHub",
      },
      {
        description:
          "The sandbox on this computer that runs Local Container stories.",
        icon: BoxIcon,
        id: "runtime",
        title: "Blame Runtime",
      },
      {
        description: "Your own Linux servers, where stories run over SSH.",
        icon: ServerIcon,
        id: "servers",
        title: "Servers",
      },
    ],
  },
  {
    title: "Blame",
    sections: [
      {
        description:
          "Version, release channel and what Blame sends on its own.",
        icon: MonitorDownIcon,
        id: "updates",
        title: "Updates & privacy",
      },
    ],
  },
]

export const settingsSections = settingsNavGroups.flatMap(
  (group) => group.sections
)

export function settingsSection(id: SettingsSectionId) {
  return settingsSections.find((section) => section.id === id)!
}

/** One setting the search finds: where it is, and the words that lead to it. */
export type SettingsSearchEntry = {
  item?: SettingsItemId
  keywords: string
  section: SettingsSectionId
  title: string
}

// Every setting by name, so the search finds it without opening each
// section. `item` is the row's `data-setting-id`, scrolled to on opening.
export const settingsSearchEntries: SettingsSearchEntry[] = [
  entry("general", "theme", "Theme", "appearance dark light mode color system"),
  entry("general", "open-projects", "Open projects", "window new window"),
  entry(
    "general",
    "system-notifications",
    "System notifications",
    "alerts notify desktop attention"
  ),
  entry(
    "general",
    "keep-awake",
    "Keep computer awake",
    "sleep standby caffeinate power battery mac agents working"
  ),
  entry(
    "account",
    "plan",
    "Blame Cloud plan",
    "subscription billing premium license"
  ),
  entry("account", "session", "Log out", "sign out session email user profile"),
  entry("account", "sign-in", "Sign in", "account login sync workspace"),
  entry("account", "export", "Export my data", "download privacy gdpr"),
  entry("account", "closure", "Close my account", "delete account remove"),
  entry(
    "models",
    "providers",
    "Provider connections",
    "api key openai anthropic claude chatgpt openrouter gemini deepseek mistral xai grok moonshot kimi zai glm minimax groq connect subscription"
  ),
  entry("models", "manage-models", "Manage models", "hide show list visible"),
  entry(
    "models",
    "agent-model",
    "Agent model",
    "default model chat development"
  ),
  entry(
    "models",
    "alternative-model",
    "Alternative model",
    "secondary setup audit prompt"
  ),
  entry(
    "personalization",
    "responseStyle",
    "Response style",
    "tone verbosity talk"
  ),
  entry("personalization", "experience", "Experience", "level beginner expert"),
  entry("personalization", "autonomy", "Autonomy", "ask approvals independent"),
  entry("personalization", "ambition", "Ambition", "scope effort default"),
  entry("voice", "microphone", "Microphone", "input dictation audio device"),
  entry(
    "voice",
    "speech-own-key",
    "Your own OpenRouter key",
    "transcription speech voice key model whisper"
  ),
  entry(
    "mcp",
    "mcp-servers",
    "Your MCP servers",
    "tools add server oauth connector"
  ),
  entry(
    "mcp",
    "mcp-import",
    "Import from other agents",
    "claude code codex cursor copy"
  ),
  entry(
    "skills",
    "skills",
    "Your skills",
    "skill.md instructions slash commands"
  ),
  entry(
    "skills",
    "new-skill",
    "Add a skill",
    "new create write github zip folder file install"
  ),
  entry(
    "skills",
    "skills-catalog",
    "Skills catalogue",
    "browse install marketplace directory anthropic library"
  ),
  entry(
    "skills",
    "skills-sync",
    "Sync skills to your account",
    "cloud devices computers"
  ),
  entry(
    "previews",
    "preview-setup-policy",
    "When a project has no preview setup",
    "analyze environment first open"
  ),
  entry(
    "previews",
    "preview-auto-start",
    "Start story previews automatically",
    "run launch"
  ),
  entry(
    "previews",
    "review-builds",
    "Serve a production build in review",
    "memory build dev server"
  ),
  entry(
    "github",
    "github-repository",
    "GitHub repository",
    "link repo github app cloud"
  ),
  entry(
    "github",
    "agent-github-access",
    "Agent access to GitHub",
    "gh token pull requests issues permissions"
  ),
  entry(
    "runtime",
    "runtime-status",
    "Blame Runtime",
    "vm sandbox local container install repair check"
  ),
  entry(
    "runtime",
    "runtime-reset",
    "Start over",
    "reset reinstall delete sandbox"
  ),
  entry("servers", "servers", "SSH servers", "ssh linux remote add server"),
  entry(
    "updates",
    "updates",
    "Check for updates",
    "version download install upgrade"
  ),
  entry("updates", "beta-channel", "Beta channel", "prerelease early"),
  entry("updates", "whats-new", "What's new", "release notes changelog"),
  entry(
    "updates",
    "update-checks",
    "Check for updates at launch",
    "privacy telemetry network"
  ),
]

function entry(
  section: SettingsSectionId,
  item: SettingsItemId,
  title: string,
  keywords: string
): SettingsSearchEntry {
  return { item, keywords, section, title }
}

/**
 * The settings whose name, section or keywords hold every word typed, best
 * first: a match in the name beats one in the keywords.
 */
export function searchSettings(query: string) {
  const words = normalize(query).split(/\s+/).filter(Boolean)
  if (!words.length) return []
  return settingsSearchEntries
    .map((candidate) => {
      const section = settingsSection(candidate.section)
      const title = normalize(candidate.title)
      const haystack = `${title} ${normalize(section.title)} ${normalize(candidate.keywords)}`
      if (!words.every((word) => haystack.includes(word))) return undefined
      const score =
        (title.startsWith(words[0]) ? 0 : 2) +
        (words.every((word) => title.includes(word)) ? 0 : 1)
      return { candidate, score }
    })
    .filter((match) => match !== undefined)
    .sort((a, b) => a.score - b.score)
    .map((match) => match.candidate)
}

function normalize(value: string) {
  return value.toLocaleLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
}
