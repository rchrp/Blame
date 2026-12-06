import * as React from "react"
import {
  ArchiveIcon,
  CheckIcon,
  LoaderCircleIcon,
  LockIcon,
  RefreshCwIcon,
  SearchIcon,
} from "lucide-react"

import {
  filterRepositories,
  updatedLabel,
} from "@/components/clone/clone-model"
import { GithubMark } from "@/components/clone/github-mark"
import type { useGithubRepositories } from "@/components/clone/use-github-repositories"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { useRovingFocus } from "@/lib/keyboard"
import type { GithubRepository } from "@/lib/github-cloud-api"
import { cn } from "@/lib/utils"

type Github = ReturnType<typeof useGithubRepositories>

/** Pick a repository from the connected GitHub accounts. */
export function CloneGithubPanel({
  github,
  onActivate,
  onSelect,
  selectedName,
}: {
  github: Github
  onActivate(repository: GithubRepository): void
  onSelect(repository: GithubRepository | undefined): void
  selectedName?: string
}) {
  if (github.installations === undefined) {
    if (github.error) {
      return (
        <Notice
          title="GitHub could not be reached"
          text={github.error}
          action={
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={github.reload}
            >
              <RefreshCwIcon />
              Try again
            </Button>
          }
        />
      )
    }
    return <RepositorySkeleton />
  }
  if (github.installations.length === 0)
    return <ConnectGithub github={github} />
  return (
    <AccountRepositories
      github={github}
      onActivate={onActivate}
      onSelect={onSelect}
      selectedName={selectedName}
    />
  )
}

function ConnectGithub({ github }: { github: Github }) {
  return (
    <div className="grid justify-items-center gap-4 rounded-xl border bg-foreground/[0.03] px-6 py-9 text-center">
      <span className="flex size-10 items-center justify-center rounded-xl bg-foreground/[0.06] [&_svg]:size-5">
        <GithubMark />
      </span>
      <div className="grid gap-1">
        <p className="font-medium">Connect your GitHub account</p>
        <p className="max-w-sm text-sm text-muted-foreground">
          Choose from your own repositories, private ones included. Blame only
          reads the repositories you allow, and only to clone them.
        </p>
      </div>
      <Button
        type="button"
        disabled={github.waiting}
        onClick={() => void github.openGithub()}
      >
        {github.waiting ? (
          <LoaderCircleIcon className="animate-spin" />
        ) : (
          <GithubMark />
        )}
        {github.waiting ? "Waiting for GitHub…" : "Connect GitHub"}
      </Button>
      {github.waiting ? (
        <p className="text-xs text-muted-foreground">
          Finish in your browser, then come back to Blame.{" "}
          <button
            type="button"
            className="underline underline-offset-2 hover:text-foreground"
            onClick={() => void github.openGithub()}
          >
            Open GitHub again
          </button>
        </p>
      ) : null}
    </div>
  )
}

