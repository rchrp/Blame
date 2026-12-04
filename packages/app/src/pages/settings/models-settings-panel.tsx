import * as React from "react"
import {
  LoaderCircleIcon,
  PlugZapIcon,
  RefreshCwIcon,
  SlidersHorizontalIcon,
} from "lucide-react"

import { ManageModelsDialog } from "@/components/model/manage-models-dialog"
import {
  ConnectProviderDialog,
  ProviderSelectDialog,
} from "@/components/model/connect-provider-dialog"
import { ProviderStorageBadges } from "@/components/model/provider-storage-badges"
import { ModelSelector, ProviderMark } from "@/components/model/model-selector"
import { PlanUsageGlance, usePlanUsage } from "@/components/model/plan-usage"
import {
  type ModelSelection,
  useModelSelection,
} from "@/components/model/model-selection"
import { Button } from "@/components/ui/button"
import {
  EmptySettingsState,
  SettingsGroup,
  SettingsPanel,
} from "./settings-layout"

type ProviderDialog =
  | { type: "providers" }
  | { type: "connect"; providerId: string }
  | { type: "models" }
  | undefined

export function ModelsSettingsPanel() {
  const selection = useModelSelection({ role: "agent" })
  const [dialog, setDialog] = React.useState<ProviderDialog>()
  return (
    <div className="@container">
      <SettingsPanel>
        <ProviderConnections selection={selection} setDialog={setDialog} />
        <ModelPreferences />
        <ProviderDialogs
          dialog={dialog}
          selection={selection}
          setDialog={setDialog}
        />
      </SettingsPanel>
    </div>
  )
}

function ModelPreferences() {
  return (
    <SettingsGroup
      title="Default models"
      description="Which model handles each kind of work. You can still pick another one in any composer."
    >
      <ModelPreferenceRow
        id="agent-model"
        title="Agent model"
        description="Development sessions, backlog execution and chat."
        role="agent"
      />
      <ModelPreferenceRow
        id="alternative-model"
        title="Alternative model"
        description="Project setup, security audits and prompt optimization."
        role="alternative"
      />
    </SettingsGroup>
  )
}

function ModelPreferenceRow({
  description,
  id,
  role,
  title,
}: {
  description: string
  id: string
  role: "agent" | "alternative"
  title: string
}) {
  return (
    <div
      data-setting-id={id}
      className="grid min-w-0 scroll-mt-4 gap-3 border-b py-3.5 last:border-b-0 @xl:grid-cols-[minmax(0,1fr)_minmax(0,16rem)] @xl:items-center"
    >
      <div className="min-w-0">
        <p className="text-sm font-medium">{title}</p>
        <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>
      </div>
      <div className="min-w-0">
        <ModelSelector role={role} />
      </div>
    </div>
  )
}

function ProviderConnections({
  selection,
  setDialog,
}: {
  selection: ModelSelection
  setDialog(dialog: ProviderDialog): void
}) {
  const connectedProviders = selection.allProviders.filter((provider) =>
    selection.connectedProviderIDs.has(provider.id)
  )
  return (
    <SettingsGroup
      id="providers"
      title="Providers"
      description={providerSummary(selection)}
      action={
        <>
          <RefreshProvidersButton selection={selection} />
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-setting-id="manage-models"
            disabled={!selection.serverReady}
            onClick={() => setDialog({ type: "models" })}
          >
            <SlidersHorizontalIcon />
            Manage models
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={!selection.serverReady}
            onClick={() => setDialog({ type: "providers" })}
          >
            <PlugZapIcon />
            Connect
          </Button>
        </>
      }
    >
      <ProviderConnectionList
        connectedProviders={connectedProviders}
        selection={selection}
        setDialog={setDialog}
      />
    </SettingsGroup>
  )
}

function RefreshProvidersButton({ selection }: { selection: ModelSelection }) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label="Refresh providers"
      title="Refresh providers"
      disabled={!selection.serverReady || selection.loading}
      onClick={() => void selection.refreshProviders()}
    >
      {selection.loading ? (
        <LoaderCircleIcon className="animate-spin" />
      ) : (
        <RefreshCwIcon />
      )}
    </Button>
  )
}

function providerSummary(selection: ModelSelection) {
  if (!selection.serverReady) return "The model service is unavailable."
  if (selection.loading) return "Loading providers…"
  const count = selection.connectedProviderIDs.size
  if (!count) return "Link an account or API key to make its models available."
  return `${count} connected provider${count === 1 ? "" : "s"}. Link another account or API key to add its models.`
}

