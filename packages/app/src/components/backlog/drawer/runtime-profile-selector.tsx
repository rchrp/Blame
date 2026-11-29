import {
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CloudIcon,
  CloudOffIcon,
  ContainerIcon,
  FolderGit2Icon,
  PlusIcon,
  ServerIcon,
  Trash2Icon,
  type LucideIcon,
} from "lucide-react"
import * as React from "react"

import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import { Button } from "@/components/ui/button"
import {
  selectorChevronClassName,
  selectorSegmentClassName,
} from "@/components/ui/selector-group"
import { useCloudAuth } from "@/context/cloud-auth"
import {
  openHostedServicesOffer,
  requestHostedService,
} from "@/lib/hosted-services"
import { useOptionalBlameRuntime } from "@/context/blame-runtime"
import { usePlatform, type RuntimeProgress } from "@/context/platform"
import {
  runtimeProgressText,
  type RuntimePhase,
} from "@/lib/blame-runtime-state"
import {
  saveStoryRunMode,
  useSavedStoryRunMode,
  useStoryRunMode,
  type StoryRunMode,
} from "@/lib/runtime-preference"
import {
  readStoryRunner,
  saveStoryRunner,
  useStoryServers,
} from "@/lib/story-servers"
import type { StoryServerView } from "@/context/platform-story-servers"
import { cn } from "@/lib/utils"

type RuntimeOption = {
  description: string
  icon: LucideIcon
  iconClassName: string
  iconStyle?: React.CSSProperties
  label: string
  profile: StoryRunMode
  selectedClassName: string
  // The trigger's tint and icon colour, at the same height as its neighbours.
  triggerClassName: string
  triggerIconClassName: string
}

const cloudGradient = {
  background:
    "linear-gradient(color-mix(in oklch, var(--muted) 68%, var(--background)), color-mix(in oklch, var(--muted) 68%, var(--background))) padding-box, linear-gradient(135deg, oklch(0.8 0.16 240 / 52%), oklch(0.7 0.21 245 / 52%), oklch(0.62 0.22 255 / 42%)) border-box",
  backgroundClip: "padding-box, border-box",
} satisfies React.CSSProperties

const runtimeOptions = [
  {
    description: "Run the story in an isolated managed sandbox.",
    icon: CloudIcon,
    iconClassName:
      "border border-transparent bg-transparent text-sky-600 shadow-[0_0_0_1px_oklch(0.7_0.17_250_/_0.1),0_0_8px_oklch(0.65_0.2_250_/_0.1)] ring-1 ring-foreground/15 dark:text-sky-300",
    iconStyle: cloudGradient,
    label: "Cloud Preview",
    profile: "vercel-compose",
    selectedClassName: "text-sky-600 dark:text-sky-300",
    triggerClassName:
      "bg-sky-500/10 hover:bg-sky-500/15 aria-expanded:bg-sky-500/15 dark:bg-sky-400/15 dark:hover:bg-sky-400/20",
    triggerIconClassName: "text-sky-600 dark:text-sky-300",
  },
  {
    description: "Run the story in an isolated sandbox on this computer.",
    icon: ContainerIcon,
    iconClassName:
      "bg-primary/12 text-primary ring-1 ring-primary/25 dark:bg-primary/30 dark:text-blue-300 dark:ring-primary/50",
    label: "Local Container",
    profile: "local-container",
    selectedClassName: "text-primary dark:text-blue-300",
    triggerClassName:
      "bg-primary/10 hover:bg-primary/15 aria-expanded:bg-primary/15 dark:bg-primary/25 dark:hover:bg-primary/35",
    triggerIconClassName: "text-primary dark:text-blue-300",
  },
  {
    description:
      "Runs right in your project folder: the fastest and lightest. No isolation, so agents can collide on files and ports.",
    icon: FolderGit2Icon,
    iconClassName:
      "bg-muted/70 text-muted-foreground ring-1 ring-foreground/10",
    label: "Direct",
    profile: "direct",
    selectedClassName: "text-foreground",
    triggerClassName: "",
    triggerIconClassName: "text-muted-foreground",
  },
] as const satisfies readonly RuntimeOption[]

