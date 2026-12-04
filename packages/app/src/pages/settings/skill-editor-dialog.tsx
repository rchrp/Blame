import * as React from "react"
import { LoaderCircleIcon } from "lucide-react"

import { SyncChoice, type SyncChoiceValue } from "@/components/sync-choice"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import type {
  SkillDraft,
  SkillEntry,
  SkillsClient,
} from "@/context/platform-skills"
import { readableError } from "@/lib/readable-error"
import { Notice } from "./mcp-server-form"

/** No `skill`: a new one, in Blame's folder. */
export type SkillEditorTarget = { skill?: SkillEntry }

const emptyDraft: SkillDraft = { name: "", description: "", instructions: "" }

export function SkillEditorDialog({
  client,
  onOpenChange,
  onSaved,
  syncAvailable,
  target,
}: {
  client: SkillsClient
  onOpenChange(open: boolean): void
  onSaved(): void
  syncAvailable: boolean
  target: SkillEditorTarget | undefined
}) {
  return (
    <Dialog open={Boolean(target)} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        {target ? (
          <SkillEditor
            key={target.skill?.file ?? "new"}
            client={client}
            skill={target.skill}
            syncAvailable={syncAvailable}
            onCancel={() => onOpenChange(false)}
            onSaved={onSaved}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

function SkillEditor({
  client,
  onCancel,
  onSaved,
  skill,
  syncAvailable,
}: {
  client: SkillsClient
  onCancel(): void
  onSaved(): void
  skill: SkillEntry | undefined
  syncAvailable: boolean
}) {
  const [draft, setDraft] = React.useState<SkillDraft | undefined>(
    skill ? undefined : emptyDraft
  )
  const [sync, setSync] = React.useState<SyncChoiceValue>("account")
  const [saving, setSaving] = React.useState(false)
  const [error, setError] = React.useState<string>()

  React.useEffect(() => {
    if (!skill) return
    let active = true
    client.read(skill.file).then(
      (read) => active && setDraft(read),
      (reason) => active && setError(readableError(reason))
    )
    return () => {
      active = false
    }
  }, [client, skill])

  const save = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!draft) return
    setSaving(true)
    setError(undefined)
    try {
      if (skill) await client.update(skill.file, draft)
      else
        await client.create({
          ...draft,
          sync: syncAvailable ? sync : "device",
        })
      onSaved()
    } catch (reason) {
      setError(readableError(reason))
    } finally {
      setSaving(false)
    }
  }

  const field = (key: keyof SkillDraft) => ({
    value: draft?.[key] ?? "",
    disabled: !draft || saving,
    onChange: (
      event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>
    ) =>
      setDraft((current) =>
        current ? { ...current, [key]: event.target.value } : current
      ),
  })

  return (
    <form className="flex min-w-0 flex-col gap-5" onSubmit={save}>
      <DialogHeader>
        <DialogTitle>{skill ? `Edit ${skill.name}` : "New skill"}</DialogTitle>
        <DialogDescription>
          {skill
            ? "Changes apply to conversations started after you save."
            : "Instructions agents load when a task calls for them. You can also start it yourself with /name in any composer."}
        </DialogDescription>
      </DialogHeader>
      <label className="flex flex-col gap-1.5 text-sm font-medium">
        Name
        <Input
          {...field("name")}
          autoFocus
          maxLength={80}
          placeholder="code-review"
        />
      </label>
      <label className="flex flex-col gap-1.5 text-sm font-medium">
        When to use it
        <Textarea
          {...field("description")}
          className="min-h-16"
          maxLength={1024}
          placeholder="Use when reviewing a pull request or a diff before merging."
        />
        <span className="font-normal text-muted-foreground">
          Agents read this to decide when the skill applies.
        </span>
      </label>
      <label className="flex flex-col gap-1.5 text-sm font-medium">
        Instructions
        <Textarea
          {...field("instructions")}
          className="min-h-56 font-mono text-xs leading-relaxed"
          placeholder={"## Steps\n\n1. Read the diff…"}
        />
      </label>
      {!skill && syncAvailable ? (
        <SyncChoice
          label="Where to keep it"
          accountHint="Your other computers get it at their next sync."
          deviceHint="It stays in this computer's skills folder."
          value={sync}
          onChange={setSync}
        />
      ) : null}
      {error ? <Notice error>{error}</Notice> : null}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          type="submit"
          disabled={
            !draft || saving || !draft.name.trim() || !draft.instructions.trim()
          }
        >
          {saving ? <LoaderCircleIcon className="animate-spin" /> : null}
          {skill ? "Save" : "Create skill"}
        </Button>
      </DialogFooter>
    </form>
  )
}
