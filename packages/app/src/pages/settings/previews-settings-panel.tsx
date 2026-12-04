import { PreviewSetupPolicyRow } from "./preview-setup-policy-row"
import { ReviewBuildsGroup } from "./review-builds-group"
import { SettingsGroup, SettingsPanel } from "./settings-layout"
import { StoryPreviewAutoStartRow } from "./story-preview-auto-start-row"

export function PreviewsSettingsPanel() {
  return (
    <SettingsPanel>
      <SettingsGroup
        title="Starting previews"
        description="Every project and story on this computer."
      >
        <PreviewSetupPolicyRow />
        <StoryPreviewAutoStartRow />
      </SettingsGroup>
      <ReviewBuildsGroup />
    </SettingsPanel>
  )
}
