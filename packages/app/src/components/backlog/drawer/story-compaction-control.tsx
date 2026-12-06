import * as React from "react"
import { ChevronDownIcon } from "lucide-react"

import {
  saveStoryContextLimit,
  useStoryContextLimit,
} from "@/components/backlog/data/story-context-limit"
import { compactTokens } from "@/components/backlog/drawer/story-context-usage"
import {
  type CompactionMode,
  type ContextLimitOption,
  compactionPoint,
  contextLimitOptions,
  costsNothing,
  effectiveContextLimit,
  modelInputLimit,
  providerInputLimit,
} from "@/components/model/context-limits"
import { NotchedSlider } from "@/components/ui/notched-slider"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  nearestMarkerIndex,
  notchPositions,
  steppedNotchIndex,
} from "@/lib/notched-slider"
import { cn } from "@/lib/utils"

// How a story's context is compacted. Smart by default: the engine
// summarises older steps when that costs less than reading them again.
// With a threshold, the person picks the context limit and the engine
// compacts near four fifths of it. Kept as the story's context limit: none
// means smart.

type Mode = CompactionMode

export type StoryContextBudget = {
  // The limit the person picked: compaction at a threshold.
  choice?: number
  // How the next session compacts.
  mode: Mode
  // Smart compaction has something to save: the model costs per token.
  smart: boolean
  // The model runs on this computer: its limit is the context it loaded.
  local: boolean
  experimental: boolean
  // The budget the agent works in: the limit, or the provider's.
  limit?: number
  maximum?: number
  options: ContextLimitOption[]
  storyId?: string
}

export function useStoryContextBudget(
  storyId: string | undefined,
  model: Parameters<typeof modelInputLimit>[0],
  providers: Parameters<typeof modelInputLimit>[1]
): StoryContextBudget {
  const choice = useStoryContextLimit(storyId)
  const providerLimit = providerInputLimit(model)
  const modelLimit = modelInputLimit(model, providers)
  const limit = effectiveContextLimit(choice, modelLimit) ?? providerLimit
  const smart = !costsNothing(model)
  return {
    choice,
    mode: choice || !smart ? "threshold" : "smart",
    smart,
    local: Boolean(model?.local),
    experimental: Boolean(limit && providerLimit && limit > providerLimit),
    limit,
    maximum: modelLimit,
    options: contextLimitOptions(providerLimit, modelLimit),
    storyId,
  }
}

/** Where the engine compacts, said in a few words. */
export function compactionSummary(budget: StoryContextBudget) {
  return budget.mode === "threshold" && budget.limit
    ? `Compacts at ${compactTokens(compactionPoint(budget.limit))}`
    : "Smart compaction"
}

// "Smart" in the smart model slider's blues.
function Smart() {
  return <span className="smart-text font-semibold">Smart</span>
}

// The control, where the context is read: in the pill before the story
// starts (`pill`), or beside the context gauge.
export function CompactionControl({
  budget,
  variant,
}: {
  budget: StoryContextBudget
  variant: "pill" | "inline"
}) {
  const [open, setOpen] = React.useState(false)
  const trigger =
    variant === "pill" ? (
      <PillFace budget={budget} />
    ) : (
      <span className="flex items-center gap-0.5">
        {budget.mode === "threshold" && budget.limit ? (
          compactionSummary(budget)
        ) : (
          <span>
            <Smart /> compaction
          </span>
        )}
        <ChevronDownIcon className="size-3 opacity-60" />
      </span>
    )
  if (!budget.storyId)
    return <span className="flex items-center">{trigger}</span>
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label="Compaction"
        className={cn(
          "outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
          variant === "pill"
            ? "-m-1 flex items-center rounded-lg p-1 hover:bg-foreground/[0.05] aria-expanded:bg-foreground/[0.06]"
            : "rounded-sm text-xs text-muted-foreground hover:text-foreground aria-expanded:text-foreground"
        )}
        type="button"
      >
        {trigger}
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 gap-3 p-3">
        <CompactionSettings budget={budget} storyId={budget.storyId} />
      </PopoverContent>
    </Popover>
  )
}

