import * as React from "react"
import {
  FolderOpenIcon,
  LibraryIcon,
  LoaderCircleIcon,
  RefreshCwIcon,
  WandSparklesIcon,
} from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { useCloudAuth } from "@/context/cloud-auth"
import { usePlatform } from "@/context/platform"
import type { SkillEntry } from "@/context/platform-skills"
import { useProjects } from "@/context/projects"
import { readableError } from "@/lib/readable-error"
import { catalogSkillOf } from "@/lib/skills-catalog"
import { useSkillsAccountSync, useSkillsSyncStatus } from "@/lib/skills-sync"
import { AgentImportButton } from "./agent-import-dialog"
import { Notice } from "./mcp-server-form"
import {
  EmptySettingsState,
  SettingsGroup,
  SettingsPanel,
} from "./settings-layout"
import {
  SkillEditorDialog,
  type SkillEditorTarget,
} from "./skill-editor-dialog"
import { SkillAddDialog, type SkillAddTarget } from "./skill-add-dialog"
import { SkillAddButtons, SkillUpdateDialog } from "./skill-add-menu"
import { SkillCatalogDialog } from "./skill-catalog-dialog"
import { SkillRow, type SkillRowActions } from "./skill-row"

/**
 * Settings → Skills: the person's own skills (Blame's folder and Claude
 * Code's), the open project's, and Blame's built-in ones. The person's own
 * can be written here, edited, removed and kept in their account; any skill
 * can be turned off on this computer.
 */
export function SkillsSettingsPanel() {
  const client = usePlatform().skills
  const project = useProjects().activeProject
  const auth = useCloudAuth()
  const syncAvailable =
    auth.mode === "account" && auth.status === "authenticated"
  const sync = useSkillsAccountSync()
  const [skills, setSkills] = React.useState<SkillEntry[]>()
  const [error, setError] = React.useState<string>()
  const [editor, setEditor] = React.useState<SkillEditorTarget>()
  const [catalogOpen, setCatalogOpen] = React.useState(false)
  const [adding, setAdding] = React.useState<SkillAddTarget>()
  const [updating, setUpdating] = React.useState<{
    skill: SkillEntry
    edited: boolean
  }>()
  const workspaceRoot = project?.path

  const reload = React.useCallback(async () => {
    if (!client) return
    try {
      setSkills(await client.list({ workspaceRoot }))
      setError(undefined)
    } catch (reason) {
      setError(readableError(reason))
    }
  }, [client, workspaceRoot])

  React.useEffect(() => {
    if (!client) return
    let active = true
    // A sync first, so the account's skills are listed too.
    void (sync?.() ?? Promise.resolve())
      .catch(() => undefined)
      .then(() => client.list({ workspaceRoot }))
      .then(
        (next) => {
          if (!active) return
          setSkills(next)
          setError(undefined)
        },
        (reason) => active && setError(readableError(reason))
      )
    return () => {
      active = false
    }
  }, [client, sync, workspaceRoot])

  if (!client)
    return (
      <SettingsPanel>
        <div className="rounded-xl border">
          <EmptySettingsState
            icon={<WandSparklesIcon />}
            message="Skills are managed from the Blame desktop app."
          />
        </div>
      </SettingsPanel>
    )

  /** A change on this computer, then the account told about it. */
  const change = async (action: () => Promise<unknown>) => {
    setError(undefined)
    try {
      await action()
    } catch (reason) {
      setError(readableError(reason))
    }
    await reload()
    if (sync) await sync().then(reload)
  }

  const actions: SkillRowActions = {
    checkUpdate: (skill) =>
      void client.checkUpdate(skill.file).then(
        (result) =>
          result.available
            ? setUpdating({ skill, edited: result.edited })
            : toast.success(`${skill.name} is up to date.`),
        (reason) => toast.error(readableError(reason))
      ),
    edit: (skill) => setEditor({ skill }),
    remove: (skill) => change(() => client.remove(skill.file)),
    reveal: (skill) => void client.reveal(skill.file),
    setEnabled: (skill, enabled) =>
      void change(() => client.setEnabled(skill.file, enabled)),
    setSync: (skill, mode) =>
      void change(() => client.setSync(skill.file, mode)),
  }

  const own = skills?.filter(
    (skill) => skill.origin === "blame" || skill.origin === "claude"
  )
  const shared = skills?.filter((skill) => skill.origin === "project")
  const builtIn = skills?.filter((skill) => skill.origin === "built-in")
  const installedNames = new Set(own?.map((skill) => skill.name.toLowerCase()))
  const installedIds = new Set(
    own?.flatMap((skill) => catalogSkillOf(skill.source)?.id ?? [])
  )

  const installed = (name: string) => {
    setCatalogOpen(false)
    setAdding(undefined)
    toast.success(`${name} is installed. It loads in new conversations.`)
    void change(async () => undefined)
  }

  const pickLocal = () =>
    void client.pickLocal().then(
      (picked) => picked && setAdding({ kind: "local", ...picked }),
      (reason) => setError(readableError(reason))
    )

  return (
    <SettingsPanel>
      <SettingsGroup
        id="skills"
        title="Your skills"
        description={<OwnSkillsSummary syncAvailable={syncAvailable} />}
        action={
          <>
            <AgentImportButton
              anchor="skills-import"
              onImported={() => void change(async () => undefined)}
            />
            <SkillAddButtons
              onBrowse={() => setCatalogOpen(true)}
              onGithub={() => setAdding({ kind: "github" })}
              onLocal={pickLocal}
              onWrite={() => setEditor({})}
            />
          </>
        }
        footer={
          syncAvailable ? (
            <span data-setting-id="skills-sync">
              Synced skills follow your account to your other computers. Turning
              one off applies to this computer only.
            </span>
          ) : (
            "Sign in to keep your skills in your account and find them on your other computers."
          )
        }
      >
        {error ? (
          <div className="pb-3">
            <Notice error>{error}</Notice>
          </div>
        ) : null}
        <SkillRows
          actions={actions}
          empty={
            <EmptySettingsState
              icon={<WandSparklesIcon />}
              title="No skill yet"
              message="Install one from the catalogue, write your own, or import those of your other agent tools. Claude Code's are read where they are."
              action={
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setCatalogOpen(true)}
                >
                  <LibraryIcon />
                  Browse catalogue
                </Button>
              }
            />
          }
          skills={own}
          syncAvailable={syncAvailable}
        />
      </SettingsGroup>

      {project ? (
        <SettingsGroup
          title="Project skills"
          project={project.name}
          description="In the project's .claude/skills or .agents/skills folder, shared with everyone through its repository. They win over yours of the same name."
        >
          <SkillRows
            actions={actions}
            empty={
              <EmptySettingsState
                icon={<FolderOpenIcon />}
                message="This project has no skill of its own."
              />
            }
            skills={shared}
            syncAvailable={false}
          />
        </SettingsGroup>
      ) : null}

      {builtIn?.length ? (
        <SettingsGroup
          title="Built into Blame"
          description="Skills Blame brings with it."
        >
          <SkillRows actions={actions} skills={builtIn} syncAvailable={false} />
        </SettingsGroup>
      ) : null}

      <SkillCatalogDialog
        client={client}
        installedIds={installedIds}
        installedNames={installedNames}
        open={catalogOpen}
        syncAvailable={syncAvailable}
        onInstalled={installed}
        onOpenChange={setCatalogOpen}
      />
      <SkillAddDialog
        client={client}
        installedNames={installedNames}
        syncAvailable={syncAvailable}
        target={adding}
        onInstalled={installed}
        onOpenChange={(open) => !open && setAdding(undefined)}
      />
      <SkillUpdateDialog
        target={updating}
        onOpenChange={(open) => !open && setUpdating(undefined)}
        onConfirm={(skill) => {
          setUpdating(undefined)
          void change(async () => {
            const result = await client.updateFromSource(skill.file)
            toast.success(
              result.changed
                ? `${result.name} is up to date. It loads in new conversations.`
                : `${result.name} was already up to date.`
            )
          })
        }}
      />
      <SkillEditorDialog
        client={client}
        syncAvailable={syncAvailable}
        target={editor}
        onOpenChange={(open) => !open && setEditor(undefined)}
        onSaved={() => {
          setEditor(undefined)
          void change(async () => undefined)
        }}
      />
    </SettingsPanel>
  )
}

