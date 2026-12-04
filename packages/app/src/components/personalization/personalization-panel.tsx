import { PersonalizationSlider } from "@/components/personalization/personalization-slider"
import {
  SettingsGroup,
  SettingsPanel,
} from "@/pages/settings/settings-layout"
import { personalizationOrder } from "@/lib/personalization"
import { usePersonalization } from "@/lib/use-personalization"

// The settings of the account: they apply to every story and conversation.
export function PersonalizationSettingsPanel() {
  const { change, personalization, ready } = usePersonalization()

  return (
    <SettingsPanel>
      <SettingsGroup
        title="Agents"
        description="Response style, Experience and Autonomy apply everywhere. Ambition is the default for new stories and conversations; change it for one of them from its composer."
      >
        <div className="grid">
          {personalizationOrder.map((setting) => (
            <div
              key={setting}
              data-setting-id={setting}
              className="scroll-mt-4 border-b py-4 last:border-b-0"
            >
              <PersonalizationSlider
                disabled={!ready}
                setting={setting}
                value={personalization[setting]}
                onChange={(value) => void change(setting, value)}
              />
            </div>
          ))}
        </div>
      </SettingsGroup>
    </SettingsPanel>
  )
}


