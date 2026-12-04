import type { CloudSkill, SkillEntry, SkillsCloudMerge } from "@blame/app";
import { app, ipcMain, shell, type WebContents } from "electron";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { callEngineHost } from "../engine/engine-host-ipc";
import { scanEnvironment } from "../agent-import/environment.ts";
import { findSkills } from "../agent-import/skills.ts";
import {
  checkSkillDraft,
  composeSkillFile,
  freeSkillFolder,
  parseSkillFile,
  readSkillFolder,
  writeSkillFolder,
} from "./skill-folder.ts";
import {
  planSkillsMerge,
  syncModeOf,
  type LocalSkill,
} from "./skills-cloud-sync.ts";
import { changeSkillsSettings, readSkillsSettings } from "./skills-settings.ts";
import { skillsSettingsFile } from "./skills-settings-file.ts";

type Guard = { isAppWindow(sender: WebContents): boolean };

export function registerSkillsIpcHandlers(guard: Guard) {
  const handle = (
    channel: string,
    run: (...args: unknown[]) => Promise<unknown>,
  ) =>
    ipcMain.handle(channel, (event, ...args) => {
      if (!guard.isAppWindow(event.sender))
        throw new Error("Skills request was rejected");
      return run(...args);
    });

  handle("skills:list", (input) => listSkills(workspaceRootOf(input)));
  handle("skills:read", async (file) => {
    const skill = personalSkill(file);
    return parseSkillFile(
      await readFile(skill.file, "utf8"),
      path.basename(skill.directory),
    );
  });
  handle("skills:create", async (input) => {
    const draft = checkSkillDraft(input);
    const sync =
      (input as { sync?: unknown }).sync === "device" ? "device" : "account";
    await assertFreeName(draft.name);
    const directory = await freeSkillFolder(roots().blame, draft.name);
    await mkdir(directory, { recursive: true });
    const file = path.join(directory, "SKILL.md");
    await writeFile(file, composeSkillFile(draft));
    await changeSkillsSettings(skillsSettingsFile(), (settings) => {
      const id = draft.name.toLowerCase();
      settings.sync[id] = { mode: sync };
      settings.pendingDrops = settings.pendingDrops.filter(
        (name) => name !== id,
      );
    });
    return { file };
  });
  handle("skills:update", async (fileInput, input) => {
    const skill = personalSkill(fileInput);
    const draft = checkSkillDraft(input);
    const previous = await readFile(skill.file, "utf8");
    const before = parseSkillFile(previous, path.basename(skill.directory));
    const oldId = before.name.toLowerCase();
    const newId = draft.name.toLowerCase();
    if (oldId !== newId) await assertFreeName(draft.name);
    await writeFile(skill.file, composeSkillFile(draft, previous));
    if (oldId !== newId)
      await changeSkillsSettings(skillsSettingsFile(), (settings) => {
        // Renamed: the account's copy under the old name goes.
        const record = settings.sync[oldId];
        delete settings.sync[oldId];
        if (record) settings.sync[newId] = { mode: record.mode };
        if (!settings.pendingDrops.includes(oldId))
          settings.pendingDrops.push(oldId);
      });
    return { file: skill.file };
  });
  handle("skills:remove", async (fileInput) => {
    const skill = personalSkill(fileInput);
    const { name } = parseSkillFile(
      await readFile(skill.file, "utf8"),
      path.basename(skill.directory),
    );
    // To the Trash, where the person can still get it back.
    await shell.trashItem(skill.directory);
    await changeSkillsSettings(skillsSettingsFile(), (settings) => {
      const id = name.toLowerCase();
      delete settings.sync[id];
      if (!settings.pendingDrops.includes(id)) settings.pendingDrops.push(id);
      settings.disabled = settings.disabled.filter(
        (item) => item !== skill.file,
      );
    });
  });
  handle("skills:set-enabled", async (fileInput, enabled) => {
    const file = skillFile(fileInput);
    await changeSkillsSettings(skillsSettingsFile(), (settings) => {
      settings.disabled = settings.disabled.filter((item) => item !== file);
      if (enabled !== true) settings.disabled.push(file);
    });
  });
  handle("skills:set-sync", async (fileInput, modeInput) => {
    const skill = personalSkill(fileInput);
    const mode = modeInput === "device" ? "device" : "account";
    const { name } = parseSkillFile(
      await readFile(skill.file, "utf8"),
      path.basename(skill.directory),
    );
    const id = name.toLowerCase();
    await changeSkillsSettings(skillsSettingsFile(), (settings) => {
      settings.sync[id] = { ...settings.sync[id], mode };
      settings.pendingDrops = settings.pendingDrops.filter(
        (item) => item !== id,
      );
      // Kept on this device from now on: the account's copy goes.
      if (mode === "device") {
        settings.pendingDrops.push(id);
        delete settings.sync[id]!.base;
      }
    });
  });
  handle("skills:reveal", async (fileInput) => {
    shell.showItemInFolder(skillFile(fileInput));
  });
  // One merge at a time: two windows syncing at once must not both install
  // the same skill.
  let merging: Promise<unknown> = Promise.resolve();
  handle("skills:merge-cloud", (userIdInput, skillsInput) => {
    const run = () =>
      mergeCloud(userIdOf(userIdInput), cloudSkillsOf(skillsInput));
    const result = merging.then(run, run);
    merging = result.catch(() => undefined);
    return result;
  });
  handle("skills:confirm-cloud", async (userIdInput, mergeInput) => {
    const userId = userIdOf(userIdInput);
    const merge = mergeOf(mergeInput);
    await changeSkillsSettings(skillsSettingsFile(), (settings) => {
      for (const [id, digest] of Object.entries(merge.agreed))
        settings.sync[id] = { ...settings.sync[id], base: digest, userId };
      settings.pendingDrops = settings.pendingDrops.filter(
        (id) => !merge.dropped.includes(id),
      );
    });
  });
  handle("skills:detach-cloud", async (userIdInput) => {
    const userId = userIdOf(userIdInput);
    await changeSkillsSettings(skillsSettingsFile(), (settings) => {
      for (const record of Object.values(settings.sync))
        if (record.userId === userId) {
          delete record.base;
          delete record.userId;
        }
    });
  });
}