// A Blame server the person added: the whole story runs there, over SSH.
const serverOption = {
  iconClassName:
    "bg-violet-500/12 text-violet-600 ring-1 ring-violet-500/25 dark:bg-violet-400/20 dark:text-violet-300 dark:ring-violet-400/40",
  selectedClassName: "text-violet-600 dark:text-violet-300",
  triggerClassName:
    "bg-violet-500/10 hover:bg-violet-500/15 aria-expanded:bg-violet-500/15 dark:bg-violet-400/15 dark:hover:bg-violet-400/20",
  triggerIconClassName: "text-violet-600 dark:text-violet-300",
}

export const RuntimeProfileSelector = React.memo(
  function RuntimeProfileSelector({
    onChange,
    runner,
    value,
  }: {
    // The story's own choice; without it, the account default is shown and
    // changed.
    value?: StoryRunMode | null
    // The Blame server the story runs on (`runnerId`), with `value`.
    runner?: string | null
    onChange?(mode: StoryRunMode, runner: string | null): void
  }) {
    const auth = useCloudAuth()
    const platform = usePlatform()
    const runtime = useOptionalBlameRuntime()
    const servers = useStoryServers(platform.storyServers)
    const premium = auth.license?.licensed === true
    const accountDefault = useStoryRunMode(premium)
    const savedDefault = useSavedStoryRunMode()
    const current = value ?? accountDefault
    const currentRunner = value ? (runner ?? null) : readStoryRunner()
    const currentServer = currentRunner
      ? servers.find((server) => server.runnerId === currentRunner)
      : undefined
    // For now a server works with this computer's own API (no account).
    const serversUsable = auth.mode === "local"
    // The saved default is Cloud Preview, but without Premium the story runs
    // in a Local Container; say so instead of switching silently.
    const cloudFallback =
      !value && savedDefault === "vercel-compose" && current !== savedDefault
    const [open, setOpen] = React.useState(false)
    const cloudAvailable = Boolean(
      platform.previewRuntime && auth.status === "authenticated"
    )
    const selected = runtimeOption(current)

    // Applies to this story, and becomes the default for the next one.
    const apply = (mode: StoryRunMode, server: string | null = null) => {
      saveStoryRunMode(mode)
      saveStoryRunner(server)
      onChange?.(mode, server)
      setOpen(false)
    }

    const selectServer = (server: StoryServerView) => {
      if (!server.runnerId || !serversUsable) return
      // The server's own Docker isolates the story, as on this computer.
      apply("local-container", server.runnerId)
    }

    const selectProfile = (profile: StoryRunMode) => {
      if (profile === current && !currentRunner) {
        setOpen(false)
        return
      }
      if (profile === "vercel-compose" && !premium) {
        setOpen(false)
        requestHostedService(auth, "cloud-preview")
        return
      }
      if (profile === "local-container" && runtimeNeedsSetup(runtime?.phase)) {
        // Without the runtime, explain and offer to install it; the choice
        // applies once the person agrees.
        setOpen(false)
        runtime?.promptInstall({ onAccept: () => apply(profile) })
        return
      }
      if (profile === "vercel-compose" && !cloudAvailable) return
      apply(profile)
    }

    const SelectedIcon = currentRunner ? ServerIcon : selected.icon
    const selectedLabel = currentRunner
      ? (currentServer?.name ?? "Blame server")
      : selected.label

    return (
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            aria-label={`Preview runtime: ${selectedLabel}${currentRunner ? " (SSH)" : ""}`}
            title={cloudFallback ? cloudFallbackNote : undefined}
            className={cn(
              selectorSegmentClassName,
              currentRunner
                ? serverOption.triggerClassName
                : selected.triggerClassName
            )}
          >
            <span className="flex min-w-0 items-center gap-2">
              <SelectedIcon
                className={cn(
                  "size-4 shrink-0",
                  currentRunner
                    ? serverOption.triggerIconClassName
                    : selected.triggerIconClassName
                )}
              />
              <span className="truncate">{selectedLabel}</span>
              {cloudFallback && (
                <CloudOffIcon
                  aria-label={cloudFallbackNote}
                  className="size-3.5 shrink-0 text-muted-foreground"
                />
              )}
            </span>
            {open ? (
              <ChevronUpIcon className={selectorChevronClassName} />
            ) : (
              <ChevronDownIcon className={selectorChevronClassName} />
            )}
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          side="top"
          sideOffset={6}
          className="w-[22rem] rounded-xl p-2"
        >
          {cloudFallback && (
            <p className="mb-1 rounded-lg bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
              {cloudFallbackNote}{" "}
              <button
                className="font-medium text-foreground underline-offset-2 hover:underline"
                type="button"
                onClick={() => {
                  setOpen(false)
                  openHostedServicesOffer()
                }}
              >
                View Blame Cloud
              </button>
            </p>
          )}
          <div className="space-y-0.5">
            {runtimeOptions.map((option) => (
              <RuntimeProfileOption
                disabled={
                  option.profile === "vercel-compose" && !cloudAvailable
                }
                key={option.profile}
                option={option}
                premium={premium}
                runtimeNote={
                  option.profile === "local-container"
                    ? runtimeNote(runtime?.phase, runtime?.progress)
                    : undefined
                }
                selected={option.profile === current && !currentRunner}
                onSelect={selectProfile}
              />
            ))}
          </div>
          {platform.storyServers && (
            <StoryServerOptions
              client={platform.storyServers}
              current={currentRunner}
              servers={servers}
              usable={serversUsable}
              onSelect={selectServer}
            />
          )}
        </PopoverContent>
      </Popover>
    )
  }
)

