import type { CloudSkill } from "@blame/app";
import type { SkillSyncRecord, SkillsSettings } from "./skills-settings.ts";

/**
 * One of the person's own skill folders on this computer (Blame's
 * `~/.agents/skills` or Claude Code's `~/.claude/skills`), as the sync sees
 * it: `files` and `digest` are absent when it cannot go to the account.
 */
export type LocalSkill = {
  id: string;
  name: string;
  description?: string;
  directory: string;
  /** In Blame's own folder: synced by default, removable by the sync. */
  owned: boolean;
  files?: CloudSkill["files"];
  digest?: string;
};

export type SkillsMergePlan = {
  /** The account's skills this computer does not have: written to Blame's folder. */
  install: CloudSkill[];
  /** Skills changed in the account and not here: rewritten with its files. */
  overwrite: { local: LocalSkill; cloud: CloudSkill }[];
  /** Removed from the account elsewhere, unchanged here, in Blame's folder: set aside. */
  remove: LocalSkill[];
  /** The account's next list; absent when it already holds what it should. */
  next?: CloudSkill[];
  /** Digests to record once `next` is saved (or now, when there is none). */
  agreed: Record<string, string>;
  /** Ids the account should no longer hold. */
  dropped: string[];
  /** Sync records to change now, whatever happens to `next`. */
  records: Record<string, SkillSyncRecord | null>;
};

export function syncModeOf(local: LocalSkill, record?: SkillSyncRecord) {
  return record?.mode ?? (local.owned ? "account" : "device");
}

/**
 * What to do so this computer and the account agree, never losing an edit:
 * - a skill on both sides with different files takes the account's only when
 *   it did not change here since they last agreed; otherwise this computer's
 *   goes up;
 * - a skill only in the account is installed here (one deleted by hand comes
 *   back: only Settings' Remove takes it out of the account);
 * - a skill the account no longer holds, that it did hold, is set aside if it
 *   is in Blame's folder and unchanged, and kept on this device otherwise;
 * - a skill only here that syncs goes up.
 */
export function planSkillsMerge(input: {
  cloud: readonly CloudSkill[];
  local: readonly LocalSkill[];
  settings: SkillsSettings;
  userId: string;
}): SkillsMergePlan {
  const plan: SkillsMergePlan = {
    install: [],
    overwrite: [],
    remove: [],
    agreed: {},
    dropped: [],
    records: {},
  };
  const drops = new Set(input.settings.pendingDrops);
  const next = new Map(
    input.cloud
      .filter((skill) => !drops.has(skill.name.toLowerCase()))
      .map((skill) => [skill.name.toLowerCase(), skill]),
  );
  let changed = next.size !== input.cloud.length;
  for (const id of drops) {
    if (input.cloud.some((skill) => skill.name.toLowerCase() === id))
      plan.dropped.push(id);
  }
  const locals = new Map(input.local.map((skill) => [skill.id, skill]));

  for (const [id, cloud] of next) {
    const local = locals.get(id);
    if (local) continue;
    plan.install.push(cloud);
    plan.agreed[id] = cloud.digest;
  }

  for (const local of input.local) {
    const record = input.settings.sync[local.id];
    const mode = syncModeOf(local, record);
    const cloud = next.get(local.id);
    const sameAccount = record?.userId === input.userId;
    const base = sameAccount ? record?.base : undefined;
    if (mode === "device" || !local.digest || !local.files) continue;
    if (cloud) {
      if (cloud.digest === local.digest) {
        if (base !== local.digest) plan.agreed[local.id] = local.digest;
      } else if (base === local.digest) {
        plan.overwrite.push({ local, cloud });
        plan.agreed[local.id] = cloud.digest;
      } else {
        next.set(local.id, upload(local));
        plan.agreed[local.id] = local.digest;
        changed = true;
      }
      continue;
    }
    if (base) {
      // The account held it and no longer does: removed on another device.
      if (local.owned && base === local.digest) plan.remove.push(local);
      else
        plan.records[local.id] = { ...record, mode: "device", base: undefined };
      continue;
    }
    next.set(local.id, upload(local));
    plan.agreed[local.id] = local.digest;
    changed = true;
  }
  if (changed) plan.next = [...next.values()];
  return plan;
}

function upload(local: LocalSkill): CloudSkill {
  return {
    name: local.name,
    ...(local.description ? { description: local.description } : {}),
    digest: local.digest!,
    files: local.files!,
  };
}