function roots() {
  const home = app.getPath("home");
  return {
    blame: path.join(home, ".agents", "skills"),
    claude: path.join(home, ".claude", "skills"),
  };
}

/** The `SKILL.md` of a folder directly in one of the person's own skill folders. */
function personalSkill(value: unknown) {
  const file = skillFile(value);
  const directory = path.dirname(file);
  const root = path.dirname(directory);
  const { blame, claude } = roots();
  if (path.basename(file) !== "SKILL.md" || (root !== blame && root !== claude))
    throw new Error("Only your own skills can be changed here");
  return { directory, file, owned: root === blame };
}

function skillFile(value: unknown) {
  if (
    typeof value !== "string" ||
    !path.isAbsolute(value) ||
    value.length > 4096
  )
    throw new Error("Invalid skill file");
  const file = path.normalize(value);
  if (path.extname(file).toLowerCase() !== ".md")
    throw new Error("Invalid skill file");
  return file;
}

function workspaceRootOf(input: unknown) {
  const root = (input as { workspaceRoot?: unknown } | undefined)
    ?.workspaceRoot;
  return typeof root === "string" && path.isAbsolute(root) ? root : undefined;
}

async function listSkills(
  workspaceRoot: string | undefined,
): Promise<SkillEntry[]> {
  const [catalog, settings] = await Promise.all([
    callEngineHost("skillsCatalog", workspaceRoot ? { workspaceRoot } : {}),
    readSkillsSettings(skillsSettingsFile()),
  ]);
  return Promise.all(
    catalog.map(async (entry): Promise<SkillEntry> => {
      const personal =
        !entry.command &&
        (entry.origin === "blame" || entry.origin === "claude");
      if (!personal) return { ...entry, editable: false };
      const folder = await readSkillFolder(path.dirname(entry.file));
      const local = {
        id: entry.name.toLowerCase(),
        owned: entry.origin === "blame",
      };
      return {
        ...entry,
        editable: true,
        sync: folder.ok
          ? syncModeOf(local as LocalSkill, settings.sync[local.id])
          : "device",
        ...(folder.ok ? {} : { syncBlocked: folder.reason }),
      };
    }),
  );
}

