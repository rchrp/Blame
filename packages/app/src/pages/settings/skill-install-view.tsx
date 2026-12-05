import * as React from "react"
import {
  ArrowLeftIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  FileCodeIcon,
  LoaderCircleIcon,
  TriangleAlertIcon,
  WandSparklesIcon,
} from "lucide-react"

import { SyncChoice, type SyncChoiceValue } from "@/components/sync-choice"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { usePlatform } from "@/context/platform"
import type {
  SkillInstallOrigin,
  SkillPreviewItem,
  SkillsClient,
  SkillSourcePreview,
} from "@/context/platform-skills"
import { readableError } from "@/lib/readable-error"
import { Notice } from "./mcp-server-form"

type ReadySkill = Extract<SkillPreviewItem, { ok: true }>

/**
 * What a source holds, read before anything is written: its skills to pick
 * from when it holds several, then the one picked, with its files, its
 * scripts and the start of its instructions, and Install.
 */
export function SkillInstallView({
  client,
  installedHere = false,
  installedNames,
  license,
  onInstalled,
  origin,
  preview,
  syncAvailable,
}: {
  client: SkillsClient
  /** This very skill is installed (a catalogue skill, by its source). */
  installedHere?: boolean
  /** Lowercase names of the skills already here. */
  installedNames: ReadonlySet<string>
  license?: string
  onInstalled(name: string): void
  origin: SkillInstallOrigin
  preview: SkillSourcePreview
  syncAvailable: boolean
}) {
  const single = preview.skills.length === 1 ? preview.skills[0] : undefined
  const [picked, setPicked] = React.useState<SkillPreviewItem | undefined>(
    single
  )
  if (!picked)
    return (
      <SkillPicker
        installedNames={installedNames}
        preview={preview}
        onPick={setPicked}
      />
    )
  return (
    <div>
      {single ? null : (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="mb-2 -ml-2"
          onClick={() => setPicked(undefined)}
        >
          <ArrowLeftIcon />
          All skills in {preview.label}
        </Button>
      )}
      {picked.ok ? (
        <SkillDetail
          key={picked.folder}
          client={client}
          installed={installedHere}
          nameTaken={installedNames.has(picked.skill.name.toLowerCase())}
          item={picked}
          license={license}
          origin={origin}
          preview={preview}
          syncAvailable={syncAvailable}
          onInstalled={onInstalled}
        />
      ) : (
        <Notice error>
          {picked.name} cannot be installed: {picked.problem}
        </Notice>
      )}
    </div>
  )
}

function SkillPicker({
  installedNames,
  onPick,
  preview,
}: {
  installedNames: ReadonlySet<string>
  onPick(item: SkillPreviewItem): void
  preview: SkillSourcePreview
}) {
  return (
    <div>
      <p className="mb-2 text-sm text-muted-foreground">
        {preview.label} holds {preview.skills.length} skills. Pick one to see
        what it contains.
      </p>
      <div className="max-h-[50vh] overflow-y-auto rounded-lg border">
        {preview.skills.map((item) => {
          const name = item.ok ? item.skill.name : item.name
          return (
            <button
              key={item.folder}
              type="button"
              className="flex w-full items-start gap-3 border-b px-3 py-2.5 text-left last:border-b-0 hover:bg-muted/60"
              onClick={() => onPick(item)}
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="truncate text-sm font-medium">{name}</span>
                  {item.ok && installedNames.has(name.toLowerCase()) ? (
                    <Badge variant="secondary" className="font-normal">
                      Installed
                    </Badge>
                  ) : null}
                </div>
                <p
                  className={`line-clamp-1 text-xs ${item.ok ? "text-muted-foreground" : "text-destructive"}`}
                >
                  {item.ok ? item.skill.description : item.problem}
                </p>
              </div>
              <ChevronRightIcon className="mt-1 size-4 shrink-0 text-muted-foreground" />
            </button>
          )
        })}
      </div>
    </div>
  )
}

