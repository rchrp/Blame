import * as React from "react"
import { FolderIcon, GitBranchPlusIcon } from "lucide-react"
import { projectNameError } from "@blame/agent-runtime/project-name"

import {
  addressError,
  cloneTarget,
  type CloneSource,
} from "@/components/clone/clone-model"
import { CloneGithubPanel } from "@/components/clone/clone-github-panel"
import { GithubMark } from "@/components/clone/github-mark"
import { useCloneRepository } from "@/components/clone/use-clone-repository"
import { useGithubRepositories } from "@/components/clone/use-github-repositories"
import {
  newProjectPath,
  useNewProjectLocation,
} from "@/components/new-project/use-new-project-location"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { usePlatform } from "@/context/platform"
import { useProjects } from "@/context/projects"
import type { GithubRepository } from "@/lib/github-cloud-api"

const parentKey = "blame.clone.parent.v1"
const tabKey = "blame.clone.tab.v1"

type Tab = "github" | "address"

/**
 * Clones a repository onto this computer, picked from the person's GitHub
 * accounts or typed as an https or ssh address, then hands its folder to
 * `onCloned`, which opens it as a project.
 */
export function CloneRepositoryDialog({
  onCloned,
  onOpenChange,
  open,
}: {
  onCloned(path: string): void | Promise<void>
  onOpenChange(open: boolean): void
  open: boolean
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open ? (
        <CloneDialogContent
          onCloned={onCloned}
          onClose={() => onOpenChange(false)}
        />
      ) : null}
    </Dialog>
  )
}