/** The person's own skill folders, Claude Code's first, as the engine reads them. */
async function personalSkills(): Promise<LocalSkill[]> {
  const scan = scanEnvironment(app.getPath("home"));
  const { blame, claude } = roots();
  const seen = new Set<string>();
  const result: LocalSkill[] = [];
  for (const [root, owned] of [
    [claude, false],
    [blame, true],
  ] as const) {
    for (const found of await findSkills(root, { ...scan, home: scan.home })) {
      const id = found.name.toLowerCase();
      if (seen.has(id)) continue;
      seen.add(id);
      const folder = await readSkillFolder(found.directory);
      result.push({
        id,
        name: found.name,
        ...(found.description ? { description: found.description } : {}),
        directory: found.directory,
        owned,
        ...(folder.ok ? { files: folder.files, digest: folder.digest } : {}),
      });
    }
  }
  return result;
}

async function assertFreeName(name: string) {
  const id = name.toLowerCase();
  if ((await personalSkills()).some((skill) => skill.id === id))
    throw new Error(`You already have a skill named "${name}".`);
}

async function mergeCloud(
  userId: string,
  cloud: CloudSkill[],
): Promise<SkillsCloudMerge> {
  const file = skillsSettingsFile();
  const settings = await readSkillsSettings(file);
  const plan = planSkillsMerge({
    cloud,
    local: await personalSkills(),
    settings,
    userId,
  });
  for (const skill of plan.install) {
    const directory = await freeSkillFolder(roots().blame, skill.name);
    await writeSkillFolder(directory, skill.files);
  }
  for (const { cloud: skill, local } of plan.overwrite) {
    await setAside(local.directory);
    await writeSkillFolder(local.directory, skill.files);
  }
  for (const local of plan.remove) await shell.trashItem(local.directory);
  await changeSkillsSettings(file, (current) => {
    for (const [id, record] of Object.entries(plan.records)) {
      if (record) current.sync[id] = record;
      else delete current.sync[id];
    }
    for (const local of plan.remove) delete current.sync[local.id];
  });
  return {
    ...(plan.next ? { next: plan.next } : {}),
    agreed: plan.agreed,
    dropped: plan.dropped,
  };
}

/** A copy of a folder about to be rewritten, in case the account's was wrong. */
async function setAside(directory: string) {
  const target = path.join(
    app.getPath("userData"),
    "skills-backups",
    `${path.basename(directory)}-${new Date().toISOString().replace(/[:.]/g, "-")}`,
  );
  await cp(directory, target, { recursive: true });
}

function userIdOf(value: unknown) {
  if (typeof value !== "string" || !value || value.length > 200)
    throw new Error("Invalid user");
  return value;
}

function cloudSkillsOf(value: unknown): CloudSkill[] {
  if (!Array.isArray(value) || value.length > 200)
    throw new Error("Invalid skills");
  return value.map((item) => {
    const skill = item as Partial<CloudSkill>;
    if (
      typeof skill.name !== "string" ||
      !skill.name.trim() ||
      typeof skill.digest !== "string" ||
      !/^[a-f0-9]{64}$/.test(skill.digest) ||
      !Array.isArray(skill.files) ||
      skill.files.length > 64 ||
      skill.files.some(
        (file) =>
          typeof file?.path !== "string" || typeof file?.content !== "string",
      )
    )
      throw new Error("Invalid skill");
    return {
      name: skill.name.trim(),
      ...(typeof skill.description === "string"
        ? { description: skill.description }
        : {}),
      digest: skill.digest,
      files: skill.files.map((file) => ({
        path: file.path,
        content: file.content,
      })),
    };
  });
}

function mergeOf(value: unknown): SkillsCloudMerge {
  const merge = value as Partial<SkillsCloudMerge> | undefined;
  const agreed =
    merge?.agreed && typeof merge.agreed === "object" ? merge.agreed : {};
  return {
    agreed: Object.fromEntries(
      Object.entries(agreed).filter(
        ([, digest]) =>
          typeof digest === "string" && /^[a-f0-9]{64}$/.test(digest),
      ),
    ),
    dropped: Array.isArray(merge?.dropped)
      ? merge.dropped.filter((id) => typeof id === "string")
      : [],
  };
}