function ProviderConnectionList({
  connectedProviders,
  selection,
  setDialog,
}: {
  connectedProviders: ModelSelection["allProviders"]
  selection: ModelSelection
  setDialog(dialog: ProviderDialog): void
}) {
  if (!selection.serverReady)
    return <EmptySettingsState message={selection.emptyMessage} />
  if (selection.loading)
    return <EmptySettingsState message="Loading provider connections…" />
  if (!connectedProviders.length) {
    return (
      <EmptySettingsState
        icon={<PlugZapIcon />}
        title="No provider connected"
        message="Connect your first provider to choose a default model below."
      />
    )
  }

  return (
    <div>
      {connectedProviders.map((provider) => (
        <ProviderConnectionRow
          key={provider.id}
          provider={provider}
          selection={selection}
          onManage={() =>
            setDialog({ type: "connect", providerId: provider.id })
          }
        />
      ))}
    </div>
  )
}

function ProviderConnectionRow({
  onManage,
  provider,
  selection,
}: {
  onManage(): void
  provider: ModelSelection["allProviders"][number]
  selection: ModelSelection
}) {
  const connectionCount = providerCredentialCount(selection, provider.id)
  const plan = usePlanUsage(selection, provider.id)
  const planType = plan.enabled ? plan.usage?.planType : undefined

  return (
    <div className="flex flex-col gap-3 border-b py-3.5 last:border-b-0 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 items-center gap-3">
        <ProviderMark provider={provider} />
        <div className="min-w-0">
          <div className="truncate text-sm font-medium">{provider.name}</div>
          <div className="truncate text-sm text-muted-foreground">
            {providerConnectionLabel(connectionCount)}
            <ProviderStorageBadges
              credentials={selection.credentials.filter(
                (credential) => credential.providerId === provider.id
              )}
            />
            {planType ? (
              <span className="capitalize"> · {planType}</span>
            ) : null}
          </div>
        </div>
        {plan.enabled ? <ProviderPlanUsage plan={plan} /> : null}
      </div>
      <Button type="button" variant="outline" size="sm" onClick={onManage}>
        Manage
      </Button>
    </div>
  )
}

// How much of a ChatGPT or Claude plan is used, beside its provider's name.
function ProviderPlanUsage({
  plan,
}: {
  plan: ReturnType<typeof usePlanUsage>
}) {
  if (plan.usage)
    return <PlanUsageGlance className="ml-3 shrink-0" usage={plan.usage} />
  if (plan.failed || plan.usage === null)
    return (
      <span className="ml-3 shrink-0 text-xs text-muted-foreground">
        Usage unavailable
      </span>
    )
  return (
    <span
      aria-label="Checking plan usage"
      className="ml-3 size-7 shrink-0 animate-pulse rounded-full border-4 border-foreground/[0.09]"
    />
  )
}

function providerCredentialCount(
  selection: ModelSelection,
  providerId: string
) {
  return selection.credentials.filter((item) => item.providerId === providerId)
    .length
}

function ProviderDialogs({
  dialog,
  selection,
  setDialog,
}: {
  dialog: ProviderDialog
  selection: ModelSelection
  setDialog(dialog: ProviderDialog): void
}) {
  return (
    <>
      <ProviderPickerDialog
        dialog={dialog}
        selection={selection}
        setDialog={setDialog}
      />
      <ProviderConnectionDialog
        dialog={dialog}
        selection={selection}
        setDialog={setDialog}
      />
      <ModelVisibilityDialog
        dialog={dialog}
        selection={selection}
        setDialog={setDialog}
      />
    </>
  )
}

function ProviderPickerDialog({
  dialog,
  selection,
  setDialog,
}: {
  dialog: ProviderDialog
  selection: ModelSelection
  setDialog(dialog: ProviderDialog): void
}) {
  return (
    <ProviderSelectDialog
      open={dialog?.type === "providers"}
      selection={selection}
      onConnect={(providerId) => setDialog({ type: "connect", providerId })}
      onOpenChange={(open) =>
        setDialog(open ? { type: "providers" } : undefined)
      }
    />
  )
}

function ProviderConnectionDialog({
  dialog,
  selection,
  setDialog,
}: {
  dialog: ProviderDialog
  selection: ModelSelection
  setDialog(dialog: ProviderDialog): void
}) {
  return (
    <ConnectProviderDialog
      providerID={dialog?.type === "connect" ? dialog.providerId : undefined}
      selection={selection}
      onBack={() => setDialog({ type: "providers" })}
      onOpenChange={(open) => {
        if (!open) setDialog(undefined)
      }}
    />
  )
}

function ModelVisibilityDialog({
  dialog,
  selection,
  setDialog,
}: {
  dialog: ProviderDialog
  selection: ModelSelection
  setDialog(dialog: ProviderDialog): void
}) {
  return (
    <ManageModelsDialog
      open={dialog?.type === "models"}
      selection={selection}
      onConnectProvider={() => setDialog({ type: "providers" })}
      onOpenChange={(open) => setDialog(open ? { type: "models" } : undefined)}
    />
  )
}

function providerConnectionLabel(count: number) {
  if (count === 1) return "1 connection"
  return `${count} connections`
}