function CloneDialogContent({
  onClose,
  onCloned,
}: {
  onClose(): void
  onCloned(path: string): void | Promise<void>
}) {
  const platform = usePlatform()
  const projects = useProjects()
  const [tab, setTab] = React.useState<Tab>(storedTab)
  const [chosen, setChosen] = React.useState<GithubRepository>()
  const [address, setAddress] = React.useState("")
  const [parentPath, setParentPath] = React.useState(() =>
    defaultParent(
      projects.activeProject?.path ?? projects.recentProjects[0]?.path
    )
  )
  const [folderOverride, setFolderOverride] = React.useState<string>()
  const github = useGithubRepositories(tab === "github")

  const source: CloneSource | undefined =
    tab === "github"
      ? chosen && github.selected
        ? {
            kind: "github",
            installationId: github.selected,
            repository: chosen,
          }
        : undefined
      : { kind: "address", url: address }
  const target = source ? cloneTarget(source) : undefined
  const folderName = folderOverride ?? target?.folderName ?? ""
  const folderError = folderName ? projectNameError(folderName) : undefined
  const path =
    target && !folderError ? newProjectPath(parentPath, folderName) : ""
  const location = useNewProjectLocation({
    enabled: Boolean(path),
    path,
    pathExists: platform.workspace?.pathExists,
    ownedByCurrentAttempt: false,
  })

  const clone = useCloneRepository({
    api: github.api,
    onCloned: async (clonedPath) => {
      rememberParent(parentPath)
      onClose()
      await onCloned(clonedPath)
    },
  })
  const cloning = clone.state.phase !== "idle"
  const ready =
    clone.available &&
    Boolean(target) &&
    Boolean(parentPath.trim()) &&
    !folderError &&
    Boolean(folderName) &&
    location.available

  function changeTab(next: string) {
    const value: Tab = next === "address" ? "address" : "github"
    setTab(value)
    clone.clearError()
    try {
      localStorage.setItem(tabKey, value)
    } catch {
      // The tab is a convenience: not remembering it changes nothing.
    }
  }

  function start(override?: GithubRepository) {
    const picked =
      override && github.selected
        ? cloneTarget({
            kind: "github",
            installationId: github.selected,
            repository: override,
          })
        : target
    if (!picked) return
    const name = override ? picked.folderName : folderName
    if (!parentPath.trim() || projectNameError(name)) return
    void clone.start(picked, parentPath.trim(), name)
  }

  async function chooseParent() {
    const result = await platform.openDirectoryPickerDialog?.({
      title: "Choose where to clone",
    })
    const chosenPath = Array.isArray(result) ? result[0] : result
    if (chosenPath) setParentPath(chosenPath)
  }

  return (
    <DialogContent
      className="flex max-h-[min(90svh,48rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-xl"
      showCloseButton={!cloning}
      onInteractOutside={(event) => event.preventDefault()}
      onEscapeKeyDown={(event) => {
        if (cloning) event.preventDefault()
      }}
    >
      <DialogHeader className="shrink-0 border-b px-5 py-4 pr-12">
        <DialogTitle>Clone a repository</DialogTitle>
        <DialogDescription>
          Copy a repository to this computer and open it in Blame.
        </DialogDescription>
      </DialogHeader>
      {clone.state.phase !== "idle" ? (
        <CloneProgress state={clone.state} />
      ) : (
        <div className="grid min-h-0 flex-1 gap-5 overflow-y-auto overscroll-contain px-5 py-5">
          <Tabs value={tab} onValueChange={changeTab}>
            <TabsList className="w-full group-data-horizontal/tabs:h-10">
              <TabsTrigger value="github" className="flex-1">
                <GithubMark className="size-4" />
                GitHub
              </TabsTrigger>
              <TabsTrigger value="address" className="flex-1">
                Address
              </TabsTrigger>
            </TabsList>
            <TabsContent value="github" className="pt-2">
              <CloneGithubPanel
                github={github}
                selectedName={chosen?.name}
                onSelect={(repository) => {
                  setChosen(repository)
                  setFolderOverride(undefined)
                }}
                onActivate={start}
              />
            </TabsContent>
            <TabsContent value="address" className="pt-2">
              <AddressField
                value={address}
                onChange={(value) => {
                  setAddress(value)
                  setFolderOverride(undefined)
                  clone.clearError()
                }}
                onSubmit={() => ready && start()}
              />
            </TabsContent>
          </Tabs>
          <Destination
            folderError={folderError}
            folderName={folderName}
            locationError={location.error}
            checking={location.checking}
            parentPath={parentPath}
            path={path}
            disabled={!target}
            onChooseParent={() => void chooseParent()}
            onFolderName={setFolderOverride}
            onParentPath={setParentPath}
          />
          {!clone.available ? (
            <p role="alert" className="text-sm text-muted-foreground">
              Cloning needs the Blame desktop app.
            </p>
          ) : null}
          {clone.error ? (
            <p
              role="alert"
              className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm break-words text-destructive"
            >
              {clone.error}
            </p>
          ) : null}
        </div>
      )}
      <DialogFooter className="mx-0 mb-0 shrink-0 gap-2 rounded-b-xl bg-muted/30 px-5 py-4">
        {cloning ? (
          <Button
            type="button"
            variant="outline"
            disabled={clone.state.phase === "cancelling"}
            onClick={clone.cancel}
          >
            {clone.state.phase === "cancelling"
              ? "Cancelling…"
              : "Cancel clone"}
          </Button>
        ) : (
          <>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="button" disabled={!ready} onClick={() => start()}>
              <GitBranchPlusIcon />
              Clone
            </Button>
          </>
        )}
      </DialogFooter>
    </DialogContent>
  )
}

function AddressField({
  onChange,
  onSubmit,
  value,
}: {
  onChange(value: string): void
  onSubmit(): void
  value: string
}) {
  // A wrong address is only pointed out once the person leaves the field or
  // presses Enter: not while they are still typing it.
  const [touched, setTouched] = React.useState(false)
  const error = touched ? addressError(value) : undefined
  return (
    <Field data-invalid={Boolean(error)}>
      <FieldLabel htmlFor="clone-address">Repository address</FieldLabel>
      <Input
        id="clone-address"
        autoFocus
        autoComplete="off"
        spellCheck={false}
        className="h-10"
        value={value}
        placeholder="https://github.com/owner/repo.git"
        aria-invalid={Boolean(error)}
        aria-describedby="clone-address-help"
        onBlur={() => setTouched(true)}
        onChange={(event) => onChange(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return
          event.preventDefault()
          setTouched(true)
          onSubmit()
        }}
      />
      {error ? (
        <p
          id="clone-address-help"
          role="alert"
          className="text-sm text-destructive"
        >
          {error}
        </p>
      ) : (
        <FieldDescription id="clone-address-help">
          An https address, or an SSH one like git@github.com:owner/repo.git.
          SSH uses the keys already set up on this computer.
        </FieldDescription>
      )}
    </Field>
  )
}

