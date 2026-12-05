import * as React from "react"
import { LoaderCircleIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import type {
  SkillInstallOrigin,
  SkillsClient,
  SkillSourcePreview,
} from "@/context/platform-skills"
import { readableError } from "@/lib/readable-error"
import { Notice } from "./mcp-server-form"
import { SkillInstallView } from "./skill-install-view"

/** A GitHub address to type, or a file already picked and read. */
export type SkillAddTarget =
  | { kind: "github" }
  | {
      kind: "local"
      origin: SkillInstallOrigin
      preview: SkillSourcePreview
    }

export function SkillAddDialog({
  client,
  installedNames,
  onInstalled,
  onOpenChange,
  syncAvailable,
  target,
}: {
  client: SkillsClient
  installedNames: ReadonlySet<string>
  onInstalled(name: string): void
  onOpenChange(open: boolean): void
  syncAvailable: boolean
  target: SkillAddTarget | undefined
}) {
  return (
    <Dialog open={Boolean(target)} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        {target?.kind === "github" ? (
          <GithubSkill
            client={client}
            installedNames={installedNames}
            syncAvailable={syncAvailable}
            onInstalled={onInstalled}
          />
        ) : target?.kind === "local" ? (
          <>
            <DialogHeader>
              <DialogTitle>Add a skill from {target.preview.label}</DialogTitle>
              <DialogDescription>
                Read from your computer. Nothing is installed until you choose.
              </DialogDescription>
            </DialogHeader>
            <SkillInstallView
              client={client}
              installedNames={installedNames}
              origin={target.origin}
              preview={target.preview}
              syncAvailable={syncAvailable}
              onInstalled={onInstalled}
            />
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

function GithubSkill({
  client,
  installedNames,
  onInstalled,
  syncAvailable,
}: {
  client: SkillsClient
  installedNames: ReadonlySet<string>
  onInstalled(name: string): void
  syncAvailable: boolean
}) {
  const [source, setSource] = React.useState("")
  const [reading, setReading] = React.useState(false)
  const [error, setError] = React.useState<string>()
  const [read, setRead] = React.useState<{
    origin: SkillInstallOrigin
    preview: SkillSourcePreview
  }>()

  async function readSource(event: React.FormEvent) {
    event.preventDefault()
    const value = source.trim()
    if (!value) return
    setReading(true)
    setError(undefined)
    setRead(undefined)
    try {
      const preview = await client.preview({ source: value })
      // Pinned to the commit just read, so the install is what was shown.
      setRead({
        origin: {
          kind: "github",
          source: value,
          ...(preview.commit ? { commit: preview.commit } : {}),
        },
        preview,
      })
    } catch (reason) {
      setError(readableError(reason))
    } finally {
      setReading(false)
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Add a skill from GitHub</DialogTitle>
        <DialogDescription>
          A public repository, a folder in one, or a link to it. Blame reads it
          first: nothing is installed until you choose.
        </DialogDescription>
      </DialogHeader>
      <form className="flex gap-2" onSubmit={(event) => void readSource(event)}>
        <Input
          autoFocus
          aria-label="GitHub address"
          placeholder="owner/repo, owner/repo/path or a github.com link"
          value={source}
          onChange={(event) => setSource(event.target.value)}
        />
        <Button
          type="submit"
          variant="outline"
          disabled={reading || !source.trim()}
        >
          {reading ? <LoaderCircleIcon className="animate-spin" /> : null}
          {reading ? "Reading…" : "Read"}
        </Button>
      </form>
      {error ? <Notice error>{error}</Notice> : null}
      {read ? (
        <div className="mt-2">
          <SkillInstallView
            key={read.preview.url ?? read.preview.label}
            client={client}
            installedNames={installedNames}
            origin={read.origin}
            preview={read.preview}
            syncAvailable={syncAvailable}
            onInstalled={onInstalled}
          />
        </div>
      ) : null}
    </>
  )
}
