import * as React from "react"
import {
  CheckIcon,
  CircleAlertIcon,
  CopyIcon,
  KeyRoundIcon,
  LoaderCircleIcon,
  ServerIcon,
  Trash2Icon,
} from "lucide-react"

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
import { usePlatform } from "@/context/platform"
import type {
  StoryServerCheck,
  StoryServerKey,
  StoryServersClient,
} from "@/context/platform-story-servers"

/**
 * Adds a Blame server, or manages one (`host`): its checks over the
 * person's SSH, the setup of what it lacks (with sudo there), the install
 * or update of the Blame server, and the model keys it keeps.
 */
export function StoryServerDialog({
  host: initialHost,
  onOpenChange,
  open,
}: {
  host?: string
  open: boolean
  onOpenChange(open: boolean): void
}) {
  const client = usePlatform().storyServers
  if (!client) return null
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        {open && (
          <StoryServerSetup
            client={client}
            initialHost={initialHost}
            onDone={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

function StoryServerSetup({
  client,
  initialHost,
  onDone,
}: {
  client: StoryServersClient
  initialHost?: string
  onDone(): void
}) {
  const [host, setHost] = React.useState(initialHost ?? "")
  const [check, setCheck] = React.useState<StoryServerCheck>()
  const [busy, setBusy] = React.useState<string | undefined>(
    initialHost ? "Checking the server over SSH…" : undefined
  )
  const [error, setError] = React.useState<string>()
  const [log, setLog] = React.useState("")
  const [added, setAdded] = React.useState(Boolean(initialHost))
  const target = host.trim()

  React.useEffect(
    () =>
      client.onInstallProgress((progress) => {
        if (progress.host === target)
          setLog((current) => `${current}${progress.text}`.slice(-6000))
      }),
    [client, target]
  )

  const run = async (what: string, work: () => Promise<void>) => {
    setBusy(what)
    setError(undefined)
    try {
      await work()
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setBusy(undefined)
    }
  }
  const runCheck = () =>
    run("Checking the server over SSH…", async () => {
      setCheck(await client.check(target))
    })
  const setup = () =>
    run("Setting up the server… (this takes a few minutes)", async () => {
      setLog("")
      setCheck(await client.setup(target))
    })
  const install = () =>
    run("Installing the Blame server…", async () => {
      setLog("")
      await client.install(target)
      setCheck(await client.check(target))
    })
  const add = () =>
    run("Adding the server…", async () => {
      await client.add({ host: target })
      setAdded(true)
    })

  // A server's settings open with its check.
  React.useEffect(() => {
    if (!initialHost) return
    void client.check(initialHost).then(
      (found) => {
        setCheck(found)
        setBusy(undefined)
      },
      (failure) => {
        setError(errorText(failure))
        setBusy(undefined)
      }
    )
  }, [client, initialHost])

  const upToDate =
    Boolean(check?.installed) &&
    (check?.available === "development" ||
      check?.installed === check?.available)
  const blocked = Boolean(check?.problems.length)
  const canSetUp = Boolean(check?.fixes.length && check.canFix)
  // Set up by hand: the person runs the commands, then checks again.
  const byHand = Boolean(check?.fixes.length && !check.canFix)
  const canInstall = Boolean(check && !blocked && !upToDate)
  const canAdd = Boolean(!added && check?.installed && !blocked)
  const hasActions = canSetUp || byHand || canInstall || canAdd || added

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {initialHost ? initialHost : "Add a server (SSH)"}
        </DialogTitle>
        <DialogDescription>
          A Linux computer of yours that runs whole stories: their worktree,
          their agent and their preview. Blame reaches it with your SSH.
        </DialogDescription>
      </DialogHeader>
      <div className="space-y-4">
        {!initialHost && (
          <form
            className="space-y-1.5"
            onSubmit={(event) => {
              event.preventDefault()
              if (target && !busy) void runCheck()
            }}
          >
            <label
              className="block text-xs text-muted-foreground"
              htmlFor="story-server-host"
            >
              The server as your SSH config names it. SSH must reach it with no
              password (a key or an agent).
            </label>
            <div className="flex items-center gap-1.5">
              <Input
                autoFocus
                id="story-server-host"
                placeholder="my-vps or me@my-vps"
                spellCheck={false}
                value={host}
                onChange={(event) => {
                  setHost(event.target.value)
                  setCheck(undefined)
                }}
              />
              <Button
                disabled={!target || Boolean(busy)}
                type="submit"
                variant="outline"
              >
                Check
              </Button>
            </div>
          </form>
        )}
        {check && <ServerCheckList check={check} upToDate={upToDate} />}
        {check && byHand && !busy && <ManualSetup check={check} />}
        {busy && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <LoaderCircleIcon className="size-4 animate-spin" />
            {busy}
          </p>
        )}
        {log && (
          <pre className="max-h-40 overflow-auto rounded-md bg-muted/60 p-2 text-xs whitespace-pre-wrap">
            {log}
          </pre>
        )}
        {error && (
          <p className="text-sm whitespace-pre-wrap text-destructive">
            {error}
          </p>
        )}
        {added && check && !blocked && check.installed && (
          <ServerKeys client={client} host={target} />
        )}
      </div>
      {hasActions && (
        <DialogFooter>
          {canSetUp && (
            <Button
              disabled={Boolean(busy)}
              title={check?.fixes.map((fix) => fix.label).join(", ")}
              variant={blocked ? "default" : "outline"}
              onClick={() => void setup()}
            >
              Set up the server
            </Button>
          )}
          {byHand && (
            <Button
              disabled={Boolean(busy)}
              variant="outline"
              onClick={() => void runCheck()}
            >
              Check again
            </Button>
          )}
          {canInstall && (
            <Button
              disabled={Boolean(busy)}
              variant={check?.installed ? "outline" : "default"}
              onClick={() => void install()}
            >
              {check?.installed
                ? `Update to ${check.available}`
                : "Install Blame server"}
            </Button>
          )}
          {canAdd && (
            <Button disabled={Boolean(busy)} onClick={() => void add()}>
              Add server
            </Button>
          )}
          {added && (
            <Button variant="outline" onClick={onDone}>
              Done
            </Button>
          )}
        </DialogFooter>
      )}
    </>
  )
}

function ServerCheckList({
  check,
  upToDate,
}: {
  check: StoryServerCheck
  upToDate: boolean
}) {
  const lines: Array<{ ok: boolean; text: string }> = [
    ...check.problems.map((text) => ({ ok: false, text })),
    ...(check.problems.length
      ? []
      : [
          {
            ok: true,
            text: `Linux ${check.arch ?? ""}, Node.js 24, git and systemd are there.`,
          },
          {
            ok: upToDate,
            text: check.installed
              ? upToDate
                ? `Blame server ${check.installed} is installed.`
                : `Blame server ${check.installed} is installed; this app brings ${check.available}.`
              : "The Blame server is not installed yet.",
          },
        ]),
    ...check.notes.map((text) => ({ ok: false, text })),
  ]
  return (
    <div className="space-y-2">
      <ul className="space-y-1.5 text-sm">
        {lines.map(({ ok, text }) => (
          <li className="flex gap-2" key={text}>
            {ok ? (
              <CheckIcon className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <CircleAlertIcon className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
            )}
            <span className="min-w-0">{text}</span>
          </li>
        ))}
      </ul>
      {check.fixes.length > 0 && check.canFix && (
        <p className="text-xs text-muted-foreground">
          Set up the server installs, with sudo there:{" "}
          {check.fixes.map((fix) => fix.label).join(", ")}.
        </p>
      )}
    </div>
  )
}

/** When sudo asks for a password there: the commands to run by hand. */
function ManualSetup({ check }: { check: StoryServerCheck }) {
  const [copied, setCopied] = React.useState(false)
  return (
    <div className="space-y-1.5">
      <p className="text-xs text-muted-foreground">
        sudo asks for a password on this server, so Blame cannot set it up
        itself. Run these commands there, then check again.
      </p>
      <div className="relative">
        <pre className="max-h-48 overflow-auto rounded-md bg-muted/60 p-2 pr-9 text-xs whitespace-pre-wrap">
          {check.script}
        </pre>
        <Button
          aria-label="Copy the commands"
          className="absolute top-1 right-1"
          size="icon-sm"
          title={copied ? "Copied" : "Copy the commands"}
          variant="ghost"
          onClick={() =>
            void navigator.clipboard.writeText(check.script).then(() => {
              setCopied(true)
              window.setTimeout(() => setCopied(false), 1500)
            })
          }
        >
          {copied ? <CheckIcon /> : <CopyIcon />}
        </Button>
      </div>
    </div>
  )
}

/**
 * The model keys the server keeps: each the key of a story's model on this
 * computer, sent when a story placed there first needed it.
 */
function ServerKeys({
  client,
  host,
}: {
  client: StoryServersClient
  host: string
}) {
  const engine = usePlatform().engine
  const [keys, setKeys] = React.useState<StoryServerKey[]>()
  const [names, setNames] = React.useState<Record<string, string>>({})
  const [error, setError] = React.useState<string>()

  React.useEffect(() => {
    void client
      .keys(host)
      .then(setKeys, (failure) => setError(errorText(failure)))
    void engine
      ?.call("providers", {})
      .then((list) =>
        setNames(Object.fromEntries(list.all.map(({ id, name }) => [id, name])))
      )
      .catch(() => undefined)
  }, [client, engine, host])

  const name = (id: string) => names[id] ?? id
  return (
    <div className="space-y-2 rounded-lg border border-border/60 p-3">
      <p className="flex items-center gap-2 text-sm font-medium">
        <KeyRoundIcon className="size-4" />
        Model keys
      </p>
      <p className="text-xs text-muted-foreground">
        A story placed here uses the API key of its model from this computer:
        Blame sends it when the story starts, and the server keeps it sealed.
        Subscriptions (ChatGPT, the Claude Code bridge) stay on this computer.
      </p>
      {keys && keys.length > 0 && (
        <ul className="space-y-1 text-sm">
          {keys.map((key) => (
            <li className="flex items-center gap-2" key={key.id}>
              <ServerIcon className="size-3.5 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">
                {name(key.providerId)}
                {key.label !== "default" ? ` · ${key.label}` : ""}
              </span>
              <Button
                aria-label={`Remove the ${name(key.providerId)} key from this server`}
                size="icon-xs"
                title="Remove it from this server"
                variant="ghost"
                onClick={() =>
                  void client
                    .removeKey({ host, id: key.id })
                    .then(setKeys, (failure) => setError(errorText(failure)))
                }
              >
                <Trash2Icon />
              </Button>
            </li>
          ))}
        </ul>
      )}
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  )
}

function errorText(error: unknown) {
  const message = error instanceof Error ? error.message : String(error)
  // What Electron adds to an error thrown in the main process.
  return message.replace(
    /^Error invoking remote method '[^']+': (Error: )?/,
    ""
  )
}
