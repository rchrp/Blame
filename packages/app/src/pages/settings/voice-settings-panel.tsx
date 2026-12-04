import { useModelSelection } from "@/components/model/model-selection"
import { MicrophoneInputRow } from "./microphone-input-row"
import { SettingsGroup, SettingsPanel } from "./settings-layout"
import { SpeechOwnKeyGroup } from "./speech-own-key-group"

export function VoiceSettingsPanel() {
  const selection = useModelSelection({ role: "agent" })
  return (
    <SettingsPanel>
      <SettingsGroup
        title="Dictation"
        description="Dictate with the microphone button of any composer."
      >
        <MicrophoneInputRow />
      </SettingsGroup>
      <SpeechOwnKeyGroup
        openRouterConnected={selection.credentials.some(
          (credential) =>
            credential.providerId === "openrouter" &&
            credential.authMethod !== "oauth"
        )}
      />
    </SettingsPanel>
  )
}