function SkillRows({
  actions,
  empty,
  skills,
  syncAvailable,
}: {
  actions: SkillRowActions
  empty?: React.ReactNode
  skills: SkillEntry[] | undefined
  syncAvailable: boolean
}) {
  if (!skills)
    return (
      <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
        <LoaderCircleIcon className="size-4 animate-spin" />
        Loading skills…
      </div>
    )
  if (!skills.length) return empty ?? null
  return (
    <div>
      {skills.map((skill) => (
        <SkillRow
          key={skill.file}
          actions={actions}
          skill={skill}
          syncAvailable={syncAvailable}
        />
      ))}
    </div>
  )
}

function OwnSkillsSummary({ syncAvailable }: { syncAvailable: boolean }) {
  const status = useSkillsSyncStatus()
  const sync = useSkillsAccountSync()
  if (!syncAvailable || !sync)
    return "In your skills folders, for every project on this computer."
  if (status.phase === "syncing")
    return (
      <span className="inline-flex items-center gap-1.5">
        <LoaderCircleIcon className="size-3.5 animate-spin" />
        Syncing with your account…
      </span>
    )
  if (status.phase === "error")
    return (
      <span className="inline-flex flex-wrap items-center gap-1.5">
        <span className="text-destructive">
          Sync with your account failed: {status.message}
        </span>
        <Button
          type="button"
          variant="link"
          size="sm"
          className="h-auto p-0"
          onClick={() => void sync()}
        >
          <RefreshCwIcon />
          Try again
        </Button>
      </span>
    )
  return "In your skills folders, for every project, and in your account."
}