function RuntimeProfileOption({
  disabled,
  onSelect,
  option,
  premium,
  runtimeNote,
  selected,
}: {
  disabled: boolean
  onSelect: (profile: StoryRunMode) => void
  option: RuntimeOption
  premium: boolean
  runtimeNote?: string
  selected: boolean
}) {
  const Icon = option.icon

  return (
    <button
      type="button"
      className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left transition-colors hover:bg-foreground/10 disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent"
      disabled={disabled}
      onClick={() => onSelect(option.profile)}
    >
      <span
        className={cn(
          "flex size-8 shrink-0 items-center justify-center rounded-lg",
          option.iconClassName
        )}
        style={option.iconStyle}
      >
        <Icon className="size-4" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">{option.label}</span>
        <span className="block text-xs text-muted-foreground">
          {disabled
            ? "Sign in from the desktop app to use cloud previews."
            : option.profile === "vercel-compose" && !premium
              ? "Available with Blame Cloud."
              : (runtimeNote ?? option.description)}
        </span>
      </span>
      {selected ? (
        <CheckIcon
          className={cn("size-4 shrink-0", option.selectedClassName)}
        />
      ) : null}
    </button>
  )
}

// The Blame servers the person added, then a way to add one.
function StoryServerOptions({
  client,
  current,
  onSelect,
  servers,
  usable,
}: {
  client: NonNullable<ReturnType<typeof usePlatform>["storyServers"]>
  current: string | null
  onSelect(server: StoryServerView): void
  servers: StoryServerView[]
  usable: boolean
}) {
  const [adding, setAdding] = React.useState(false)
  const [host, setHost] = React.useState("")
  const [error, setError] = React.useState<string>()

  const add = async (event: React.FormEvent) => {
    event.preventDefault()
    setError(undefined)
    try {
      await client.add({ host })
      setHost("")
      setAdding(false)
    } catch (failure) {
      setError(errorText(failure))
    }
  }

  return (
    <div className="mt-1 space-y-0.5 border-t border-border/60 pt-1">
      {servers.map((server) => {
        const disabled = !server.runnerId || !usable
        return (
          <div className="group relative" key={server.host}>
            <button
              type="button"
              className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left transition-colors hover:bg-foreground/10 disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent"
              disabled={disabled}
              onClick={() => onSelect(server)}
            >
              <span
                className={cn(
                  "flex size-8 shrink-0 items-center justify-center rounded-lg",
                  serverOption.iconClassName
                )}
              >
                <ServerIcon className="size-4" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5 text-sm font-medium">
                  <span className="truncate">{server.name}</span>
                  <span className="shrink-0 text-xs font-normal text-muted-foreground">
                    SSH
                  </span>
                </span>
                <span className="block text-xs text-muted-foreground">
                  {serverNote(server, usable)}
                </span>
              </span>
              {server.runnerId && server.runnerId === current ? (
                <CheckIcon
                  className={cn("size-4 shrink-0", serverOption.selectedClassName)}
                />
              ) : null}
            </button>
            <button
              type="button"
              aria-label={`Remove ${server.name}`}
              title="Remove this server"
              className="absolute top-2 right-2 hidden rounded-md p-1 text-muted-foreground hover:bg-foreground/10 hover:text-foreground group-hover:block focus-visible:block"
              onClick={() => void client.remove(server.host)}
            >
              <Trash2Icon className="size-3.5" />
            </button>
          </div>
        )
      })}
      {adding ? (
        <form className="space-y-1.5 px-2 py-2" onSubmit={add}>
          <label className="block text-xs text-muted-foreground" htmlFor="story-server-host">
            The server as your SSH config names it. Blame must be installed there.
          </label>
          <div className="flex gap-1.5">
            <input
              autoFocus
              id="story-server-host"
              className="h-8 min-w-0 flex-1 rounded-md border border-input bg-transparent px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
              placeholder="my-vps or me@my-vps"
              spellCheck={false}
              value={host}
              onChange={(event) => setHost(event.target.value)}
            />
            <Button disabled={!host.trim()} size="sm" type="submit">
              Add
            </Button>
          </div>
          {error && <p className="text-xs text-destructive">{error}</p>}
        </form>
      ) : (
        <button
          type="button"
          className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left text-sm text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground"
          onClick={() => setAdding(true)}
        >
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg ring-1 ring-foreground/10">
            <PlusIcon className="size-4" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block font-medium">Add a server (SSH)</span>
            <span className="block text-xs">
              Run a story on your own Linux server.
            </span>
          </span>
        </button>
      )}
    </div>
  )
}

