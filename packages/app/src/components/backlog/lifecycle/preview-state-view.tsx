import {
  AppWindowIcon,
  CircleAlertIcon,
  LoaderCircleIcon,
  MoonIcon,
  RotateCwIcon,
  SettingsIcon,
  UnplugIcon,
} from "lucide-react"
import type * as React from "react"

import { PreviewIdleMessage } from "@/components/backlog/drawer/preview-idle-state"
import type {
  PreviewStage,
  PreviewState,
} from "@/components/backlog/lifecycle/preview-state"
import { navigate } from "@/components/navigation/navigation"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { readableError } from "@/lib/readable-error"
import { useSteadyLoading } from "@/lib/use-steady-loading"
import { cn } from "@/lib/utils"

// What a preview's tab shows while there is no page, the same in every
// mode: a state, what it means and what can be done next.

const icons: Partial<
  Record<PreviewStage, React.ComponentType<{ className?: string }>>
> = {
  asleep: MoonIcon,
  away: UnplugIcon,
  "not-set-up": SettingsIcon,
  "not-started": AppWindowIcon,
  stopped: AppWindowIcon,
  unreadable: CircleAlertIcon,
}

export function PreviewStateMessage({
  children,
  onRetry,
  state,
}: {
  children?: React.ReactNode
  onRetry?: () => void
  state: PreviewState
}) {
  if (state.stage === "loading") return <PreviewLoading title={state.title} />
  // With no icon of its own, Blame is at work on it.
  const Icon = icons[state.stage] ?? LoaderCircleIcon
  return (
    <PreviewIdleMessage key={state.title}>
      <Icon
        aria-hidden="true"
        className={cn(
          "size-8 text-muted-foreground",
          Icon === LoaderCircleIcon && "animate-spin motion-reduce:animate-none"
        )}
      />
      <div className="space-y-1" role="status">
        <h3 className="font-heading text-lg font-semibold">{state.title}</h3>
        {state.description ? (
          <p className="max-w-sm text-sm text-pretty text-muted-foreground">
            {state.description}
          </p>
        ) : null}
        {state.failure ? (
          <p className="max-w-lg text-sm break-words text-muted-foreground">
            {readableError(state.failure)}
          </p>
        ) : null}
        {children}
      </div>
      {state.stage === "not-set-up" ? (
        <Button size="sm" onClick={() => navigate("/initialization")}>
          <SettingsIcon />
          Open environment
        </Button>
      ) : null}
      {state.stage === "unreadable" && onRetry ? (
        <Button size="sm" variant="outline" onClick={onRetry}>
          <RotateCwIcon />
          Try again
        </Button>
      ) : null}
    </PreviewIdleMessage>
  )
}

// A page's outline, where the page will be. Nothing at all for a short wait.
function PreviewLoading({ title }: { title: string }) {
  const shown = useSteadyLoading(true)
  return (
    <div className="h-full" role="status">
      <span className="sr-only">{title}</span>
      {shown ? (
        <div
          aria-hidden="true"
          className="flex h-full animate-in flex-col gap-6 p-6 duration-300 fade-in-0 motion-reduce:animate-none"
        >
          <div className="flex items-center gap-3">
            <Skeleton className="size-8 rounded-full" />
            <Skeleton className="h-4 w-32" />
            <Skeleton className="ml-auto h-8 w-24 rounded-full" />
          </div>
          <Skeleton className="h-10 w-2/3 max-w-lg" />
          <Skeleton className="h-4 w-1/2 max-w-md" />
          <div className="grid min-h-0 flex-1 grid-cols-2 gap-4 lg:grid-cols-3">
            <Skeleton className="h-full rounded-xl" />
            <Skeleton className="h-full rounded-xl" />
            <Skeleton className="hidden h-full rounded-xl lg:block" />
          </div>
        </div>
      ) : null}
    </div>
  )
}

/** Its machine is away while its page stays: beside the run controls. */
export function PreviewAwayNotice({ title }: { title: string }) {
  return (
    <div
      className="pointer-events-auto flex shrink-0 items-center gap-1.5 rounded-full border border-amber-500/40 bg-popover px-2.5 py-1.5 text-xs whitespace-nowrap text-amber-700 shadow-sm dark:text-amber-300"
      role="status"
      title={title}
    >
      <UnplugIcon aria-hidden="true" className="size-3.5" />
      <span className="preview-runtime-summary-label">{title}</span>
      <span className="sr-only">{title}</span>
    </div>
  )
}
