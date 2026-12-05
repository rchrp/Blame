import {
  ArrowLeftIcon,
  LoaderCircleIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react"
import * as React from "react"
import type {
  BlameProvider as Provider,
  CredentialStorage,
  ProviderCredentialSummary,
} from "@blame/agent-runtime"

import type { LocalServer } from "@blame/agent-runtime/engine-protocol"

import { ClaudeCodeConnectContent } from "@/components/model/claude-code-connect"
import { defaultConnectionLabel } from "@/components/model/connection-label"
import {
  contextHints,
  isLocalBaseUrl,
  localServerName,
} from "@/components/model/local-server-hints"
import {
  ContextHints,
  LocalServersFound,
} from "@/components/model/local-servers-found"
import { ProviderMark } from "@/components/model/model-selector"
import type { ModelSelection } from "@/components/model/model-selection"
import { groupProviders } from "@/components/model/provider-groups"
import { ProviderAccessBadge } from "@/components/model/provider-access-badge"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { SyncBadge, SyncChoice } from "@/components/sync-choice"
import {
  defaultStorage,
  movesTo,
  noKeychainNotice,
  storageCopy,
  storageToSend,
} from "@/components/model/provider-storage"
import { useCloudAuth } from "@/context/cloud-auth"

const openAICompatibleProviderID = "openai-compatible"
const claudeCodeProviderID = "claude-code"

export function ProviderSelectDialog({
  onCloseAutoFocus,
  onConnect,
  onOpenChange,
  open,
  selection,
}: {
  onCloseAutoFocus?: (event: Event) => void
  onConnect: (providerID: string) => void
  onOpenChange: (open: boolean) => void
  open: boolean
  selection: ModelSelection
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[80vh] overflow-hidden p-0 sm:max-w-lg"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeader className="px-4 pt-4">
          <DialogTitle>Connect provider</DialogTitle>
          <DialogDescription>
            Choose a provider and connect it to Blame.
          </DialogDescription>
        </DialogHeader>
        <Command className="min-h-0">
          <CommandInput placeholder="Search providers" />
          <CommandList className="max-h-[24rem] overscroll-contain">
            <CommandEmpty>No providers found</CommandEmpty>
            {groupProviders(selection.allProviders).map((group) => (
              <CommandGroup key={group.id} heading={group.name}>
                {group.providers.map((provider) => (
                  <CommandItem
                    key={provider.id}
                    value={`${provider.name} ${provider.id}`}
                    onSelect={() => onConnect(provider.id)}
                  >
                    <ProviderMark provider={provider} />
                    <span className="min-w-0 flex-1 truncate">
                      {provider.name}
                    </span>
                    {selection.connectedProviderIDs.has(provider.id) ? (
                      <Badge variant="secondary">Connected</Badge>
                    ) : null}
                    <ProviderAccessBadge providerID={provider.id} />
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  )
}

export function ConnectProviderDialog({
  onBack,
  onCloseAutoFocus,
  onOpenChange,
  providerID,
  selection,
}: {
  onBack: () => void
  onCloseAutoFocus?: (event: Event) => void
  onOpenChange: (open: boolean) => void
  providerID: string | undefined
  selection: ModelSelection
}) {
  const provider = selection.allProviders.find((item) => item.id === providerID)
  const credentials = selection.credentials.filter(
    (item) => item.providerId === providerID
  )

  if (!provider) return null

  return (
    <Dialog open={!!providerID} onOpenChange={onOpenChange}>
      <DialogContent
        className="sm:max-w-lg"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <ProviderConnectionsContent
          provider={provider}
          credentials={credentials}
          selection={selection}
          onBack={onBack}
          onDone={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  )
}

function ProviderConnectionsContent({
  credentials,
  onBack,
  onDone,
  provider,
  selection,
}: {
  credentials: ProviderCredentialSummary[]
  onBack: () => void
  onDone: () => void
  provider: Provider
  selection: ModelSelection
}) {
  const accountMode = useCloudAuth().mode === "account"
  const [editingCredential, setEditingCredential] = React.useState<
    ProviderCredentialSummary | undefined
  >()
  const [adding, setAdding] = React.useState(credentials.length === 0)

  if ((adding || editingCredential) && provider.id === claudeCodeProviderID) {
    return (
      <ClaudeCodeConnectContent
        provider={provider}
        credential={editingCredential}
        selection={selection}
        onBack={() => {
          setAdding(false)
          setEditingCredential(undefined)
        }}
        onDone={onDone}
      />
    )
  }

  if (adding || editingCredential) {
    return (
      <ConnectProviderContent
        provider={provider}
        credential={editingCredential}
        selection={selection}
        onBack={() => {
          setAdding(false)
          setEditingCredential(undefined)
        }}
        onDone={onDone}
      />
    )
  }

  return (
    <>
      <DialogHeader>
        <div className="flex items-center gap-3 pr-8">
          <Button size="icon-sm" variant="ghost" onClick={onBack}>
            <ArrowLeftIcon />
            <span className="sr-only">Back</span>
          </Button>
          <ProviderMark provider={provider} />
          <div className="grid gap-1">
            <DialogTitle>{provider.name} connections</DialogTitle>
            <DialogDescription>
              Manage the accounts and API keys connected to this provider.
            </DialogDescription>
          </div>
        </div>
      </DialogHeader>
      <div className="grid gap-3">
        {credentials.map((credential) => (
          <button
            key={credential.id}
            type="button"
            className="flex items-center gap-3 rounded-md border p-3 text-left hover:bg-accent"
            onClick={() => setEditingCredential(credential)}
          >
            <ProviderMark provider={provider} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">
                {connectionLabel(credential)}
              </span>
              <span className="block truncate text-xs text-muted-foreground">
                {connectionDescription(credential)}
              </span>
            </span>
            {accountMode && credential.authMethod !== "local-cli" ? (
              <SyncBadge
                mode={credential.storage === "device" ? "device" : "account"}
              />
            ) : null}
          </button>
        ))}
      </div>
      <div className="flex justify-end">
        <Button type="button" onClick={() => setAdding(true)}>
          <PlusIcon />
          Add connection
        </Button>
      </div>
    </>
  )
}

function ConnectProviderContent({
  credential,
  onBack,
  onDone,
  provider,
  selection,
}: {
  credential?: ProviderCredentialSummary
  onBack: () => void
  onDone: () => void
  provider: Provider
  selection: ModelSelection
}) {
  const [apiKey, setApiKey] = React.useState("")
  // Untouched, the name follows the provider's connections ("OpenAI 2"
  // once "OpenAI 1" exists); typing replaces it.
  const [labelInput, setLabel] = React.useState<string>()
  const label =
    labelInput ??
    connectionInitialLabel(credential, provider, selection.credentials)
  const [baseUrl, setBaseUrl] = React.useState(credential?.baseUrl ?? "")
  const [modelInput, setModelInput] = React.useState("")
  const [modelIds, setModelIds] = React.useState(
    openAICompatibleModelIds(credential)
  )
  const [error, setError] = React.useState<string>()
  const [deleting, setDeleting] = React.useState(false)
  const [saving, setSaving] = React.useState(false)
  const [oauthLoading, setOauthLoading] = React.useState(false)
  const oauth = provider.capabilities?.includes("oauth")
  const openAICompatible = provider.id === openAICompatibleProviderID
  const showBaseUrl = openAICompatible
  const accountMode = useCloudAuth().mode === "account"
  const providerClient = selection.providers
  const [keychain, setKeychain] = React.useState<boolean>()
  const [storageChoice, setStorageChoice] = React.useState<CredentialStorage>()
  React.useEffect(() => {
    if (!accountMode || !providerClient) return
    void providerClient
      .credentialStorage()
      .then((status) => setKeychain(status.device))
      .catch(() => setKeychain(false))
  }, [accountMode, providerClient])
  const storage: CredentialStorage =
    storageChoice ??
    defaultStorage({
      accountMode,
      keychain,
      existing: credential ? (credential.storage ?? "account") : undefined,
    })
  const moved =
    Boolean(credential) && movesTo(credential?.storage, storage, accountMode)
  const sendStorage = storageToSend(storage, accountMode)
  const copy = storageCopy(oauth ? "sign-in" : "key")
  // llama.cpp, Ollama or LM Studio on this computer: one click fills the
  // form, and a server rarely asks for a key.
  const [localServers, setLocalServers] = React.useState<LocalServer[]>([])
  const [usedServer, setUsedServer] = React.useState<LocalServer>()
  React.useEffect(() => {
    if (!openAICompatible || credential || !providerClient) return
    void providerClient
      .detectLocalServers()
      .then(setLocalServers)
      .catch(() => setLocalServers([]))
  }, [openAICompatible, credential, providerClient])
  const keyOptional = openAICompatible && !credential && isLocalBaseUrl(baseUrl)
  const keyMissing = !apiKey.trim() && !keyOptional
  const hints =
    usedServer && usedServer.baseUrl === baseUrl.trim()
      ? contextHints(usedServer, modelIds)
      : []

  return (
    <>
      <DialogHeader>
        <div className="flex items-center gap-3 pr-8">
          <Button size="icon-sm" variant="ghost" onClick={onBack}>
            <ArrowLeftIcon />
            <span className="sr-only">Back</span>
          </Button>
          <ProviderMark provider={provider} />
          <div className="grid gap-1">
            <DialogTitle>
              {credential ? "Edit" : "Connect"} {provider.name}
            </DialogTitle>
            <DialogDescription>
              {credential
                ? "Update or remove this provider connection."
                : openAICompatible
                  ? "Connect a server that speaks the OpenAI API, on this computer or online."
                  : "Add an API key for this provider."}
            </DialogDescription>
          </div>
        </div>
      </DialogHeader>
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault()
          if (credential && moved && !apiKey.trim()) {
            // Only the place changes: the key itself moves, nobody retypes it.
            setError(undefined)
            setSaving(true)
            void selection.providers
              ?.moveCredential({
                id: credential.id,
                providerId: credential.providerId,
                label: credential.label,
                to: storage,
              })
              .then(() => selection.refreshProviders())
              .then(onDone)
              .catch((error) =>
                setError(
                  error instanceof Error
                    ? error.message
                    : "Unable to move this connection"
                )
              )
              .finally(() => setSaving(false))
            return
          }
          if (oauth) {
            return
          }
          if (!label.trim()) {
            setError("Connection name is required")
            return
          }
          if (keyMissing) {
            setError("API key is required")
            return
          }
          if (openAICompatible && !modelIds.length) {
            setError("At least one model ID is required")
            return
          }
          if (
            accountMode &&
            selection.credentials.some(
              (item) =>
                item.providerId === provider.id &&
                item.label === label.trim() &&
                item.id !== credential?.id &&
                (item.storage ?? "account") !== storage
            )
          ) {
            setError(
              `A “${label.trim()}” connection already exists for ${provider.name} in the other place. Choose another name.`
            )
            return
          }
          setError(undefined)
          setSaving(true)
          void selection.providers
            ?.saveCredential({
              providerId: provider.id,
              label: label.trim(),
              // A local server without a key takes any.
              apiKey: apiKey.trim() ? apiKey : "local",
              baseUrl: showBaseUrl ? baseUrl.trim() || null : null,
              modelIds: openAICompatible ? modelIds : undefined,
              storage: sendStorage,
            })
            // A new key in the other place: the old copy goes with it.
            .then(() =>
              credential && moved
                ? selection.providers?.deleteCredential(credential.id)
                : undefined
            )
            .then(() => selection.refreshProviders())
            .then(onDone)
            .catch((error) =>
              setError(
                error instanceof Error
                  ? error.message
                  : "Unable to save API key"
              )
            )
            .finally(() => setSaving(false))
        }}
      >
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
        <LocalServersFound
          servers={localServers}
          onUse={(server) => {
            setUsedServer(server)
            setBaseUrl(server.baseUrl)
            setModelIds(server.models.map((model) => model.id))
            if (labelInput === undefined) setLabel(localServerName(server.kind))
          }}
        />
        <div className="grid gap-2">
          <label className="text-sm font-medium" htmlFor="provider-label">
            Connection name
          </label>
          <Input
            id="provider-label"
            value={label}
            disabled={!!credential}
            placeholder="Work"
            onChange={(event) => setLabel(event.currentTarget.value)}
          />
        </div>
        {oauth ? (
          <Button
            type="button"
            disabled={oauthLoading || !selection.providers || !label.trim()}
            onClick={() => {
              setError(undefined)
              setOauthLoading(true)
              void selection.providers
                ?.signInChatGpt(label.trim(), sendStorage)
                .then(() =>
                  credential && moved
                    ? selection.providers?.deleteCredential(credential.id)
                    : undefined
                )
                .then(() => selection.refreshProviders())
                .then(onDone)
                .catch((error) =>
                  setError(
                    error instanceof Error
                      ? error.message
                      : "Unable to connect OAuth provider"
                  )
                )
                .finally(() => setOauthLoading(false))
            }}
          >
            {oauthLoading ? (
              <LoaderCircleIcon className="animate-spin" />
            ) : null}
            Continue with OAuth
          </Button>
        ) : (
          <div className="grid gap-2">
            <label className="text-sm font-medium" htmlFor="provider-api-key">
              {provider.name} API key
              {keyOptional ? (
                <span className="font-normal text-muted-foreground">
                  {" "}
                  (optional)
                </span>
              ) : null}
            </label>
            <Input
              id="provider-api-key"
              type="password"
              autoComplete="off"
              value={apiKey}
              placeholder={
                keyOptional
                  ? "Only if the server asks for one"
                  : "Enter API key"
              }
              onChange={(event) => setApiKey(event.currentTarget.value)}
            />
          </div>
        )}
        {showBaseUrl ? (
          <div className="grid gap-2">
            <label className="text-sm font-medium" htmlFor="provider-base-url">
              Base URL
            </label>
            <Input
              id="provider-base-url"
              value={baseUrl}
              placeholder="https://provider.example/v1"
              onChange={(event) => setBaseUrl(event.currentTarget.value)}
            />
          </div>
        ) : null}
        {openAICompatible ? (
          <div className="grid gap-2">
            <label className="text-sm font-medium" htmlFor="provider-model-id">
              Model IDs
            </label>
            <div className="flex flex-wrap gap-1 rounded-md border p-2">
              {modelIds.map((modelId) => (
                <button
                  key={modelId}
                  type="button"
                  className="rounded-md bg-muted px-2 py-1 text-xs"
                  onClick={() =>
                    setModelIds((current) =>
                      current.filter((item) => item !== modelId)
                    )
                  }
                >
                  {modelId} x
                </button>
              ))}
              <Input
                id="provider-model-id"
                value={modelInput}
                className="h-7 min-w-32 flex-1 border-0 px-1 shadow-none focus-visible:ring-0"
                placeholder="model-id"
                onChange={(event) => setModelInput(event.currentTarget.value)}
                onBlur={() => {
                  setModelIds((current) => addModelId(current, modelInput))
                  setModelInput("")
                }}
                onKeyDown={(event) => {
                  if (event.key !== "Enter") return
                  event.preventDefault()
                  setModelIds((current) => addModelId(current, modelInput))
                  setModelInput("")
                }}
              />
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                disabled={!modelInput.trim()}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  setModelIds((current) => addModelId(current, modelInput))
                  setModelInput("")
                }}
              >
                <PlusIcon />
                <span className="sr-only">Add model ID</span>
              </Button>
            </div>
          </div>
        ) : null}
        <ContextHints hints={hints} />
        {accountMode && keychain !== undefined ? (
          <SyncChoice
            label={
              oauth ? "Where to keep this sign-in" : "Where to keep this key"
            }
            accountLabel={copy.accountLabel}
            accountHint={copy.accountHint}
            deviceLabel={copy.deviceLabel}
            deviceHint={keychain ? copy.deviceHint : noKeychainNotice}
            deviceDisabled={!keychain}
            value={keychain ? storage : "account"}
            onChange={setStorageChoice}
          />
        ) : null}
        {moved ? (
          <p className="text-xs text-muted-foreground">
            Saving moves this connection to{" "}
            {storage === "device" ? "this device" : "your Blame account"}.
          </p>
        ) : null}
        <div className="flex items-center justify-between gap-2">
          {credential ? (
            <Button
              type="button"
              variant="destructive"
              disabled={deleting || saving || !selection.providers}
              onClick={() => {
                setDeleting(true)
                setError(undefined)
                void selection.providers
                  ?.deleteCredential(credential.id)
                  .then(() => selection.refreshProviders())
                  .then(onDone)
                  .catch((error) =>
                    setError(
                      error instanceof Error
                        ? error.message
                        : "Unable to delete API key"
                    )
                  )
                  .finally(() => setDeleting(false))
              }}
            >
              {deleting ? (
                <LoaderCircleIcon className="animate-spin" />
              ) : (
                <Trash2Icon />
              )}
              Delete
            </Button>
          ) : (
            <span />
          )}
          <Button
            type="submit"
            disabled={
              saving ||
              !selection.providers ||
              !label.trim() ||
              (moved && !apiKey.trim()
                ? false
                : oauth || keyMissing || (openAICompatible && !modelIds.length))
            }
          >
            {saving ? <LoaderCircleIcon className="animate-spin" /> : null}
            {credential
              ? moved && !apiKey.trim()
                ? "Move"
                : "Save"
              : "Continue"}
          </Button>
        </div>
      </form>
    </>
  )
}

function connectionInitialLabel(
  credential: ProviderCredentialSummary | undefined,
  provider: Provider,
  credentials: ProviderCredentialSummary[]
) {
  if (credential) return credential.label
  return defaultConnectionLabel(
    provider.name,
    credentials
      .filter((item) => item.providerId === provider.id)
      .map((item) => item.label)
  )
}

function openAICompatibleModelIds(
  credential: ProviderCredentialSummary | undefined
) {
  if (credential?.providerId !== openAICompatibleProviderID) return []
  if (credential.modelIds?.length) return credential.modelIds
  return credential.label === "default" ? [] : [credential.label]
}

function addModelId(modelIds: string[], input: string) {
  const modelId = input.trim()
  if (!modelId || modelIds.includes(modelId)) return modelIds
  return [...modelIds, modelId]
}

function connectionLabel(credential: ProviderCredentialSummary) {
  if (credential.label !== "default") return credential.label
  return credential.accountId ?? "Default"
}

function connectionDescription(credential: ProviderCredentialSummary) {
  if (
    credential.providerId === openAICompatibleProviderID &&
    credential.modelIds?.length
  ) {
    return credential.modelIds.join(", ")
  }
  if (credential.baseUrl) return credential.baseUrl
  if (credential.authMethod === "local-cli")
    return "Claude Code on this computer"
  if (credential.authMethod === "oauth") return "OAuth account"
  // Only the end of a key kept on this device is shown, to recognise it.
  return credential.lastFour
    ? `API key ending in ${credential.lastFour}`
    : "API key"
}
