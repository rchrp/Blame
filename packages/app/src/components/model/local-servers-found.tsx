import { TriangleAlertIcon } from "lucide-react"
import type { LocalServer } from "@blame/agent-runtime/engine-protocol"

import {
  localServerAddress,
  localServerName,
  localServerSummary,
} from "@/components/model/local-server-hints"
import { Button } from "@/components/ui/button"

/** The model servers running on this computer, each one a click away. */
export function LocalServersFound({
  onUse,
  servers,
}: {
  onUse: (server: LocalServer) => void
  servers: LocalServer[]
}) {
  if (!servers.length) return null
  return (
    <div className="grid gap-2">
      <p className="text-sm font-medium">On this computer</p>
      {servers.map((server) => (
        <div
          key={server.baseUrl}
          className="flex items-center justify-between gap-3 rounded-md border px-3 py-2"
        >
          <div className="min-w-0">
            <p className="text-sm">
              {localServerName(server.kind)}{" "}
              <span className="text-muted-foreground">
                {localServerAddress(server)}
              </span>
            </p>
            <p className="truncate text-xs text-muted-foreground">
              {localServerSummary(server)}
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!server.models.length}
            onClick={() => onUse(server)}
          >
            Use
          </Button>
        </div>
      ))}
    </div>
  )
}

/** Why a model's context will hold an agent back, and how to raise it. */
export function ContextHints({ hints }: { hints: string[] }) {
  if (!hints.length) return null
  return (
    <div className="grid gap-1.5">
      {hints.map((hint) => (
        <p
          key={hint}
          className="flex gap-2 text-xs text-amber-700 dark:text-amber-400"
        >
          <TriangleAlertIcon className="mt-px size-3.5 shrink-0" />
          {hint}
        </p>
      ))}
    </div>
  )
}
