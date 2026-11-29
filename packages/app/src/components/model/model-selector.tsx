import {
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  InfoIcon,
  PlusIcon,
  SlidersHorizontalIcon,
  TriangleAlertIcon,
} from "lucide-react"
import * as React from "react"
import type {
  BlameProvider as Provider,
  ProviderCredentialSummary,
} from "@blame/agent-runtime"

import {
  ConnectProviderDialog,
  ProviderSelectDialog,
} from "@/components/model/connect-provider-dialog"
import { ManageModelsDialog } from "@/components/model/manage-models-dialog"
import { iconNames, type IconName } from "@/components/provider-icons/types"
import { Button } from "@/components/ui/button"
import {
  NotchedSlider,
  reverseWheelDirection,
  useWheelStep,
  type WheelDirection,
} from "@/components/ui/notched-slider"
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import {
  SelectorGroup,
  selectorChevronClassName,
  selectorSegmentClassName,
} from "@/components/ui/selector-group"
import { Separator } from "@/components/ui/separator"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"
import {
  UltraMark,
  UltraToggle,
  ultraUnavailableReason,
  type UltraControl,
} from "./ultra-mode"
import {
  allProvidersValue,
  credentialLabel,
  defaultCredentialLabel,
  defaultVariant,
  getVariantLabel,
  isModelSelected,
  type ModelGroup,
  type ModelPreferenceRole,
  type ModelSelection,
  type ModelSelectionScope,
  openAICompatibleProviderID,
  type RecommendedSelectableModel,
  type SelectableModel,
  useModelSelection,
} from "./model-selection"
import { serverUnavailableProviders } from "./server-unavailable-providers"
const providerIconSprite = new URL(
  "../provider-icons/sprite.svg",
  import.meta.url
).href
const providerIconAliases: Partial<Record<string, IconName>> = {
  "claude-code": "anthropic",
  gemini: "google",
  chatgpt: "openai",
}
type ModelDialog =
  | { type: "providers" }
  | { type: "connect"; providerID: string }
  | { type: "manage" }
  | undefined

export function ModelSelector({
  appearance = "segmented",
  modelTriggerClassName,
  onServer = false,
  role,
  scope,
  ultra,
  warnOnModelChange,
}: {
  appearance?: "segmented" | "composer"
  modelTriggerClassName?: string
  /** For a story on a Blame server: no subscription, only API keys. */
  onServer?: boolean
  role?: ModelPreferenceRole
  scope?: ModelSelectionScope
  /** Ultra mode of the composer's next message, in the reasoning menu. */
  ultra?: UltraControl
  warnOnModelChange?: boolean
}) {
  const selection = useModelSelection({
    role,
    scope,
    unavailable: onServer ? serverUnavailableProviders : undefined,
    warnOnModelChange,
  })
  const [dialog, setDialog] = React.useState<ModelDialog>()

  return (
    <>
      <ModelPicker
        plain={appearance === "composer"}
        modelTriggerClassName={modelTriggerClassName}
        selection={selection}
        setDialog={setDialog}
        ultra={ultra}
      />
      <ProviderSelectDialog
        open={dialog?.type === "providers"}
        selection={selection}
        onConnect={(providerID) => setDialog({ type: "connect", providerID })}
        onOpenChange={(open) =>
          setDialog(open ? { type: "providers" } : undefined)
        }
      />
      <ConnectProviderDialog
        providerID={dialog?.type === "connect" ? dialog.providerID : undefined}
        selection={selection}
        onBack={() => setDialog({ type: "providers" })}
        onOpenChange={(open) => {
          if (!open) setDialog(undefined)
        }}
      />
      <ManageModelsDialog
        open={dialog?.type === "manage"}
        selection={selection}
        onConnectProvider={() => setDialog({ type: "providers" })}
        onOpenChange={(open) =>
          setDialog(open ? { type: "manage" } : undefined)
        }
      />
    </>
  )
}