function Destination({
  checking,
  disabled,
  folderError,
  folderName,
  locationError,
  onChooseParent,
  onFolderName,
  onParentPath,
  parentPath,
  path,
}: {
  checking: boolean
  disabled: boolean
  folderError?: string
  folderName: string
  locationError?: string
  onChooseParent(): void
  onFolderName(value: string): void
  onParentPath(value: string): void
  parentPath: string
  path: string
}) {
  const error = folderError ?? locationError
  return (
    <div className="grid gap-2">
      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_11rem]">
        <Field>
          <FieldLabel htmlFor="clone-parent">Clone into</FieldLabel>
          <div className="flex gap-2">
            <Input
              id="clone-parent"
              className="h-10 min-w-0 flex-1"
              value={parentPath}
              placeholder="Choose a folder"
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => onParentPath(event.currentTarget.value)}
            />
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="size-10 shrink-0"
              aria-label="Browse for a folder"
              onClick={onChooseParent}
            >
              <FolderIcon />
            </Button>
          </div>
        </Field>
        <Field data-invalid={Boolean(error)}>
          <FieldLabel htmlFor="clone-folder">Folder name</FieldLabel>
          <Input
            id="clone-folder"
            className="h-10"
            value={folderName}
            disabled={disabled}
            placeholder="repository"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={Boolean(error)}
            aria-describedby="clone-path"
            onChange={(event) => onFolderName(event.currentTarget.value)}
          />
        </Field>
      </div>
      <FieldDescription id="clone-path" className="break-all">
        {error ? (
          <span role="alert" className="text-destructive">
            {error}
          </span>
        ) : path ? (
          <>
            Will be saved in <span className="text-foreground">{path}</span>
            {checking ? <span role="status"> · Checking folder…</span> : null}
          </>
        ) : null}
      </FieldDescription>
    </div>
  )
}

function CloneProgress({
  state,
}: {
  state: Exclude<
    ReturnType<typeof useCloneRepository>["state"],
    { phase: "idle" }
  >
}) {
  const { percent, label } = state.progress
  return (
    <div className="grid justify-items-center gap-5 px-5 py-12 text-center">
      <span className="flex size-11 items-center justify-center rounded-xl bg-foreground/[0.06] [&_svg]:size-5">
        <GitBranchPlusIcon />
      </span>
      <div className="grid gap-1">
        <p className="font-medium">
          {state.phase === "cancelling" ? "Cancelling" : "Cloning"}{" "}
          {state.label}
        </p>
        <p className="max-w-md text-sm break-all text-muted-foreground">
          {state.path}
        </p>
      </div>
      <div className="grid w-full max-w-sm gap-2">
        <div
          role="progressbar"
          aria-label="Clone progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          className="h-1.5 overflow-hidden rounded-full bg-foreground/10"
        >
          <div
            className="h-full rounded-full bg-primary transition-[width] duration-300 ease-out"
            style={{ width: `${percent}%` }}
          />
        </div>
        <p className="text-sm text-muted-foreground" role="status">
          {label} · {percent}%
        </p>
      </div>
    </div>
  )
}

function storedTab(): Tab {
  try {
    return localStorage.getItem(tabKey) === "address" ? "address" : "github"
  } catch {
    return "github"
  }
}

// Where the last clone went, else beside the project the person works on.
function defaultParent(recentProjectPath?: string) {
  try {
    const stored = localStorage.getItem(parentKey)
    if (stored) return stored
  } catch {
    // Falls back to the projects' folder.
  }
  if (!recentProjectPath) return ""
  return recentProjectPath.replace(/[\\/][^\\/]+[\\/]*$/, "")
}

function rememberParent(parentPath: string) {
  try {
    localStorage.setItem(parentKey, parentPath.trim())
  } catch {
    // A convenience only.
  }
}
