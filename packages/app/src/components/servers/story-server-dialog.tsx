import * as React from "react"
import {
  CheckIcon,
  CircleAlertIcon,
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
import { usePlatform } from "@/context/platform"
import type {
  StoryServerCheck,
  StoryServerKey,
  StoryServersClient,
} from "@/context/platform-story-servers"

const inputClassName =
  "h-8 w-full min-w-0 rounded-md border border-input bg-transparent px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"

/**
 * Adds a Blame server, or manages one (`host`): its checks over the
 * person's SSH, the install or update of the Blame server there, and the
 * model keys its agents use, entered here and kept sealed on the server.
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

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {initialHost ? initialHost : "Add a server (SSH)"}
        </DialogTitle>
        <DialogDescription>
          A Linux computer of yours that runs whole stories: their worktree,
          their agent and their preview. Blame reaches it with your SSH, and
          your keys and tokens stay on this computer.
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
            <div className="flex gap-1.5">
              <input
                autoFocus
                className={inputClassName}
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
                size="sm"
                type="submit"
                variant="outline"
              >
                Check
              </Button>
            </div>
          </form>
        )}
        {check && <ServerCheckList check={check} upToDate={upToDate} />}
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
        {error && <p className="text-sm text-destructive">{error}</p>}
        {added && check && !check.problems.length && check.installed && (
          <ServerKeys client={client} host={target} />
        )}
      </div>
      <DialogFooter>
        {check && !check.problems.length && !upToDate && (
          <Button
            disabled={Boolean(busy)}
            variant={check.installed ? "outline" : "default"}
            onClick={() => void install()}
          >
            {check.installed
              ? `Update to ${check.available}`
              : "Install Blame server"}
          </Button>
        )}
        {!added && check?.installed && !check.problems.length && (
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
  )
}

/** The model keys the server's agents use: entered here, kept on the server. */
function ServerKeys({
  client,
  host,
}: {
  client: StoryServersClient
  host: string
}) {
  const engine = usePlatform().engine
  const [keys, setKeys] = React.useState<StoryServerKey[]>()
  const [providers, setProviders] = React.useState<
    Array<{ id: string; name: string }>
  >([])
  const [providerId, setProviderId] = React.useState("")
  const [apiKey, setApiKey] = React.useState("")
  const [baseUrl, setBaseUrl] = React.useState("")
  const [error, setError] = React.useState<string>()

  React.useEffect(() => {
    void client
      .keys(host)
      .then(setKeys, (failure) => setError(errorText(failure)))
    void engine
      ?.call("providers", {})
      .then((list) => {
        const all = list.all.map(({ id, name }) => ({ id, name }))
        // The providers this computer uses first.
        all.sort(
          (left, right) =>
            Number(list.connected.includes(right.id)) -
            Number(list.connected.includes(left.id))
        )
        setProviders(all)
        setProviderId((current) => current || all[0]?.id || "")
      })
      .catch(() => undefined)
  }, [client, engine, host])

  const save = async (event: React.FormEvent) => {
    event.preventDefault()
    setError(undefined)
    try {
      setKeys(
        await client.saveKey({
          host,
          providerId,
          apiKey,
          ...(baseUrl.trim() ? { baseUrl: baseUrl.trim() } : {}),
        })
      )
      setApiKey("")
      setBaseUrl("")
    } catch (failure) {
      setError(errorText(failure))
    }
  }

  const name = (id: string) =>
    providers.find((provider) => provider.id === id)?.name ?? id
  return (
    <div className="space-y-2 rounded-lg border border-border/60 p-3">
      <p className="flex items-center gap-2 text-sm font-medium">
        <KeyRoundIcon className="size-4" />
        Model keys on this server
      </p>
      <p className="text-xs text-muted-foreground">
        Its agents use their own keys, sealed on the server. The keys of this
        computer never go there.
      </p>
      {keys?.length ? (
        <ul className="space-y-1 text-sm">
          {keys.map((key) => (
            <li className="flex items-center gap-2" key={key.id}>
              <ServerIcon className="size-3.5 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">
                {name(key.providerId)}
                {key.label !== "default" ? ` · ${key.label}` : ""}
              </span>
              <button
                aria-label={`Remove the ${name(key.providerId)} key`}
                className="rounded-md p-1 text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
                type="button"
                onClick={() =>
                  void client
                    .removeKey({ host, id: key.id })
                    .then(setKeys, (failure) => setError(errorText(failure)))
                }
              >
                <Trash2Icon className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      ) : keys ? (
        <p className="text-xs text-amber-700 dark:text-amber-400">
          No key yet: its stories wait for one.
        </p>
      ) : null}
      <form className="space-y-1.5" onSubmit={save}>
        <div className="flex gap-1.5">
          <select
            aria-label="Provider"
            className={`${inputClassName} max-w-44`}
            value={providerId}
            onChange={(event) => setProviderId(event.target.value)}
          >
            {providers.map((provider) => (
              <option key={provider.id} value={provider.id}>
                {provider.name}
              </option>
            ))}
          </select>
          <input
            aria-label="API key"
            autoComplete="off"
            className={inputClassName}
            placeholder="API key"
            spellCheck={false}
            type="password"
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
          />
          <Button
            disabled={!providerId || !apiKey.trim()}
            size="sm"
            type="submit"
          >
            Save
          </Button>
        </div>
        <input
          aria-label="Base URL (optional)"
          className={inputClassName}
          placeholder="Base URL (optional)"
          spellCheck={false}
          value={baseUrl}
          onChange={(event) => setBaseUrl(event.target.value)}
        />
      </form>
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