function ModelPicker({
  modelTriggerClassName,
  plain,
  selection,
  setDialog,
  ultra,
}: {
  modelTriggerClassName?: string
  plain: boolean
  selection: ModelSelection
  setDialog: (dialog: ModelDialog) => void
  ultra?: UltraControl
}) {
  const [open, setOpen] = React.useState(false)
  const [manualSelection, setManualSelection] = React.useState(false)
  const providerID =
    selection.providerFilter === allProvidersValue ||
    selection.connectedProviderIDs.has(selection.providerFilter)
      ? selection.providerFilter
      : (selection.currentModel?.provider.id ?? allProvidersValue)
  const advanced =
    manualSelection || selection.recommendedModels(providerID).length === 0
  const onWheel = useWheelStep((direction) => {
    const model = advanced
      ? adjacentManualModel(selection, providerID, direction)
      : adjacentSmartModel(
          selection,
          providerID,
          reverseWheelDirection(direction)
        )
    if (model) selectModelWithoutWaiting(selection, model)
  })
  const openPicker = (next: boolean) => {
    setOpen(next)
    // A model out minutes ago appears while the list is open.
    if (next) void selection.refreshCatalog()
  }

  return (
    <Popover open={open} onOpenChange={openPicker}>
      <PopoverAnchor asChild>
        <SelectorGroup className={plain ? "shrink gap-0" : undefined}>
          <ModelPickerTrigger
            className={modelTriggerClassName}
            plain={plain}
            open={open}
            selection={selection}
            onWheel={onWheel}
          />
          <ModelVariantSelector
            plain={plain}
            selection={selection}
            ultra={ultra}
          />
        </SelectorGroup>
      </PopoverAnchor>
      <ModelPickerContent
        advanced={advanced}
        providerID={providerID}
        selection={selection}
        setAdvanced={setManualSelection}
        setDialog={setDialog}
        setOpen={setOpen}
        setProviderID={selection.setProviderFilter}
      />
    </Popover>
  )
}

function ModelPickerTrigger({
  className,
  onWheel,
  open,
  plain,
  selection,
}: {
  className?: string
  onWheel: React.WheelEventHandler<HTMLButtonElement>
  open: boolean
  plain: boolean
  selection: ModelSelection
}) {
  // A model this story cannot use (a subscription, for a story on a server).
  const unavailable =
    selection.currentModel &&
    selection.unavailableReason(selection.currentModel.provider.id)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <PopoverTrigger asChild>
          <Button
            variant="ghost"
            className={cn(
              plain
                ? cn(plainModelTriggerClassName, "shrink text-foreground")
                : cn(selectorSegmentClassName, "w-48 shrink"),
              className
            )}
            data-model-picker=""
            disabled={!selection.serverReady || selection.loading}
            onWheel={onWheel}
          >
            {unavailable ? (
              <TriangleAlertIcon
                aria-label="Not available here"
                className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400"
              />
            ) : null}
            <ModelSummary model={selection.currentModel} plain={plain} />
            {!plain && <PickerChevron open={open} />}
          </Button>
        </PopoverTrigger>
      </TooltipTrigger>
      <TooltipContent className={unavailable ? "max-w-64" : undefined} side="left">
        {unavailable || "Choose model"}
      </TooltipContent>
    </Tooltip>
  )
}

type ModelPickerContentProps = {
  advanced: boolean
  providerID: string
  selection: ModelSelection
  setAdvanced: (value: boolean) => void
  setDialog: (dialog: ModelDialog) => void
  setOpen: (value: boolean) => void
  setProviderID: (value: string) => void
}

function ModelPickerContent(props: ModelPickerContentProps) {
  return (
    <PopoverContent
      align="end"
      side="top"
      sideOffset={10}
      collisionPadding={12}
      className="w-96 overflow-hidden rounded-2xl p-0 shadow-xl ring-foreground/8"
      onWheel={(event) => event.stopPropagation()}
    >
      <ModelPickerPanel {...props} />
    </PopoverContent>
  )
}

type ModelPickerPanelProps = {
  advanced: boolean
  providerID: string
  selection: ModelSelection
  setAdvanced: (value: boolean) => void
  setDialog: (dialog: ModelDialog) => void
  setOpen: (value: boolean) => void
  setProviderID: (value: string) => void
}

function ModelPickerPanel({
  advanced,
  providerID,
  selection,
  setAdvanced,
  setDialog,
  setOpen,
  setProviderID,
}: ModelPickerPanelProps) {
  const openDialog = (type: "providers" | "manage") => {
    setOpen(false)
    setDialog({ type })
  }
  return (
    <div className="space-y-4 p-5">
      <ModelPickerHeader
        providerID={providerID}
        selection={selection}
        setProviderID={setProviderID}
        onConnect={() => openDialog("providers")}
        onManage={() => openDialog("manage")}
      />
      <ModelPickerMode
        advanced={advanced}
        providerID={providerID}
        selection={selection}
      />
      {selection.recommendedModels(providerID).length > 0 ? (
        <ModelPickerBottomBar advanced={advanced} onChange={setAdvanced} />
      ) : null}
    </div>
  )
}

function ModelPickerHeader({
  onConnect,
  onManage,
  providerID,
  selection,
  setProviderID,
}: {
  onConnect: () => void
  onManage: () => void
  providerID: string
  selection: ModelSelection
  setProviderID: (value: string) => void
}) {
  return (
    <div className="group/provider-header flex min-h-9 items-center justify-between gap-2">
      <ProviderFilter
        providerID={providerID}
        selection={selection}
        setProviderID={setProviderID}
      />
      <ModelPickerActions onConnect={onConnect} onManage={onManage} />
    </div>
  )
}