function SkillDetail({
  client,
  installed,
  item,
  nameTaken,
  license,
  onInstalled,
  origin,
  preview,
  syncAvailable,
}: {
  client: SkillsClient
  installed: boolean
  item: ReadySkill
  nameTaken: boolean
  license?: string
  onInstalled(name: string): void
  origin: SkillInstallOrigin
  preview: SkillSourcePreview
  syncAvailable: boolean
}) {
  const platform = usePlatform()
  const [sync, setSync] = React.useState<SyncChoiceValue>("account")
  const [installing, setInstalling] = React.useState(false)
  const [error, setError] = React.useState<string>()
  const { skill } = item
  const url = item.url ?? preview.url

  async function install() {
    setInstalling(true)
    setError(undefined)
    try {
      await client.install({
        origin,
        folder: item.folder,
        sync: syncAvailable ? sync : "device",
      })
      onInstalled(skill.name)
    } catch (reason) {
      setError(readableError(reason))
      setInstalling(false)
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-start gap-3">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted">
          <WandSparklesIcon className="size-4" />
        </div>
        <div className="min-w-0">
          <div className="text-sm font-medium">{skill.name}</div>
          <p className="mt-0.5 text-sm text-muted-foreground">
            {skill.description}
          </p>
          <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            {url && platform.openExternalLink ? (
              <button
                type="button"
                className="inline-flex items-center gap-1 underline-offset-2 hover:text-foreground hover:underline"
                onClick={() => platform.openExternalLink?.(url)}
              >
                {preview.label}
                <ExternalLinkIcon className="size-3" />
              </button>
            ) : (
              <span>{preview.label}</span>
            )}
            {preview.commit ? (
              <span className="font-mono">{preview.commit.slice(0, 7)}</span>
            ) : null}
            <span>
              {skill.fileCount} {skill.fileCount === 1 ? "file" : "files"} ·{" "}
              {formatBytes(skill.bytes)}
            </span>
            {license ? <span>{license}</span> : null}
          </p>
        </div>
      </div>

      {skill.scripts.length ? (
        <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-sm">
          <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <div>
            {skill.scripts.length === 1
              ? "It contains a script an agent may run when the skill asks: "
              : "It contains scripts an agent may run when the skill asks: "}
            <span className="font-mono text-xs">
              {skill.scripts.slice(0, 4).join(", ")}
              {skill.scripts.length > 4
                ? ` and ${skill.scripts.length - 4} more`
                : ""}
            </span>
            . Blame copies {skill.scripts.length === 1 ? "it" : "them"} as plain
            files and runs nothing when it installs. Add skills only from
            sources you trust.
          </div>
        </div>
      ) : null}

      <div>
        <div className="mb-1.5 flex items-center gap-1.5 text-sm font-medium">
          <FileCodeIcon className="size-4" />
          Instructions
        </div>
        <pre className="max-h-48 overflow-auto rounded-lg border bg-muted/40 px-3 py-2 font-mono text-xs leading-relaxed whitespace-pre-wrap">
          {skill.preview}
          {skill.preview.split("\n").length >= 12 ? "\n…" : ""}
        </pre>
      </div>

      {syncAvailable && !installed && !nameTaken ? (
        <SyncChoice
          label="Where to keep it"
          accountHint="Your other computers install it at their next sync."
          deviceHint="It stays in this computer's skills folder."
          value={sync}
          onChange={setSync}
        />
      ) : null}

      {error ? <Notice error>{error}</Notice> : null}
      {nameTaken && !installed ? (
        <Notice>
          You already have a skill named “{skill.name}”. Remove it first to
          install this one.
        </Notice>
      ) : null}

      <div className="flex justify-end">
        <Button
          type="button"
          disabled={installed || nameTaken || installing}
          onClick={() => void install()}
        >
          {installing ? <LoaderCircleIcon className="animate-spin" /> : null}
          {installed ? "Installed" : installing ? "Installing…" : "Install"}
        </Button>
      </div>
    </div>
  )
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}
