// Settings → Skills: the skills agents load, where each lives, and the
// person's own skills kept in their Blame account.

/**
 * - `blame`: `~/.agents/skills`, the folder Blame writes;
 * - `claude`: Claude Code's `~/.claude/skills` and `~/.claude/commands`;
 * - `project`: the open project's, shared through its repository;
 * - `built-in`: Blame's own.
 */
export type SkillOrigin = "blame" | "claude" | "project" | "built-in"

export type SkillEntry = {
  name: string
  description?: string
  origin: SkillOrigin
  /** The `SKILL.md`, or the command's Markdown file. */
  file: string
  /** A `.claude/commands` file rather than a skill folder. */
  command: boolean
  /** The folder holds more than its `SKILL.md`. */
  resources: boolean
  /** Off: `settings` from Settings, `file` from its own front matter. */
  disabled?: "settings" | "file"
  userInvocable: boolean
  modelInvocable: boolean
  argumentHint?: string
  /** The person's own skill folder: Settings may edit or remove it. */
  editable: boolean
  /** Kept in the account, or on this device; absent where sync is not offered. */
  sync?: "account" | "device"
  /** Why it cannot be kept in the account, when it cannot. */
  syncBlocked?: string
  /** Where it was installed from, when Blame installed it. */
  source?:
    | {
        kind: "github"
        /** `owner/repo` */
        repository: string
        /** The skill's folder in the repository. */
        path: string
        commit?: string
        url: string
      }
    | { kind: "local"; label: string }
  /** Changed on this computer since it was installed. */
  edited?: boolean
}

/** Where a skill to install is read from. */
export type SkillInstallOrigin =
  /** `owner/repo[/path]` or a github.com link; `commit` pins it. */
  | { kind: "github"; source: string; commit?: string }
  /** A .zip, .skill or folder picked in this app's dialog. */
  | { kind: "local"; path: string }

export type SkillPreviewItem = {
  /** The skill's folder in its source: what an install names. */
  folder: string
  url?: string
} & (
  | {
      ok: true
      skill: {
        name: string
        description: string
        /** The first files; `fileCount` counts them all. */
        files: string[]
        fileCount: number
        scripts: string[]
        /** The first lines of its instructions. */
        preview: string
        bytes: number
      }
    }
  | { ok: false; name: string; problem: string }
)

/** What a source holds, read before anything is installed. */
export type SkillSourcePreview = {
  /** `owner/repo`, or the file's name. */
  label: string
  commit?: string
  url?: string
  skills: SkillPreviewItem[]
}

/** A skill as the account keeps it: its folder's text files. */
export type CloudSkill = {
  name: string
  description?: string
  /** sha256 of the files, as `skillDigest` computes it. */
  digest: string
  files: { path: string; content: string }[]
}

export type CloudSkillConfiguration = {
  skills: CloudSkill[]
  createdAt: string
  updatedAt: string | null
}

export type SkillDraft = {
  name: string
  description: string
  instructions: string
}

/** What the account should hold after a merge, and what to record once it does. */
export type SkillsCloudMerge = {
  /** The account's next list; absent when it already holds what it should. */
  next?: CloudSkill[]
  /** Digests to record as agreed once `next` is saved. */
  agreed: Record<string, string>
  /** Names the account should no longer hold. */
  dropped: string[]
}

export type SkillsClient = {
  list(input: { workspaceRoot?: string }): Promise<SkillEntry[]>
  read(file: string): Promise<SkillDraft>
  create(
    draft: SkillDraft & { sync: "account" | "device" }
  ): Promise<{ file: string }>
  update(file: string, draft: SkillDraft): Promise<{ file: string }>
  remove(file: string): Promise<void>
  setEnabled(file: string, enabled: boolean): Promise<void>
  setSync(file: string, sync: "account" | "device"): Promise<void>
  reveal(file: string): Promise<void>
  /** Reads a GitHub source: the skills it holds, nothing installed. */
  preview(input: {
    source: string
    commit?: string
  }): Promise<SkillSourcePreview>
  /** Lets the person pick a .zip, .skill or folder, then reads it. */
  pickLocal(): Promise<{
    origin: SkillInstallOrigin
    preview: SkillSourcePreview
  } | null>
  install(input: {
    origin: SkillInstallOrigin
    folder: string
    sync: "account" | "device"
  }): Promise<{ file: string }>
  /** Whether a skill from GitHub changed there since it was installed. */
  checkUpdate(
    file: string
  ): Promise<{ available: boolean; commit: string; edited: boolean }>
  /** Brings a skill from GitHub to its latest version. */
  updateFromSource(file: string): Promise<{ name: string; changed: boolean }>
  /** Brings the account's skills here and says what the account should hold. */
  mergeCloud(userId: string, skills: CloudSkill[]): Promise<SkillsCloudMerge>
  /** After `next` was saved: records the agreed digests and the drops. */
  confirmCloud(userId: string, merge: SkillsCloudMerge): Promise<void>
  /** Signing out: skills stay, but no longer follow that account. */
  detachCloud(userId: string): Promise<void>
}