// Before the story runs: the mode, or where a threshold compacts against
// the most the model takes.
function PillFace({ budget }: { budget: StoryContextBudget }) {
  const threshold = Boolean(budget.mode === "threshold" && budget.limit)
  const point = budget.limit ? compactionPoint(budget.limit) : 0
  return (
    <span className="flex items-center gap-2">
      {threshold ? (
        <ThresholdRing ratio={point / (budget.maximum ?? budget.limit ?? 1)} />
      ) : (
        <SmartRing />
      )}
      <span className="grid gap-0.5 text-left leading-none tabular-nums">
        <span className="text-sm font-semibold text-foreground">
          {threshold ? compactTokens(point) : <Smart />}
        </span>
        <span className="text-[10px] font-medium text-muted-foreground">
          compaction
        </span>
      </span>
    </span>
  )
}

// The context donut, full, in the smart model slider's blues.
function SmartRing() {
  const gradient = React.useId()
  const size = 28
  const stroke = 4
  return (
    <svg
      aria-hidden
      className="smart-ring size-7 shrink-0"
      viewBox={`0 0 ${size} ${size}`}
    >
      <defs>
        <linearGradient id={gradient} x1="0" x2="1" y1="0" y2="1">
          <stop offset="0%" stopColor="oklch(0.55 0.09 262)" />
          <stop offset="50%" stopColor="oklch(0.66 0.2 248)" />
          <stop offset="100%" stopColor="oklch(0.8 0.15 232)" />
        </linearGradient>
      </defs>
      <circle
        cx={size / 2}
        cy={size / 2}
        fill="none"
        r={(size - stroke) / 2}
        stroke={`url(#${gradient})`}
        strokeWidth={stroke}
      />
    </svg>
  )
}

// Where a threshold sits on the most the model takes.
function ThresholdRing({ ratio }: { ratio: number }) {
  const size = 28
  const stroke = 4
  const radius = (size - stroke) / 2
  const length = 2 * Math.PI * radius
  const shown = Math.max(0.04, Math.min(ratio, 1))
  return (
    <svg
      aria-hidden
      className="size-7 shrink-0 -rotate-90"
      viewBox={`0 0 ${size} ${size}`}
    >
      <circle
        className="stroke-foreground/[0.09]"
        cx={size / 2}
        cy={size / 2}
        fill="none"
        r={radius}
        strokeWidth={stroke}
      />
      <circle
        className="stroke-foreground/70 transition-[stroke-dasharray] duration-500 ease-out"
        cx={size / 2}
        cy={size / 2}
        fill="none"
        r={radius}
        strokeDasharray={`${shown * length} ${length}`}
        strokeLinecap="round"
        strokeWidth={stroke}
      />
    </svg>
  )
}

// Back to a threshold, the one picked before comes back while the app runs.
const lastThresholds = new Map<string, number>()

function CompactionSettings({
  budget,
  storyId,
}: {
  budget: StoryContextBudget
  storyId: string
}) {
  const mode = budget.mode
  const canPick = budget.options.length > 1
  const providerOption = budget.options.find(
    (option) => option.value === undefined
  )
  const pickMode = (next: string) => {
    if (next === mode) return
    if (budget.choice) lastThresholds.set(storyId, budget.choice)
    saveStoryContextLimit(
      storyId,
      next === "threshold"
        ? (lastThresholds.get(storyId) ?? providerOption?.tokens)
        : undefined
    )
  }
  return (
    <>
      <div className="grid gap-1">
        <span className="text-sm font-medium">Compaction</span>
        <p className="text-xs text-pretty text-muted-foreground">
          As the context fills, older steps are summarized so the agent keeps
          working without losing the thread.
        </p>
      </div>
      <Tabs value={mode} onValueChange={pickMode}>
        <TabsList className="h-8 w-full">
          <TabsTrigger
            className="text-xs"
            disabled={!budget.smart}
            title={
              budget.smart
                ? undefined
                : "This model costs nothing per token: there is nothing to save."
            }
            value="smart"
          >
            <Smart />
          </TabsTrigger>
          <TabsTrigger
            className="text-xs"
            disabled={!canPick}
            title={
              canPick ? undefined : "The model's context size isn't known."
            }
            value="threshold"
          >
            Threshold
          </TabsTrigger>
        </TabsList>
      </Tabs>
      {mode === "smart" ? (
        <p className="rounded-md bg-foreground/[0.04] px-2.5 py-2 text-xs text-pretty text-muted-foreground">
          <span className="font-medium text-foreground">Recommended.</span>{" "}
          Works out the best moment for each story: it compacts once a summary
          costs less than rereading the history, at a pause between steps.
          Usually long before the context is full.
        </p>
      ) : (
        <ThresholdPicker budget={budget} storyId={storyId} />
      )}
      <p className="text-[11px] text-muted-foreground">
        Applies from the next message.
      </p>
    </>
  )
}