function ModelPickerMode({
  advanced,
  providerID,
  selection,
}: Pick<ModelPickerPanelProps, "advanced" | "providerID" | "selection">) {
  if (advanced) {
    return <AdvancedModelPicker providerID={providerID} selection={selection} />
  }
  return (
    <SmartModelSlider
      key={providerID}
      providerID={providerID}
      selection={selection}
    />
  )
}

function ModelPickerBottomBar({
  advanced,
  onChange,
}: {
  advanced: boolean
  onChange: (value: boolean) => void
}) {
  return (
    <div className="flex items-center justify-end">
      <ModelPickerModeToggle advanced={advanced} onChange={onChange} />
    </div>
  )
}

function ModelPickerModeToggle({
  advanced,
  onChange,
}: {
  advanced: boolean
  onChange: (value: boolean) => void
}) {
  return (
    <button
      className="block text-sm text-muted-foreground transition-colors hover:text-foreground"
      type="button"
      onClick={() => onChange(!advanced)}
    >
      {advanced ? "Smart selection" : "Manual selection"}
    </button>
  )
}

type ProviderFilterProps = {
  providerID: string
  selection: ModelSelection
  setProviderID: (value: string) => void
}

function ProviderFilter({
  providerID,
  selection,
  setProviderID,
}: ProviderFilterProps) {
  const [open, setOpen] = React.useState(false)
  const choices = providerChoices(selection)
  const selected = selectedProviderChoice(choices, providerID, selection)
  const select = (choice: ProviderChoice) => {
    setOpen(false)
    selectProviderChoice(choice, selection, setProviderID)
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <ProviderFilterTrigger choice={selected} open={open} />
      <ProviderFilterContent
        choices={choices}
        selected={selected}
        onSelect={select}
      />
    </Popover>
  )
}

type ProviderChoice = {
  account?: ProviderCredentialSummary
  label: string
  provider?: Provider
  /** Why it cannot be picked here, if so. */
  unavailable?: string
  value: string
}

function ProviderFilterTrigger({
  choice,
  open,
}: {
  choice: ProviderChoice
  open: boolean
}) {
  return (
    <PopoverTrigger asChild>
      <button
        aria-label="Filter model provider"
        className="flex min-w-0 items-center gap-2 py-1 text-base font-medium text-foreground transition-opacity hover:opacity-75"
        type="button"
      >
        {choice.provider ? <ProviderMark provider={choice.provider} /> : null}
        <span className="min-w-0 truncate">{choice.label}</span>
        <PickerChevron open={open} />
      </button>
    </PopoverTrigger>
  )
}

function ProviderFilterContent({
  choices,
  onSelect,
  selected,
}: {
  choices: ProviderChoice[]
  onSelect: (choice: ProviderChoice) => void
  selected: ProviderChoice
}) {
  return (
    <PopoverContent
      align="start"
      side="bottom"
      sideOffset={6}
      className="w-80 rounded-xl p-2"
    >
      <div className="max-h-72 space-y-0.5 overflow-y-auto">
        {choices.map((choice) => (
          <ProviderChoiceItem
            choice={choice}
            key={choice.value}
            selected={choice.value === selected.value}
            onSelect={onSelect}
          />
        ))}
      </div>
    </PopoverContent>
  )
}

function ProviderChoiceItem({
  choice,
  onSelect,
  selected,
}: {
  choice: ProviderChoice
  onSelect: (choice: ProviderChoice) => void
  selected: boolean
}) {
  return (
    <button
      className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm transition-colors hover:bg-foreground/10 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent"
      disabled={Boolean(choice.unavailable)}
      title={choice.unavailable}
      type="button"
      onClick={() => onSelect(choice)}
    >
      {choice.provider ? <ProviderMark provider={choice.provider} /> : null}
      <span className="min-w-0 flex-1">
        <span className="block truncate">{choice.label}</span>
        {choice.unavailable ? (
          <span className="block truncate text-xs text-muted-foreground">
            Not on a server
          </span>
        ) : null}
      </span>
      {selected ? <CheckIcon className="size-4 shrink-0 text-primary" /> : null}
    </button>
  )
}

function providerChoices(selection: ModelSelection) {
  return [
    { label: "All", value: allProvidersValue },
    ...selection.connectedProviders.flatMap((provider) =>
      providerAccountChoices(
        provider,
        selection.accountsForProvider(provider.id)
      ).map((choice) => ({
        ...choice,
        unavailable: selection.unavailableReason(provider.id),
      }))
    ),
  ] satisfies ProviderChoice[]
}

