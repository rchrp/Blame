import { BoxIcon, LoaderCircleIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { useBlameRuntime } from "@/context/blame-runtime"
import {
  runtimeBusy,
  runtimePhaseLabel,
  runtimeProgressText,
} from "@/lib/blame-runtime-state"
import { cn } from "@/lib/utils"
import {
  EmptySettingsState,
  SettingsGroup,
  SettingsPanel,
  SettingsRow,
} from "./settings-layout"

// Where to find the Blame Runtime after onboarding: its state, and the
// rarely needed repair and reset actions that used to live in popups.
export function RuntimeSettingsPanel() {
  const runtime = useBlameRuntime()
  if (runtime.phase === "unavailable")
    return (
      <SettingsPanel>
        <div className="rounded-xl border">
          <EmptySettingsState
            icon={<BoxIcon />}
            title="Not available here"
            message="Blame Runtime runs Local Container stories, from the desktop app on a computer that supports it."
          />
        </div>
      </SettingsPanel>
    )
  return (
    <SettingsPanel>
      <RuntimeSettingsGroup />
    </SettingsPanel>
  )
}

function RuntimeSettingsGroup() {
  const runtime = useBlameRuntime()
  const busy = runtimeBusy(runtime.phase)
  const ready = runtime.phase === "ready"
  // A failed install or repair says why; only the person tries again.
  const failure =
    !busy && runtime.failure && runtime.failure.operation !== "check"
      ? runtime.failure.detail.split("\n").at(-1)
      : undefined

  return (
    <SettingsGroup
      title="Sandbox"
      description="Runs Local Container stories and their previews in an isolated sandbox on this computer. It starts when a local story needs it and stops after 10 minutes unused; updates install on their own once no local story is running."
    >
      <SettingsRow
        id="runtime-status"
        title={
          <span className="flex items-center gap-2">
            <span
              className={cn(
                "size-2 rounded-full",
                ready
                  ? "bg-emerald-500"
                  : busy || runtime.phase === "checking" || runtime.phase === "update-pending"
                    ? "bg-amber-500"
                    : runtime.phase === "stopped"
                      ? "bg-muted-foreground/50"
                      : "bg-destructive"
              )}
            />
            {busy ? runtimeProgressText(runtime.progress) : runtimePhaseLabel(runtime.phase)}
          </span>
        }
        description={
          failure
            ? `Last attempt failed: ${failure}`
            : (runtime.report?.runtime ?? "Blame Runtime")
        }
      >
        {busy ? <LoaderCircleIcon className="size-4 animate-spin text-muted-foreground" /> : null}
        {!busy && runtime.phase === "missing" && runtime.canInstall ? (
          <Button type="button" onClick={() => void runtime.install()}>
            {failure ? "Try again" : "Install"}
          </Button>
        ) : null}
        {!busy && runtime.phase === "needs-repair" ? (
          <Button type="button" onClick={() => runtime.promptInstall()}>
            Repair
          </Button>
        ) : null}
        {!busy && (ready || runtime.phase === "unsupported") ? (
          <Button type="button" variant="outline" onClick={() => void runtime.refresh()}>
            Check again
          </Button>
        ) : null}
      </SettingsRow>
      {runtime.canInstall && (ready || runtime.phase === "needs-repair") ? (
        <SettingsRow
          id="runtime-reset"
          title="Start over"
          description="Deletes the sandbox and installs a fresh one. Your projects are not touched; running local previews stop."
        >
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => {
              if (window.confirm("Reinstall Blame Runtime from scratch?")) void runtime.reset()
            }}
          >
            Reset
          </Button>
        </SettingsRow>
      ) : null}
    </SettingsGroup>
  )
}
