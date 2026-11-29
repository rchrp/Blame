import * as React from "react"
import { PlusIcon, ServerIcon, Trash2Icon } from "lucide-react"

import { StoryServerDialog } from "@/components/servers/story-server-dialog"
import { Button } from "@/components/ui/button"
import { useCloudAuth } from "@/context/cloud-auth"
import { usePlatform } from "@/context/platform"
import { useStoryServers } from "@/lib/story-servers"
import { cn } from "@/lib/utils"

// Settings → Servers: the Linux computers of the person's own that run
// stories, as the run-mode selector of a story offers them.
export function ServersSettingsPanel() {
  const client = usePlatform().storyServers
  const servers = useStoryServers(client)
  const auth = useCloudAuth()
  const [dialog, setDialog] = React.useState<{ host?: string }>()
  if (!client)
    return (
      <p className="text-sm text-muted-foreground">
        Servers are set up from the desktop app.
      </p>
    )
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        A story placed on one of your servers runs there entirely, and keeps
        going while this computer sleeps. Pick it in the story&apos;s run-mode
        menu.
        {auth.mode !== "local" &&
          " For now, servers work when Blame is used without an account."}
      </p>
      <ul className="divide-y divide-border/60 rounded-lg border border-border/60">
        {servers.map((server) => (
          <li className="flex items-center gap-3 px-3 py-2.5" key={server.host}>
            <ServerIcon className="size-4 shrink-0 text-violet-600 dark:text-violet-300" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{server.name}</p>
              <p className="truncate text-xs text-muted-foreground">
                <span
                  className={cn(
                    "mr-1.5 inline-block size-1.5 rounded-full align-middle",
                    server.state === "connected"
                      ? "bg-emerald-500"
                      : server.state === "connecting"
                        ? "bg-amber-500"
                        : "bg-destructive"
                  )}
                />
                {server.state === "connected"
                  ? `Connected${server.version ? ` · ${server.version}` : ""}`
                  : server.state === "connecting"
                    ? "Connecting over SSH…"
                    : (server.reason ?? "Unreachable over SSH.")}
              </p>
            </div>
            <Button
              size="sm"
              variant="outline"
              onClick={() => setDialog({ host: server.host })}
            >
              Manage
            </Button>
            <Button
              aria-label={`Remove ${server.name}`}
              size="icon-sm"
              title="Remove this server"
              variant="ghost"
              onClick={() => void client.remove(server.host)}
            >
              <Trash2Icon />
            </Button>
          </li>
        ))}
        {!servers.length && (
          <li className="px-3 py-3 text-sm text-muted-foreground">
            No server yet.
          </li>
        )}
      </ul>
      <Button variant="outline" onClick={() => setDialog({})}>
        <PlusIcon />
        Add a server (SSH)
      </Button>
      <StoryServerDialog
        host={dialog?.host}
        open={Boolean(dialog)}
        onOpenChange={(open) => !open && setDialog(undefined)}
      />
    </div>
  )
}