function providerAccountChoices(
  provider: Provider,
  accounts: ProviderCredentialSummary[]
) {
  if (!accounts.length) {
    return [{ label: provider.name, provider, value: provider.id }]
  }
  return accounts.map((account) => ({
    account,
    label:
      accounts.length > 1
        ? `${credentialLabel(account)} - ${provider.name}`
        : provider.name,
    provider,
    value: `${provider.id}\u0001${account.label}`,
  }))
}

function selectedProviderChoice(
  choices: ProviderChoice[],
  providerID: string,
  selection: ModelSelection
) {
  const fallback = choices[0] ?? {
    label: "All",
    value: allProvidersValue,
  }
  if (providerID === allProvidersValue) return fallback
  const account = selection.selectedAccountLabel(providerID)
  return (
    choices.find(
      (choice) =>
        choice.provider?.id === providerID && choice.account?.label === account
    ) ??
    choices.find((choice) => choice.provider?.id === providerID) ??
    fallback
  )
}

function selectProviderChoice(
  choice: ProviderChoice,
  selection: ModelSelection,
  setProviderID: (value: string) => void
) {
  const providerID = choice.provider?.id ?? allProvidersValue
  if (choice.account && choice.provider) {
    void selection.setAccount(choice.provider.id, choice.account.label)
  } else {
    selectProviderRecommendation(selection, providerID)
  }
  setProviderID(providerID)
}

function providerModelGroups(selection: ModelSelection, providerID: string) {
  return selection.providerGroups.filter(
    (group) =>
      providerID === allProvidersValue || group.provider.id === providerID
  )
}

function adjacentManualModel(
  selection: ModelSelection,
  providerID: string,
  direction: WheelDirection
) {
  return adjacentGroupedModel(
    providerModelGroups(selection, providerID),
    selection.currentModel,
    direction
  )
}

function adjacentGroupedModel(
  groups: ModelGroup[],
  currentModel: SelectableModel | undefined,
  direction: WheelDirection
) {
  const models = groups.flatMap((group) => group.models)
  const currentIndex = models.findIndex((model) =>
    isModelSelected(currentModel, model)
  )
  return adjacentItem(models, currentIndex, direction)
}

function adjacentSmartModel(
  selection: ModelSelection,
  providerID: string,
  direction: WheelDirection
) {
  const recommendations = [...selection.recommendedModels(providerID)].sort(
    (left, right) => left.position - right.position
  )
  const currentIndex = recommendations.findIndex((recommendation) =>
    isModelSelected(selection.currentModel, recommendation.model)
  )
  return adjacentItem(recommendations, currentIndex, direction)?.model
}

function adjacentItem<T>(
  items: T[],
  currentIndex: number,
  direction: WheelDirection
) {
  const fallbackIndex = direction > 0 ? -1 : items.length
  const startIndex = currentIndex < 0 ? fallbackIndex : currentIndex
  const nextIndex = Math.min(
    items.length - 1,
    Math.max(0, startIndex + direction)
  )
  return nextIndex === currentIndex ? undefined : items[nextIndex]
}

function selectModelWithoutWaiting(
  selection: ModelSelection,
  model: SelectableModel
) {
  void selection
    .setModel(model)
    .catch((error) => console.error("Unable to select model", error))
}

type SmartModelSliderProps = {
  providerID: string
  selection: ModelSelection
}

function SmartModelSlider({ providerID, selection }: SmartModelSliderProps) {
  const source = selection.recommendedModels(providerID)
  const boundary = selection.recommendations?.benchmarkBoundary ?? 0.74
  const hasUnbenchmarked = source.some(isUnbenchmarked)
  const recommendations = sliderRecommendations(
    source,
    boundary,
    hasUnbenchmarked
  )
  const selectedPosition = recommendationPosition(
    recommendations,
    selection.currentModel
  )
  const selectionIdentity = `${selection.currentModel ? modelReactKey(selection.currentModel) : ""}:${selectedPosition}`
  const [sliderState, setSliderState] = React.useState(() => ({
    inputRevision: 0,
    position: selectedPosition,
    selectionIdentity,
  }))
  const selectionChanged = sliderState.selectionIdentity !== selectionIdentity
  const resolvedSliderState = selectionChanged
    ? {
        inputRevision:
          sliderState.inputRevision +
          Number(sliderState.position !== selectedPosition),
        position: selectedPosition,
        selectionIdentity,
      }
    : sliderState
  if (selectionChanged) {
    setSliderState(resolvedSliderState)
  }
  const position = resolvedSliderState.position
  const setPosition = (nextPosition: number) =>
    setSliderState({ ...resolvedSliderState, position: nextPosition })
  const onStep = (direction: WheelDirection) => {
    const recommendation = adjacentSliderRecommendation(
      recommendations,
      position,
      direction
    )
    if (!recommendation) return
    setPosition(recommendation.position)
    selectModelWithoutWaiting(selection, recommendation.model)
  }

  if (!recommendations.length) {
    return <EmptySmartModelSlider />
  }

  return (
    <div className="space-y-3">
      <SliderLabels boundary={boundary} hasUnbenchmarked={hasUnbenchmarked} />
      <SmartSliderInput
        key={resolvedSliderState.inputRevision}
        position={position}
        recommendations={recommendations}
        select={(recommendation) =>
          selectRecommendation(selection, recommendation)
        }
        setPosition={setPosition}
        onStep={onStep}
      />
    </div>
  )
}