function ThresholdPicker({
  budget,
  storyId,
}: {
  budget: StoryContextBudget
  storyId: string
}) {
  const options = budget.options
  const markers = notchPositions(options.length)
  const limit = budget.limit ?? 0
  const found = options.findIndex((option) => option.tokens === limit)
  const index =
    found >= 0
      ? found
      : Math.max(
          0,
          options.findIndex((option) => option.value === undefined)
        )
  const selected = options[index]
  const pick = (next: number) => {
    const option = options[next]
    if (option && option.tokens !== limit)
      saveStoryContextLimit(storyId, option.tokens)
  }
  const first = options[0]
  const last = options.at(-1)
  return (
    <div className="grid gap-1.5">
      <div className="flex items-baseline justify-between gap-3 text-xs">
        <span className="text-muted-foreground">Context limit</span>
        <span className="flex items-baseline gap-1.5">
          {selected?.value === undefined ? (
            <span className="text-[11px] text-muted-foreground">
              {budget.local ? "Loaded" : "Provider"}
            </span>
          ) : null}
          <span className="text-sm font-semibold text-foreground tabular-nums">
            {compactTokens(limit)}
          </span>
        </span>
      </div>
      <NotchedSlider
        ariaLabel="Context limit"
        ariaValueText={`Context limit ${compactTokens(limit)}, compacts at ${compactTokens(compactionPoint(limit))}`}
        color={selected?.experimental ? "amber" : "blue"}
        markers={markers}
        position={markers[index] ?? 0}
        onChange={(raw) => pick(nearestMarkerIndex(markers, raw) ?? index)}
        onStep={(direction) =>
          pick(steppedNotchIndex(index, direction, options.length))
        }
      />
      <div className="flex justify-between text-[11px] text-muted-foreground tabular-nums">
        <span>{first ? compactTokens(first.tokens) : ""}</span>
        <span>{last ? compactTokens(last.tokens) : ""}</span>
      </div>
      {budget.smart ? null : (
        <p className="rounded-md bg-foreground/[0.04] px-2.5 py-2 text-xs text-pretty text-muted-foreground">
          {budget.local
            ? "A local model costs nothing per token, so there is nothing for smart compaction to save: it compacts near the context it loaded."
            : "A free model costs nothing per token, so there is nothing for smart compaction to save: it compacts near its context."}
        </p>
      )}
      <p className="text-xs text-pretty text-muted-foreground">
        Compacts at{" "}
        <span className="font-medium text-foreground tabular-nums">
          {compactTokens(compactionPoint(limit))}
        </span>
        , four fifths of the limit.
      </p>
      {selected?.experimental ? (
        <p className="rounded-md bg-amber-500/10 px-2 py-1.5 text-[11px] text-pretty text-amber-700 dark:text-amber-300">
          Past this provider's usual limit. It uses your quota faster, the
          provider may still cut it shorter, and very long contexts can lower
          quality.
        </p>
      ) : null}
    </div>
  )
}
