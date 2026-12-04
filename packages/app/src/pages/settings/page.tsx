import * as React from "react"
import { Settings2Icon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Dialog, DialogContent } from "@/components/ui/dialog"
import { TooltipProvider } from "@/components/ui/tooltip"
import { ModelProviderScope } from "@/components/model/model-selection"
import { PersonalizationSettingsPanel } from "@/components/personalization/personalization-panel"
import { AccountSettingsPanel } from "./account-settings-panel"
import { GeneralSettingsPanel } from "./general-settings-panel"
import { GithubSettingsPanel } from "./github-settings-panel"
import { McpSettingsPanel } from "./mcp-settings-panel"
import { ModelsSettingsPanel } from "./models-settings-panel"
import { PreviewsSettingsPanel } from "./previews-settings-panel"
import { RuntimeSettingsPanel } from "./runtime-settings-group"
import { ServersSettingsPanel } from "./servers-panel"
import { SkillsSettingsPanel } from "./skills-settings-panel"
import { UpdatesSettingsPanel } from "./updates-settings-panel"
import { VoiceSettingsPanel } from "./voice-settings-panel"
import { settingsSection } from "./settings-catalog"
import { SettingsSidebar } from "./settings-sidebar"
import { useSettingsAnchor } from "./use-settings-anchor"
import {
  clearRequestedSettingsSection,
  requestedSettingsItem,
  requestedSettingsSection,
  type SettingsItemId,
  type SettingsSectionId,
} from "./settings-section"

export function SettingsDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="h-[min(48rem,90vh)] overflow-hidden p-0 sm:max-w-5xl">
        <TooltipProvider>
          <SettingsContent />
        </TooltipProvider>
      </DialogContent>
    </Dialog>
  )
}

export function SettingsDialogButton({
  className,
  onClick,
}: {
  className?: string
  onClick(): void
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-label="Open settings"
      className={className}
      onClick={onClick}
    >
      <Settings2Icon />
      Settings
    </Button>
  )
}

type Location = { item?: SettingsItemId; section: SettingsSectionId }

function SettingsContent() {
  const [location, setLocation] = React.useState<Location>(() => ({
    item: requestedSettingsItem(),
    section: requestedSettingsSection() ?? "general",
  }))
  React.useEffect(() => clearRequestedSettingsSection(), [])
  const scroller = React.useRef<HTMLDivElement>(null)
  useSettingsAnchor(scroller, location.section, location.item)
  const section = settingsSection(location.section)

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col md:flex-row">
      <SettingsSidebar
        activeSection={location.section}
        onNavigate={(section, item) => setLocation({ item, section })}
      />
      <main className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="px-5 pt-6 pb-1 md:px-8">
          <h2 className="font-heading text-xl font-semibold tracking-normal">
            {section.title}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {section.description}
          </p>
        </header>
        <div
          ref={scroller}
          className="min-h-0 flex-1 overflow-y-auto px-5 pb-8 md:px-8"
        >
          <SettingsSectionContent
            key={location.section}
            section={location.section}
          />
        </div>
      </main>
    </div>
  )
}

function SettingsSectionContent({ section }: { section: SettingsSectionId }) {
  switch (section) {
    case "general":
      return <GeneralSettingsPanel />
    case "account":
      return <AccountSettingsPanel />
    case "models":
      return (
        <ModelProviderScope>
          <ModelsSettingsPanel />
        </ModelProviderScope>
      )
    case "personalization":
      return <PersonalizationSettingsPanel />
    case "voice":
      return (
        <ModelProviderScope>
          <VoiceSettingsPanel />
        </ModelProviderScope>
      )
    case "mcp":
      return <McpSettingsPanel />
    case "skills":
      return <SkillsSettingsPanel />
    case "previews":
      return <PreviewsSettingsPanel />
    case "github":
      return <GithubSettingsPanel />
    case "runtime":
      return <RuntimeSettingsPanel />
    case "servers":
      return <ServersSettingsPanel />
    case "updates":
      return <UpdatesSettingsPanel />
  }
}