function EmptySmartModelSlider() {
  return (
    <div className="py-8 text-center text-sm text-muted-foreground">
      No ranked models
    </div>
  )
}

type SmartSliderInputProps = {
  onStep: (direction: WheelDirection) => void
  position: number
  recommendations: RecommendedSelectableModel[]
  select: (recommendation: RecommendedSelectableModel) => Promise<void>
  setPosition: (position: number) => void
}

function SmartSliderInput(props: SmartSliderInputProps) {
  const change = useSmartSliderSelection(props)
  return (
    <NotchedSlider
      ariaLabel="Model cost and intelligence"
      markers={props.recommendations.map(({ position }) => position)}
      position={props.position}
      onChange={change}
      onStep={props.onStep}
    />
  )
}

function adjacentSliderRecommendation(
  recommendations: RecommendedSelectableModel[],
  position: number,
  direction: WheelDirection
) {
  const ordered = [...recommendations].sort(
    (left, right) => left.position - right.position
  )
  const current = nearestRecommendation(ordered, position)
  const currentIndex = ordered.findIndex(
    (recommendation) => recommendation === current
  )
  return adjacentItem(ordered, currentIndex, direction)
}

// The selection a position of the slider stands for; a model is only chosen
// once the thumb rests on another one.
function useSmartSliderSelection(props: SmartSliderInputProps) {
  const selectedKey = React.useRef(
    recommendationIdentity(
      nearestRecommendation(props.recommendations, props.position)
    )
  )
  return (rawPosition: number) => {
    const recommendation = nearestRecommendation(
      props.recommendations,
      rawPosition
    )
    if (!recommendation) return
    props.setPosition(recommendation.position)
    const nextKey = recommendationIdentity(recommendation)
    if (selectedKey.current === nextKey) return
    selectedKey.current = nextKey
    void props
      .select(recommendation)
      .catch((error) => console.error("Unable to select model", error))
  }
}

function SliderLabels({
  boundary,
  hasUnbenchmarked,
}: {
  boundary: number
  hasUnbenchmarked: boolean
}) {
  return (
    <div className="relative h-7 text-sm text-muted-foreground">
      <span className="absolute bottom-0 left-0 flex items-center gap-1">
        <span>Cheaper</span>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label="How smart model selection works"
              className="rounded-full text-muted-foreground/70 transition-colors hover:text-foreground focus-visible:text-foreground focus-visible:outline-none"
            >
              <InfoIcon className="size-3.5" />
            </button>
          </TooltipTrigger>
          <TooltipContent
            side="top"
            sideOffset={6}
            className="max-w-64 text-pretty"
          >
            Ranked by the Artificial Analysis Intelligence Index. Models that
            cost more while scoring lower than another model are omitted. They
            remain available in Manual selection.
          </TooltipContent>
        </Tooltip>
      </span>
      <span
        className="absolute bottom-0"
        style={{
          right: hasUnbenchmarked
            ? `calc(${(1 - boundary) * 100}% + 0.75rem)`
            : 0,
        }}
      >
        Smarter
      </span>
      {hasUnbenchmarked ? (
        <span className="absolute -top-1 right-0 flex flex-col text-right leading-4">
          <span>New</span>
          <span>Not ranked</span>
        </span>
      ) : null}
    </div>
  )
}

function sliderRecommendations(
  recommendations: RecommendedSelectableModel[],
  boundary: number,
  hasUnbenchmarked: boolean
) {
  if (hasUnbenchmarked || boundary <= 0) return recommendations
  return recommendations.map((recommendation) => ({
    ...recommendation,
    position: Math.min(1, recommendation.position / boundary),
  }))
}

function AdvancedModelPicker({
  providerID,
  selection,
}: {
  providerID: string
  selection: ModelSelection
}) {
  return (
    <AdvancedModelSelect
      groups={providerModelGroups(selection, providerID)}
      selection={selection}
    />
  )
}

