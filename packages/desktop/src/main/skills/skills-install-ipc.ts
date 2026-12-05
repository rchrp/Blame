import type { SkillInstallOrigin, SkillSourcePreview } from "@blame/app";
import { BrowserWindow, dialog, ipcMain, type WebContents } from "electron";
import path from "node:path";
import { callEngineHost } from "../engine/engine-host-ipc";
import { changeSkillsSettings } from "./skills-settings.ts";
import { skillsSettingsFile } from "./skills-settings-file.ts";
import {
  personalSkill,
  personalSkills,
  skillBackupPath,
  skillRoots,
} from "./skills-local.ts";

type Guard = { isAppWindow(sender: WebContents): boolean };

/**
 * Settings → Skills: adding a skill from the catalogue, a GitHub address or
 * a file the person picks, and bringing one from GitHub up to date. The
 * engine host reads and writes the skill; this side names the folders.
 */
export function registerSkillInstallHandlers(guard: Guard) {
  // Only files the person picked in this app's dialog are read.
  const picked = new Set<string>();
  const handle = (
    channel: string,
    run: (sender: WebContents, ...args: unknown[]) => Promise<unknown>,
  ) =>
    ipcMain.handle(channel, (event, ...args) => {
      if (!guard.isAppWindow(event.sender))
        throw new Error("Skills request was rejected");
      return run(event.sender, ...args);
    });

  handle("skills:preview", (_sender, input) =>
    callEngineHost("skillsPreview", { origin: githubOrigin(input) }),
  );
  handle("skills:pick-local", async (sender) => {
    const window = BrowserWindow.fromWebContents(sender);
    const options: Electron.OpenDialogOptions = {
      title: "Add a skill",
      buttonLabel: "Add",
      properties:
        process.platform === "darwin"
          ? ["openFile", "openDirectory"]
          : ["openFile"],
      filters: [{ name: "Skill", extensions: ["zip", "skill"] }],
    };
    const answer = window
      ? await dialog.showOpenDialog(window, options)
      : await dialog.showOpenDialog(options);
    const target = answer.filePaths[0];
    if (answer.canceled || !target) return null;
    picked.add(target);
    const preview: SkillSourcePreview = await callEngineHost("skillsPreview", {
      origin: { kind: "local", path: target },
    });
    return { origin: { kind: "local", path: target }, preview };
  });
  handle("skills:install", async (_sender, input) => {
    const { origin, folder, sync } = installInput(input, picked);
    const existing = await personalSkills();
    const installed = await callEngineHost("skillsInstall", {
      origin,
      folder,
      into: skillRoots().blame,
      taken: existing.map((skill) => skill.id),
    });
    await changeSkillsSettings(skillsSettingsFile(), (settings) => {
      const id = installed.name.toLowerCase();
      settings.sync[id] = { mode: sync };
      settings.pendingDrops = settings.pendingDrops.filter(
        (name) => name !== id,
      );
    });
    return { file: path.join(installed.directory, "SKILL.md") };
  });
  handle("skills:check-update", async (_sender, file) =>
    callEngineHost("skillsCheckUpdate", {
      directory: personalSkill(file).directory,
    }),
  );
  handle("skills:update-from-source", async (_sender, file) => {
    const { directory } = personalSkill(file);
    return callEngineHost("skillsUpdate", {
      directory,
      backup: skillBackupPath(directory),
    });
  });
}

function githubOrigin(value: unknown) {
  const input = value as { source?: unknown; commit?: unknown } | undefined;
  const source = typeof input?.source === "string" ? input.source.trim() : "";
  if (!source || source.length > 500) throw new Error("Give a GitHub address.");
  const commit =
    typeof input?.commit === "string" && /^[a-f0-9]{40}$/.test(input.commit)
      ? input.commit
      : undefined;
  return { kind: "github" as const, source, ...(commit ? { commit } : {}) };
}

function installInput(value: unknown, picked: ReadonlySet<string>) {
  const input = value as
    | { origin?: SkillInstallOrigin; folder?: unknown; sync?: unknown }
    | undefined;
  const folder = typeof input?.folder === "string" ? input.folder : "";
  if (folder.length > 1000 || folder.split("/").includes(".."))
    throw new Error("Invalid skill folder");
  const sync: "account" | "device" =
    input?.sync === "device" ? "device" : "account";
  if (input?.origin?.kind === "local") {
    const local = input.origin.path;
    if (typeof local !== "string" || !picked.has(local))
      throw new Error("Pick the skill's file again.");
    return { origin: { kind: "local" as const, path: local }, folder, sync };
  }
  return { origin: githubOrigin(input?.origin), folder, sync };
}
