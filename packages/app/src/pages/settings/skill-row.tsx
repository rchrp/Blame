import * as React from "react"
import {
  CloudIcon,
  ExternalLinkIcon,
  FileTextIcon,
  FolderSearchIcon,
  HardDriveIcon,
  MoreHorizontalIcon,
  PencilIcon,
  RefreshCwIcon,
  Trash2Icon,
  WandSparklesIcon,
} from "lucide-react"

import { SyncBadge } from "@/components/sync-choice"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Switch } from "@/components/ui/switch"
import type { SkillEntry } from "@/context/platform-skills"
import { usePlatform } from "@/context/platform"
import { catalogSkillOf } from "@/lib/skills-catalog"

export type SkillRowActions = {
  edit(skill: SkillEntry): void
  remove(skill: SkillEntry): Promise<void>
  reveal(skill: SkillEntry): void
  setEnabled(skill: SkillEntry, enabled: boolean): void
  setSync(skill: SkillEntry, mode: "account" | "device"): void
  /** A skill from GitHub: whether a newer version is there. */
  checkUpdate(skill: SkillEntry): void
}

export function SkillRow({
  actions,
  skill,
  syncAvailable,
}: {
  actions: SkillRowActions
  skill: SkillEntry
  syncAvailable: boolean
}) {
  const [removing, setRemoving] = React.useState(false)
  const builtIn = skill.origin === "built-in"
  const offInFile = skill.disabled === "file"
  const Icon = skill.command ? FileTextIcon : WandSparklesIcon
  const canSync = syncAvailable && skill.editable && !skill.command

  return (
    <div className="flex items-start gap-3 border-b py-3.5 last:border-b-0">
      <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted">
        <Icon className="size-4" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate text-sm font-medium">{skill.name}</span>
          {skill.origin === "claude" ? (
            <Badge variant="outline" className="font-normal">
              Claude Code
            </Badge>
          ) : null}
          {skill.command ? (
            <Badge variant="outline" className="font-normal">
              Command
            </Badge>
          ) : null}
          <SourceBadge skill={skill} />
          {canSync && skill.sync ? (
            <SyncBadge
              mode={skill.sync}
              title={
                skill.syncBlocked
                  ? `Stays on this device: ${skill.syncBlocked}`
                  : skill.sync === "account"
                    ? "Kept in your account. Click to keep it on this device only."
                    : "On this device only. Click to keep it in your account."
              }
              onClick={
                skill.syncBlocked
                  ? undefined
                  : () =>
                      actions.setSync(
                        skill,
                        skill.sync === "account" ? "device" : "account"
                      )
              }
            />
          ) : null}
        </div>
        {skill.description ? (
          <p className="mt-0.5 line-clamp-2 text-sm text-muted-foreground">
            {skill.description}
          </p>
        ) : null}
        <SkillUsage skill={skill} />
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {builtIn ? null : (
          <SkillMenu
            actions={actions}
            canSync={canSync && !skill.syncBlocked}
            skill={skill}
            onRemove={() => setRemoving(true)}
          />
        )}
        {builtIn ? null : (
          <Switch
            aria-label={`Use the ${skill.name} skill`}
            checked={!skill.disabled}
            disabled={offInFile}
            title={
              offInFile
                ? "Turned off in its own file (disabled: true)."
                : undefined
            }
            onCheckedChange={(enabled) => actions.setEnabled(skill, enabled)}
          />
        )}
      </div>
      <RemoveSkillDialog
        open={removing}
        skill={skill}
        synced={canSync && skill.sync === "account"}
        onConfirm={async () => {
          setRemoving(false)
          await actions.remove(skill)
        }}
        onOpenChange={setRemoving}
      />
    </div>
  )
}

/** Where Blame installed it from: a catalogue publisher, GitHub, a file. */
function SourceBadge({ skill }: { skill: SkillEntry }) {
  const source = skill.source
  if (!source) return null
  const label =
    source.kind === "local"
      ? "Imported"
      : (catalogSkillOf(source)?.publisher ?? source.repository)
  const where =
    source.kind === "local"
      ? `Installed from ${source.label}`
      : `Installed from ${source.repository}${source.path ? `/${source.path}` : ""}`
  return (
    <Badge
      variant="outline"
      className="font-normal text-muted-foreground"
      title={skill.edited ? `${where}, changed here since.` : `${where}.`}
    >
      {label}
      {skill.edited ? " · edited" : ""}
    </Badge>
  )
}

/** How the skill starts: `/name`, by the agent on its own, or both. */
function SkillUsage({ skill }: { skill: SkillEntry }) {
  const parts = [
    skill.userInvocable
      ? `/${skill.name}${skill.argumentHint ? ` ${skill.argumentHint}` : ""}`
      : undefined,
    skill.modelInvocable ? "used by agents when it fits" : "only when asked",
    skill.disabled === "file" ? "off in its own file" : undefined,
  ].filter(Boolean)
  return (
    <p className="mt-1 truncate font-mono text-xs text-muted-foreground/80">
      {parts.join(" · ")}
    </p>
  )
}

function SkillMenu({
  actions,
  canSync,
  onRemove,
  skill,
}: {
  actions: SkillRowActions
  canSync: boolean
  onRemove(): void
  skill: SkillEntry
}) {
  const platform = usePlatform()
  const finder = platform.platform === "darwin" ? "Finder" : "the file manager"
  const github = skill.source?.kind === "github" ? skill.source : undefined
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={`More for ${skill.name}`}
        >
          <MoreHorizontalIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-44">
        {skill.editable ? (
          <DropdownMenuItem onSelect={() => actions.edit(skill)}>
            <PencilIcon />
            Edit
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem onSelect={() => actions.reveal(skill)}>
          <FolderSearchIcon />
          Show in {finder}
        </DropdownMenuItem>
        {github && platform.openExternalLink ? (
          <DropdownMenuItem
            onSelect={() => platform.openExternalLink?.(github.url)}
          >
            <ExternalLinkIcon />
            View on GitHub
          </DropdownMenuItem>
        ) : null}
        {github && skill.editable ? (
          <DropdownMenuItem onSelect={() => actions.checkUpdate(skill)}>
            <RefreshCwIcon />
            Check for updates
          </DropdownMenuItem>
        ) : null}
        {canSync ? (
          <DropdownMenuItem
            onSelect={() =>
              actions.setSync(
                skill,
                skill.sync === "account" ? "device" : "account"
              )
            }
          >
            {skill.sync === "account" ? <HardDriveIcon /> : <CloudIcon />}
            {skill.sync === "account"
              ? "Keep on this device only"
              : "Keep in my account"}
          </DropdownMenuItem>
        ) : null}
        {skill.editable ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={onRemove}>
              <Trash2Icon />
              Remove
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function RemoveSkillDialog({
  onConfirm,
  onOpenChange,
  open,
  skill,
  synced,
}: {
  onConfirm(): void
  onOpenChange(open: boolean): void
  open: boolean
  skill: SkillEntry
  synced: boolean
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Remove “{skill.name}”?</AlertDialogTitle>
          <AlertDialogDescription>
            {skill.origin === "claude"
              ? "Its folder goes to the Trash, so Claude Code loses it too."
              : "Its folder goes to the Trash, where you can still get it back."}
            {synced
              ? " It also leaves your account; your other computers remove their copy at their next sync, unless it was changed there."
              : ""}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onConfirm}>
            Remove
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