function AdvancedModelSelect({
  groups,
  selection,
}: {
  groups: ModelGroup[]
  selection: ModelSelection
}) {
  const [open, setOpen] = React.useState(false)
  const onWheel = useWheelStep((direction) => {
    const model = adjacentGroupedModel(
      groups,
      selection.currentModel,
      direction
    )
    if (model) selectModelWithoutWaiting(selection, model)
  })
  const selectModel = (model: SelectableModel) => {
    void selection.setModel(model)
    setOpen(false)
  }
  const openPicker = (next: boolean) => {
    setOpen(next)
    if (next) void selection.refreshCatalog()
  }
  return (
    <Popover open={open} onOpenChange={openPicker}>
      <AdvancedModelSelectTrigger
        model={selection.currentModel}
        open={open}
        onWheel={onWheel}
      />
      <AdvancedModelSelectContent
        groups={groups}
        selected={selection.currentModel}
        onSelect={selectModel}
      />
    </Popover>
  )
}

function AdvancedModelSelectTrigger({
  model,
  onWheel,
  open,
}: {
  model: SelectableModel | undefined
  onWheel: React.WheelEventHandler<HTMLButtonElement>
  open: boolean
}) {
  return (
    <PopoverTrigger asChild>
      <button
        className="flex h-10 w-full items-center justify-between gap-3 rounded-xl bg-muted/70 px-4 text-sm transition-colors hover:bg-muted"
        type="button"
        onWheel={onWheel}
      >
        <span className="flex min-w-0 items-center gap-2 truncate">
          {model ? <ProviderMark provider={model.provider} /> : null}
          <span className="truncate">{model?.name ?? "Select model"}</span>
        </span>
        <PickerChevron open={open} />
      </button>
    </PopoverTrigger>
  )
}

function AdvancedModelSelectContent({
  groups,
  onSelect,
  selected,
}: {
  groups: ModelGroup[]
  onSelect: (model: SelectableModel) => void
  selected: SelectableModel | undefined
}) {
  return (
    <PopoverContent
      align="start"
      side="bottom"
      sideOffset={6}
      className="w-[var(--radix-popover-trigger-width)] gap-2 rounded-xl p-2"
    >
      <AdvancedModelGroups
        groups={groups}
        selected={selected}
        onSelect={onSelect}
      />
    </PopoverContent>
  )
}

function AdvancedModelGroups({
  groups,
  onSelect,
  selected,
}: {
  groups: ModelGroup[]
  onSelect: (model: SelectableModel) => void
  selected: SelectableModel | undefined
}) {
  return (
    <div className="max-h-64 overflow-y-auto">
      {groups.map((group, index) => (
        <AdvancedModelGroup
          group={group}
          key={group.provider.id}
          selected={selected}
          separated={index > 0}
          onSelect={onSelect}
        />
      ))}
    </div>
  )
}

function AdvancedModelGroup({
  group,
  onSelect,
  selected,
  separated,
}: {
  group: ModelGroup
  onSelect: (model: SelectableModel) => void
  selected: SelectableModel | undefined
  separated: boolean
}) {
  return (
    <div className={separated ? "mt-2 border-t border-foreground/5 pt-2" : ""}>
      <div className="flex items-center gap-2 px-2 py-1 text-xs text-muted-foreground">
        <ProviderMark provider={group.provider} />
        {group.provider.name}
      </div>
      <div className="space-y-0.5">
        {group.models.map((model) => (
          <AdvancedModelItem
            key={modelReactKey(model)}
            model={model}
            selected={isModelSelected(selected, model)}
            onSelect={onSelect}
          />
        ))}
      </div>
    </div>
  )
}

function AdvancedModelItem({
  model,
  onSelect,
  selected,
}: {
  model: SelectableModel
  onSelect: (model: SelectableModel) => void
  selected: boolean
}) {
  return (
    <button
      className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm transition-colors hover:bg-foreground/10"
      type="button"
      onClick={() => onSelect(model)}
    >
      <span className="min-w-0 flex-1 truncate">{model.name}</span>
      {selected ? <CheckIcon className="size-4 shrink-0 text-primary" /> : null}
    </button>
  )
}

function ModelPickerActions({
  onConnect,
  onManage,
}: {
  onConnect: () => void
  onManage: () => void
}) {
  return (
    <div className="flex items-center opacity-0 transition-opacity group-focus-within/provider-header:opacity-100 group-hover/provider-header:opacity-100">
      <Button size="icon-sm" variant="ghost" onClick={onConnect}>
        <PlusIcon />
        <span className="sr-only">Connect provider</span>
      </Button>
      <Button size="icon-sm" variant="ghost" onClick={onManage}>
        <SlidersHorizontalIcon />
        <span className="sr-only">Manage models</span>
      </Button>
    </div>
  )
}

function recommendationPosition(
  recommendations: RecommendedSelectableModel[],
  currentModel: SelectableModel | undefined
) {
  const current = recommendations.find(
    (recommendation) =>
      recommendation.providerId === currentModel?.provider.id &&
      recommendation.modelId === currentModel?.id
  )
  return current?.position ?? recommendations[0]?.position ?? 0
}

