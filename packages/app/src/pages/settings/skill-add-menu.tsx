import {
  ChevronDownIcon,
  FolderUpIcon,
  GitBranchIcon,
  LibraryIcon,
  PencilLineIcon,
  PlusIcon,
} from "lucide-react"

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
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { usePlatform } from "@/context/platform"
import type { SkillEntry } from "@/context/platform-skills"

/** Settings → Skills' header: the catalogue, and the other ways to add one. */
export function SkillAddButtons({
  onBrowse,
  onGithub,
  onLocal,
  onWrite,
}: {
  onBrowse(): void
  onGithub(): void
  onLocal(): void
  onWrite(): void
}) {
  const platform = usePlatform()
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        data-setting-id="skills-catalog"
        onClick={onBrowse}
      >
        <LibraryIcon />
        Browse catalogue
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" size="sm" data-setting-id="new-skill">
            <PlusIcon />
            Add skill
            <ChevronDownIcon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto min-w-48">
          <DropdownMenuItem onSelect={onWrite}>
            <PencilLineIcon />
            Write a new skill
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onGithub}>
            <GitBranchIcon />
            From GitHub…
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onLocal}>
            <FolderUpIcon />
            {platform.platform === "darwin"
              ? "From a .zip or a folder…"
              : "From a .zip file…"}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  )
}

/** Confirms bringing a skill from GitHub to its latest version. */
export function SkillUpdateDialog({
  onConfirm,
  onOpenChange,
  target,
}: {
  onConfirm(skill: SkillEntry): void
  onOpenChange(open: boolean): void
  target: { skill: SkillEntry; edited: boolean } | undefined
}) {
  const source = target?.skill.source
  return (
    <AlertDialog open={Boolean(target)} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Update “{target?.skill.name}”?</AlertDialogTitle>
          <AlertDialogDescription>
            A newer version is on GitHub
            {source?.kind === "github" ? ` (${source.repository})` : ""}.
            {target?.edited
              ? " Your changes to this skill are replaced by it; the"
              : " The"}{" "}
            current version is kept in Blame&apos;s skills backups.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={() => target && onConfirm(target.skill)}>
            Update
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
