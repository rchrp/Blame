import * as React from "react"
import {
  ArrowLeftIcon,
  CheckIcon,
  ChevronRightIcon,
  LoaderCircleIcon,
  SearchIcon,
} from "lucide-react"

import { Badge } from "@/components/ui/badge"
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
  SkillsClient,
  SkillSourcePreview,
} from "@/context/platform-skills"
import { readableError } from "@/lib/readable-error"
import {
  type CatalogSkill,
  catalogOrigin,
  catalogPublishers,
  searchCatalog,
} from "@/lib/skills-catalog"
import { Notice } from "./mcp-server-form"
import { SkillInstallView } from "./skill-install-view"

/**
 * Settings → Skills → Browse: the catalogue's skills, searched and
 * filtered by publisher, each read from GitHub at its pinned commit before
 * it is installed.
 */
export function SkillCatalogDialog({
  onOpenChange,
  open,
  ...props
}: {
  client: SkillsClient
  /** Catalogue ids of the skills installed from it. */
  installedIds: ReadonlySet<string>
  installedNames: ReadonlySet<string>
  onInstalled(name: string): void
  onOpenChange(open: boolean): void
  open: boolean
  syncAvailable: boolean
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Skills catalogue</DialogTitle>
          <DialogDescription>
            Open-source skills from public repositories. Each is read from
            GitHub before you install it.
          </DialogDescription>
        </DialogHeader>
        {/* Inside the content, so each opening starts on the list. */}
        <CatalogBody {...props} />
      </DialogContent>
    </Dialog>
  )
}

function CatalogBody({
  client,
  installedIds,
  installedNames,
  onInstalled,
  syncAvailable,
}: {
  client: SkillsClient
  installedIds: ReadonlySet<string>
  installedNames: ReadonlySet<string>
  onInstalled(name: string): void
  syncAvailable: boolean
}) {
  const [query, setQuery] = React.useState("")
  const [publisher, setPublisher] = React.useState<string>()
  const [opened, setOpened] = React.useState<CatalogSkill>()
  const results = searchCatalog(query, publisher)
  const installed = (skill: CatalogSkill) => installedIds.has(skill.id)

  return opened ? (
    <div className="min-h-0 overflow-y-auto">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="mb-2 -ml-2"
        onClick={() => setOpened(undefined)}
      >
        <ArrowLeftIcon />
        Catalogue
      </Button>
      <CatalogSkillDetail
        key={opened.id}
        client={client}
        installedHere={installed(opened)}
        installedNames={installedNames}
        skill={opened}
        syncAvailable={syncAvailable}
        onInstalled={onInstalled}
      />
    </div>
  ) : (
    <>
      <div className="space-y-2">
        <div className="relative">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            autoFocus
            aria-label="Search the catalogue"
            className="pl-8"
            placeholder="Search skills"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <div className="flex flex-wrap gap-1.5" role="group">
          {[undefined, ...catalogPublishers].map((name) => (
            <Button
              key={name ?? "all"}
              type="button"
              size="xs"
              variant={publisher === name ? "secondary" : "ghost"}
              aria-pressed={publisher === name}
              onClick={() => setPublisher(name)}
            >
              {name ?? "All"}
            </Button>
          ))}
        </div>
      </div>
      <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1">
        {results.length ? (
          results.map((skill) => (
            <button
              key={skill.id}
              type="button"
              className="flex w-full items-start gap-3 border-b py-3 text-left last:border-b-0 hover:bg-muted/50"
              onClick={() => setOpened(skill)}
            >
              <div className="min-w-0 flex-1 px-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium">{skill.name}</span>
                  <span className="text-xs text-muted-foreground">
                    {skill.publisher}
                  </span>
                  {installed(skill) ? (
                    <Badge variant="secondary" className="font-normal">
                      <CheckIcon />
                      Installed
                    </Badge>
                  ) : null}
                </div>
                <p className="mt-0.5 line-clamp-2 text-sm text-muted-foreground">
                  {skill.description}
                </p>
              </div>
              <ChevronRightIcon className="mt-1 mr-1 size-4 shrink-0 text-muted-foreground" />
            </button>
          ))
        ) : (
          <p className="py-10 text-center text-sm text-muted-foreground">
            No skill matches this search.
          </p>
        )}
      </div>
    </>
  )
}

function CatalogSkillDetail({
  client,
  installedHere,
  installedNames,
  onInstalled,
  skill,
  syncAvailable,
}: {
  client: SkillsClient
  installedHere: boolean
  installedNames: ReadonlySet<string>
  onInstalled(name: string): void
  skill: CatalogSkill
  syncAvailable: boolean
}) {
  const [preview, setPreview] = React.useState<SkillSourcePreview>()
  const [error, setError] = React.useState<string>()
  const origin = catalogOrigin(skill)

  React.useEffect(() => {
    let active = true
    client.preview(catalogOrigin(skill)).then(
      (read) => active && setPreview(read),
      (reason) => active && setError(readableError(reason))
    )
    return () => {
      active = false
    }
  }, [client, skill])

  if (error) return <Notice error>{error}</Notice>
  if (!preview)
    return (
      <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
        <LoaderCircleIcon className="size-4 animate-spin" />
        Reading {skill.name} from GitHub…
      </div>
    )
  return (
    <SkillInstallView
      client={client}
      installedHere={installedHere}
      installedNames={installedNames}
      license={skill.license}
      origin={origin}
      preview={preview}
      syncAvailable={syncAvailable}
      onInstalled={onInstalled}
    />
  )
}