function nearestRecommendation(
  recommendations: RecommendedSelectableModel[],
  position: number
) {
  return recommendations.reduce<RecommendedSelectableModel | undefined>(
    (nearest, candidate) => {
      if (!nearest) return candidate
      const currentDistance = Math.abs(nearest.position - position)
      return Math.abs(candidate.position - position) < currentDistance
        ? candidate
        : nearest
    },
    undefined
  )
}

async function selectRecommendation(
  selection: ModelSelection,
  recommendation: RecommendedSelectableModel | undefined
) {
  if (!recommendation) return
  await selection.setModel(recommendation.model)
}

function selectProviderRecommendation(
  selection: ModelSelection,
  providerID: string
) {
  const currentPosition = recommendationPosition(
    selection.recommendedModels(allProvidersValue),
    selection.currentModel
  )
  void selectRecommendation(
    selection,
    nearestRecommendation(
      selection.recommendedModels(providerID),
      currentPosition
    )
  )
}

function isUnbenchmarked(recommendation: RecommendedSelectableModel) {
  return recommendation.segment === "unbenchmarked"
}

function recommendationIdentity(
  recommendation: RecommendedSelectableModel | undefined
) {
  return recommendation
    ? `${recommendation.providerId}:${recommendation.modelId}`
    : undefined
}

const plainModelTriggerClassName =
  "inline-flex h-8 min-w-0 items-center gap-1.5 rounded-md border-0 bg-transparent px-1.5 text-sm font-medium whitespace-nowrap shadow-none transition-colors hover:bg-transparent hover:text-foreground aria-expanded:bg-transparent aria-expanded:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none dark:hover:bg-transparent"

function ModelVariantSelector({
  plain,
  selection,
  ultra,
}: {
  plain: boolean
  selection: ModelSelection
  ultra?: UltraControl
}) {
  const [open, setOpen] = React.useState(false)
  const selected = selection.currentVariant ?? defaultVariant
  const onWheel = useWheelStep((direction) => {
    const currentIndex = selection.variantOptions.indexOf(selected)
    const variant = adjacentItem(
      selection.variantOptions,
      currentIndex,
      reverseWheelDirection(direction)
    )
    if (variant) selectModelVariant(selection, variant)
  })
  const hasVariants = selection.variantOptions.length > 2
  if (!hasVariants && !ultra) return null
  const unavailable =
    selection.currentModel?.provider.id === "claude-code"
      ? ultraUnavailableReason
      : undefined
  const ultraOn = Boolean(ultra?.checked && !unavailable)
  const variantLabel = getVariantLabel(selected)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <button
              aria-label={
                !ultra
                  ? undefined
                  : hasVariants
                    ? `Thinking mode ${variantLabel}, ultra mode ${ultraOn ? "on" : "off"}`
                    : `Ultra mode, ${ultraOn ? "on" : "off"}`
              }
              className={cn(
                "shrink-0 capitalize",
                plain
                  ? cn(plainModelTriggerClassName, "text-muted-foreground")
                  : cn(
                      selectorSegmentClassName,
                      hasVariants ? "min-w-28" : "w-auto"
                    )
              )}
              type="button"
              onWheel={onWheel}
            >
              {hasVariants ? (
                <span className="truncate">{variantLabel}</span>
              ) : null}
              {ultraOn ? (
                <UltraMark className="normal-case" />
              ) : !hasVariants ? (
                <UltraMark
                  className="bg-transparent px-0 text-muted-foreground normal-case dark:bg-transparent dark:text-muted-foreground"
                />
              ) : null}
              {!plain && <PickerChevron open={open} />}
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="left">
          {!hasVariants
            ? "Ultra mode"
            : ultra
              ? "Thinking mode and Ultra mode"
              : "Choose thinking mode"}
        </TooltipContent>
      </Tooltip>
      <ModelVariantContent
        options={hasVariants ? selection.variantOptions : []}
        selected={selected}
        ultra={ultra && { ...ultra, unavailable }}
        onSelect={(variant) => {
          setOpen(false)
          selectModelVariant(selection, variant)
        }}
      />
    </Popover>
  )
}

function selectModelVariant(selection: ModelSelection, variant: string) {
  void selection
    .setVariant(variant === defaultVariant ? undefined : variant)
    .catch((error) => console.error("Unable to select thinking mode", error))
}