function serverNote(server: StoryServerView, usable: boolean) {
  if (server.state === "connecting") return "Connecting over SSH…"
  if (server.state === "unreachable")
    return server.reason ?? "Unreachable over SSH."
  if (!usable) return "Not available with a Blame account yet."
  return "Runs the whole story there. It keeps going while this computer sleeps."
}

function errorText(error: unknown) {
  const message = error instanceof Error ? error.message : String(error)
  // What Electron adds to an error thrown in the main process.
  return message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "")
}

const cloudFallbackNote =
  "Your default is Cloud Preview, which needs Blame Cloud, so stories run in a Local Container until then."

function runtimeNeedsSetup(phase?: RuntimePhase) {
  return (
    phase === "missing" || phase === "needs-repair" || phase === "unsupported"
  )
}

function runtimeNote(phase?: RuntimePhase, progress?: RuntimeProgress) {
  if (phase === "missing") return "Needs Blame Runtime, a one-time install."
  if (phase === "needs-repair") return "Blame Runtime needs a repair."
  if (phase === "unsupported") return "Not available on this computer."
  if (phase === "starting" || phase === "installing" || phase === "updating" || phase === "repairing")
    return `Blame Runtime: ${runtimeProgressText(progress).toLowerCase()}`
  return undefined
}

function runtimeOption(profile: StoryRunMode): RuntimeOption {
  return (
    runtimeOptions.find((option) => option.profile === profile) ??
    runtimeOptions[1]
  )
}
