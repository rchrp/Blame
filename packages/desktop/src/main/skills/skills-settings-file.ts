import { app } from "electron";
import { join } from "node:path";

/**
 * Settings → Skills' file (`skills-settings.json`), next to the MCP servers'
 * one, unless `BLAME_SKILLS_SETTINGS_PATH` names another. The engine host
 * reads its `disabled` list (it gets the path in its environment).
 */
export function skillsSettingsFile() {
  return (
    process.env.BLAME_SKILLS_SETTINGS_PATH?.trim() ||
    join(app.getPath("userData"), "skills-settings.json")
  );
}