function ModelVariantContent({
  onSelect,
  options,
  selected,
  ultra,
}: {
  onSelect: (variant: string) => void
  options: string[]
  selected: string
  ultra?: UltraControl & { unavailable?: string }
}) {
  return (
    <PopoverContent
      align={ultra ? "end" : "start"}
      collisionPadding={12}
      side="top"
      sideOffset={6}
      className={cn(
        "rounded-xl p-2",
        ultra ? "w-72" : "w-[var(--radix-popover-trigger-width)] min-w-36"
      )}
    >
      <div className="space-y-0.5">
        {options.map((variant) => (
          <button
            className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm capitalize transition-colors hover:bg-foreground/10"
            key={variant}
            type="button"
            onClick={() => onSelect(variant)}
          >
            <span className="flex-1">{getVariantLabel(variant)}</span>
            {variant === selected ? (
              <CheckIcon className="size-4 text-primary" />
            ) : null}
          </button>
        ))}
        {ultra && options.length ? <Separator className="my-1.5" /> : null}
        {ultra ? <UltraToggle {...ultra} /> : null}
      </div>
    </PopoverContent>
  )
}

function PickerChevron({ open }: { open: boolean }) {
  return open ? (
    <ChevronUpIcon className={selectorChevronClassName} />
  ) : (
    <ChevronDownIcon className={selectorChevronClassName} />
  )
}

function ModelSummary({
  model,
  plain = false,
}: {
  model: SelectableModel | undefined
  plain?: boolean
}) {
  if (!model) {
    return (
      <span className="min-w-0 flex-1 truncate text-left text-muted-foreground">
        Select model
      </span>
    )
  }

  return (
    <span className="flex min-w-0 flex-1 items-center gap-2">
      {plain ? (
        <ProviderIcon className="shrink-0" providerId={model.provider.id} />
      ) : (
        <ProviderMark provider={model.provider} />
      )}
      <span className="min-w-0 truncate">
        {plain ? modelDisplayName(model) : modelTriggerDisplayName(model)}
      </span>
    </span>
  )
}

function modelTriggerDisplayName(model: SelectableModel) {
  return modelDisplayName(model).replace(/^GPT-/i, "")
}

export function modelDisplayName(model: SelectableModel) {
  return model.name
}

export function modelReactKey(model: SelectableModel) {
  return `${model.provider.id}:${model.id}:${model.credentialLabel ?? defaultCredentialLabel}`
}

export function ModelTags({ model }: { model: SelectableModel }) {
  return (
    <span className="flex shrink-0 items-center gap-1">
      {modelFree(model) ? (
        <span className="rounded-md bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
          Free
        </span>
      ) : null}
      {model.latest ? (
        <span className="rounded-md bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
          Latest
        </span>
      ) : null}
    </span>
  )
}

function modelFree(model: SelectableModel) {
  if (model.provider.id === openAICompatibleProviderID) return false
  return model.cost.input === 0 && model.cost.output === 0
}

export function ProviderMark({ provider }: { provider: Provider }) {
  const icon = providerIconName(provider.id)

  return (
    <span className="flex size-5 shrink-0 items-center justify-center rounded-md bg-muted/60">
      {icon ? (
        <svg
          aria-label={provider.name}
          className="size-4"
          data-component="provider-icon"
          role="img"
        >
          <use href={`${providerIconSprite}#${icon}`} />
        </svg>
      ) : (
        <ProviderMonogram className="text-[0.625rem]" name={provider.name} />
      )}
    </span>
  )
}

// A provider's logo alone, for avatars and compact lists.
export function ProviderIcon({
  className,
  providerId,
}: {
  className?: string
  providerId: string
}) {
  const icon = providerIconName(providerId)
  if (!icon)
    return (
      <ProviderMonogram
        className={cn("text-[0.5625rem]", className)}
        name={providerId}
      />
    )
  return (
    <svg
      aria-hidden="true"
      className={cn("size-3.5", className)}
      data-component="provider-icon"
    >
      <use href={`${providerIconSprite}#${icon}`} />
    </svg>
  )
}

// Providers without a logo show their initial instead of a generic glyph.
function ProviderMonogram({
  className,
  name,
}: {
  className?: string
  name: string
}) {
  return (
    <span
      aria-label={name}
      role="img"
      className={cn(
        "flex size-3.5 items-center justify-center font-semibold text-muted-foreground uppercase",
        className
      )}
    >
      {name.trim().charAt(0) || "?"}
    </span>
  )
}

// Sprite entries that only hold a generic sparkles glyph, not the provider's logo.
const placeholderIcons = new Set<string>([
  "azure-cognitive-services",
  "chutes",
  "cortecs",
  "google-vertex-anthropic",
  "lmstudio",
  "minimax-cn-coding-plan",
  "minimax-coding-plan",
  "morph",
  "requesty",
  "sap-ai-core",
  "stepfun",
  "synthetic",
  "upstage",
  "wandb",
])

function providerIconName(providerID: string): IconName | undefined {
  const icon = providerIconAliases[providerID] ?? providerID
  if (placeholderIcons.has(icon)) return undefined
  return iconNames.includes(icon as IconName) ? (icon as IconName) : undefined
}
