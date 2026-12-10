import { useTheme } from "@/components/providers/theme-provider"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { usePlatform } from "@/context/platform"
import { useKeepAwake } from "@/lib/keep-awake"
import { useSystemNotificationsEnabled } from "@/lib/system-notifications"
import { OpenProjectTargetRow } from "./open-project-target-row"
import { SettingsGroup, SettingsPanel, SettingsRow } from "./settings-layout"

type ThemeValue = "system" | "light" | "dark"

export function GeneralSettingsPanel() {
  const platform = usePlatform()
  return (
    <SettingsPanel>
      <SettingsGroup title="Appearance">
        <SettingsRow
          id="theme"
          title="Theme"
          description="Follow the system, or always use light or dark."
        >
          <ThemeSelect />
        </SettingsRow>
      </SettingsGroup>
      {platform.projectWindows ? (
        <SettingsGroup title="Windows">
          <OpenProjectTargetRow />
        </SettingsGroup>
      ) : null}
      <SettingsGroup title="Notifications">
        <SystemNotificationsRow available={!!platform.systemNotifications} />
      </SettingsGroup>
      <SettingsGroup title="Power">
        <KeepAwakeRow available={!!platform.appStatus} />
      </SettingsGroup>
    </SettingsPanel>
  )
}

function SystemNotificationsRow({ available }: { available: boolean }) {
  const [enabled, setEnabled] = useSystemNotificationsEnabled()
  return (
    <SettingsRow
      id="system-notifications"
      title="System notifications"
      description={
        available
          ? "Alert me when an agent needs attention or finishes a response."
          : "Available in the Blame desktop app."
      }
    >
      <Switch
        aria-label="Toggle system notifications"
        checked={available && enabled}
        disabled={!available}
        onCheckedChange={setEnabled}
      />
    </SettingsRow>
  )
}

function KeepAwakeRow({ available }: { available: boolean }) {
  const [enabled, setEnabled] = useKeepAwake()
  return (
    <SettingsRow
      id="keep-awake"
      title="Keep computer awake"
      description={
        available
          ? "While agents work, the computer does not go to sleep. The screen can still turn off."
          : "Available in the Blame desktop app."
      }
    >
      <Switch
        aria-label="Keep the computer awake while agents work"
        checked={available && enabled}
        disabled={!available}
        onCheckedChange={setEnabled}
      />
    </SettingsRow>
  )
}

function ThemeSelect() {
  const theme = useTheme()
  return (
    <Select
      value={theme.theme}
      onValueChange={(value) => theme.setTheme(themeValue(value))}
    >
      <SelectTrigger aria-label="Theme" className="w-32">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="system">System</SelectItem>
        <SelectItem value="light">Light</SelectItem>
        <SelectItem value="dark">Dark</SelectItem>
      </SelectContent>
    </Select>
  )
}

function themeValue(value: string): ThemeValue {
  if (value === "light" || value === "dark") return value
  return "system"
}
