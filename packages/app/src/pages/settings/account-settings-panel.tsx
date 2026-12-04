import { LogOutIcon } from "lucide-react"

import { navigate } from "@/components/navigation/navigation"
import { Button } from "@/components/ui/button"
import { useCloudAuth } from "@/context/cloud-auth"
import { AccountPrivacyPanel } from "./account-privacy-panel"
import { LocalAccountPanel } from "./local-account-panel"
import { SettingsGroup, SettingsPanel, SettingsRow } from "./settings-layout"

export function AccountSettingsPanel() {
  const auth = useCloudAuth()
  if (auth.mode === "local" || auth.status !== "authenticated")
    return <LocalAccountPanel />
  const user = auth.user
  const licensed = Boolean(auth.license?.licensed)

  return (
    <SettingsPanel>
      <SettingsGroup title="Profile">
        <SettingsRow
          id="session"
          title={
            <span className="flex items-center gap-3">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted text-sm font-semibold uppercase">
                {initials(user?.fullName || user?.email)}
              </span>
              <span className="min-w-0">
                <span className="block truncate">
                  {user?.fullName || user?.email || "Signed in"}
                </span>
                {user?.fullName && user.email ? (
                  <span className="block truncate font-normal text-muted-foreground">
                    {user.email}
                  </span>
                ) : null}
              </span>
            </span>
          }
        >
          <Button
            type="button"
            variant="outline"
            onClick={() => void auth.logout()}
          >
            <LogOutIcon />
            Log out
          </Button>
        </SettingsRow>
      </SettingsGroup>
      <SettingsGroup
        title="Plan"
        description="Local development and your own AI providers work without a subscription."
      >
        <SettingsRow
          id="plan"
          title={licensed ? "Blame Cloud" : "Free"}
          description={
            licensed
              ? "Cloud Sandboxes, cloud voice transcription and hosted uploads are on."
              : "Blame Cloud adds Cloud Sandboxes, cloud voice transcription and hosted uploads."
          }
        >
          <Button variant="outline" onClick={() => navigate("/premium")}>
            {licensed ? "Manage plan" : "See Blame Cloud"}
          </Button>
        </SettingsRow>
      </SettingsGroup>
      <AccountPrivacyPanel />
    </SettingsPanel>
  )
}

function initials(name: string | undefined) {
  if (!name) return "?"
  const words = name.split(/[\s@._-]+/).filter(Boolean)
  return (words[0]?.[0] ?? "?") + (words[1]?.[0] ?? "")
}
