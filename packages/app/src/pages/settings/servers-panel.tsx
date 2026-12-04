import * as React from "react"
import { PlusIcon, ServerIcon, Trash2Icon } from "lucide-react"

import { StoryServerDialog } from "@/components/servers/story-server-dialog"
import { Button } from "@/components/ui/button"
import { usePlatform } from "@/context/platform"
import { useStoryServers } from "@/lib/story-servers"
import { cn } from "@/lib/utils"
import {
  EmptySettingsState,
  SettingsGroup,
  SettingsPanel,
} from "./settings-layout"

// Settings → Servers: the Linux computers of the person's own that run
// stories, as the run-mode selector of a story offers them.
export function ServersSettingsPanel() {
  const client = usePlatform().storyServers
  const servers = useStoryServers(client)
  const [dialog, setDialog] = React.useState<{ host?: string }>()
  if (!client)
    return (
      <SettingsPanel>
        <div className="rounded-xl border">
          <EmptySettingsState
            icon={<ServerIcon />}
            message="Servers are set up from the desktop app."
          />
        </div>
      </SettingsPanel>
    )
  return (
    <SettingsPanel>
      <SettingsGroup
        id="servers"
        title="SSH servers"
        description="A story placed on one of your servers runs there entirely, and keeps going while this computer sleeps. Pick it in the story's run-mode menu."
        action={
          <Button size="sm" onClick={() => setDialog({})}>
            <PlusIcon />
            Add server
          </Button>
        }
      >
        {servers.map((server) => (
          <div
            className="flex items-center gap-3 border-b py-3 last:border-b-0"
            key={server.host}
          >
            <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted">
              <ServerIcon className="size-4" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{server.name}</p>
              <p className="truncate text-sm text-muted-foreground">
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
          </div>
        ))}
        {!servers.length && (
          <EmptySettingsState
            icon={<ServerIcon />}
            title="No server yet"
            message="Add a Linux server you can reach over SSH to run stories on it."
          />
        )}
      </SettingsGroup>
      <StoryServerDialog
        host={dialog?.host}
        open={Boolean(dialog)}
        onOpenChange={(open) => !open && setDialog(undefined)}
      />
    </SettingsPanel>
  )
}