function AccountRepositories({
  github,
  onActivate,
  onSelect,
  selectedName,
}: {
  github: Github
  onActivate(repository: GithubRepository): void
  onSelect(repository: GithubRepository | undefined): void
  selectedName?: string
}) {
  const [query, setQuery] = React.useState("")
  const installations = github.installations ?? []
  const listing = github.listing

  function selectAccount(id: string) {
    github.select(id)
    onSelect(undefined)
    setQuery("")
  }

  return (
    <div className="grid gap-2">
      <div className="flex gap-2">
        {installations.length > 1 ? (
          <Select value={github.selected} onValueChange={selectAccount}>
            <SelectTrigger
              className="w-44 shrink-0 data-[size=default]:h-10"
              aria-label="GitHub account"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {installations.map((installation) => (
                <SelectItem key={installation.id} value={installation.id}>
                  {installation.accountLogin}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <span className="flex h-10 shrink-0 items-center gap-2 rounded-lg bg-foreground/[0.05] px-3 text-sm font-medium [&_svg]:size-4">
            <GithubMark />
            {installations[0]?.accountLogin}
          </span>
        )}
        <div className="relative min-w-0 flex-1">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            autoFocus
            type="search"
            autoComplete="off"
            spellCheck={false}
            className="h-10 pl-9"
            placeholder="Search repositories"
            aria-label="Search repositories"
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
        </div>
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="size-10 shrink-0"
          aria-label="Reload repositories"
          disabled={listing?.status === "loading"}
          onClick={github.reload}
        >
          <RefreshCwIcon
            className={cn(listing?.status === "loading" && "animate-spin")}
          />
        </Button>
      </div>
      <RepositoryList
        github={github}
        query={query}
        selectedName={selectedName}
        onActivate={onActivate}
        onSelect={onSelect}
      />
      <p className="text-xs text-muted-foreground">
        {listing?.status === "ready" && listing.data.truncated
          ? "Showing the 500 most recently updated. Clone any other with its address. "
          : null}
        Missing one?{" "}
        <button
          type="button"
          className="underline underline-offset-2 hover:text-foreground"
          onClick={() => void github.openGithub()}
        >
          {github.waiting
            ? "Waiting for GitHub…"
            : "Choose what Blame can see on GitHub"}
        </button>
      </p>
    </div>
  )
}

function RepositoryList({
  github,
  onActivate,
  onSelect,
  query,
  selectedName,
}: {
  github: Github
  onActivate(repository: GithubRepository): void
  onSelect(repository: GithubRepository | undefined): void
  query: string
  selectedName?: string
}) {
  const handleKeyDown = useRovingFocus(1)
  const listing = github.listing
  if (!listing || listing.status === "loading") return <RepositorySkeleton />
  if (listing.status === "error") {
    return (
      <Notice
        title="Repositories could not be loaded"
        text={listing.error}
        action={
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={github.reload}
          >
            <RefreshCwIcon />
            Try again
          </Button>
        }
      />
    )
  }
  const repositories = filterRepositories(listing.data.repositories, query)
  if (repositories.length === 0) {
    return (
      <Notice
        title={
          query.trim()
            ? `Nothing matches “${query.trim()}”`
            : "No repository to show"
        }
        text={
          query.trim()
            ? "Check the spelling, or clone it by its address."
            : `Blame cannot see any repository of ${listing.data.accountLogin} yet. Choose what it can see on GitHub.`
        }
      />
    )
  }
  return (
    <div
      role="radiogroup"
      aria-label="Repositories"
      className="h-56 overflow-y-auto overscroll-contain rounded-xl border p-1"
      onKeyDown={handleKeyDown}
    >
      {repositories.map((repository) => (
        <RepositoryRow
          key={`${repository.owner}/${repository.name}`}
          repository={repository}
          selected={repository.name === selectedName}
          onActivate={onActivate}
          onSelect={onSelect}
        />
      ))}
    </div>
  )
}

function RepositoryRow({
  onActivate,
  onSelect,
  repository,
  selected,
}: {
  onActivate(repository: GithubRepository): void
  onSelect(repository: GithubRepository): void
  repository: GithubRepository
  selected: boolean
}) {
  const updated = updatedLabel(repository.pushedAt)
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      data-roving-item
      className={cn(
        "flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left transition-colors outline-none hover:bg-foreground/[0.05] focus-visible:ring-2 focus-visible:ring-primary/40",
        selected && "bg-primary/10 hover:bg-primary/10"
      )}
      onClick={() => onSelect(repository)}
      onDoubleClick={() => onActivate(repository)}
    >
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate text-sm font-semibold">
            {repository.name}
          </span>
          {repository.isPrivate ? (
            <LockIcon
              className="size-3 shrink-0 text-muted-foreground"
              aria-label="Private"
            />
          ) : null}
          {repository.archived ? (
            <Badge variant="secondary" className="gap-1">
              <ArchiveIcon />
              Archived
            </Badge>
          ) : null}
        </span>
        <span className="truncate text-xs text-muted-foreground">
          {repository.description ?? "No description"}
        </span>
      </span>
      {updated ? (
        <span className="hidden shrink-0 text-xs text-muted-foreground sm:block">
          {updated}
        </span>
      ) : null}
      <CheckIcon
        className={cn("size-4 shrink-0 text-primary", !selected && "invisible")}
      />
    </button>
  )
}

function RepositorySkeleton() {
  return (
    <div
      className="grid h-56 content-start gap-1 rounded-xl border p-1"
      role="status"
      aria-label="Loading repositories"
    >
      {Array.from({ length: 5 }, (_, index) => (
        <div key={index} className="grid gap-1.5 px-3 py-2">
          <Skeleton className="h-4 w-1/3" />
          <Skeleton className="h-3 w-2/3" />
        </div>
      ))}
    </div>
  )
}

function Notice({
  action,
  text,
  title,
}: {
  action?: React.ReactNode
  text: string
  title: string
}) {
  return (
    <div className="grid h-56 content-center justify-items-center gap-3 rounded-xl border bg-foreground/[0.03] px-6 text-center">
      <div className="grid gap-1">
        <p className="font-medium">{title}</p>
        <p className="max-w-sm text-sm text-muted-foreground">{text}</p>
      </div>
      {action}
    </div>
  )
}
