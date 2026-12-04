import assert from "node:assert/strict";
import test from "node:test";
import type { CloudSkill } from "@blame/app";
import { skillDigest } from "./skill-folder.ts";
import { planSkillsMerge, type LocalSkill } from "./skills-cloud-sync.ts";
import { emptySkillsSettings, type SkillsSettings } from "./skills-settings.ts";

const userId = "user-1";

function files(text: string) {
  return [{ path: "SKILL.md", content: `---\nname: x\n---\n${text}\n` }];
}

function cloud(name: string, text: string): CloudSkill {
  const content = files(text);
  return { name, digest: skillDigest(content), files: content };
}

function local(
  name: string,
  text: string | undefined,
  owned = true,
): LocalSkill {
  const content = text === undefined ? undefined : files(text);
  return {
    id: name.toLowerCase(),
    name,
    directory: `/home/me/.agents/skills/${name}`,
    owned,
    ...(content ? { files: content, digest: skillDigest(content) } : {}),
  };
}

function settings(change: Partial<SkillsSettings> = {}): SkillsSettings {
  return { ...emptySkillsSettings(), ...change };
}

function agreedOn(text: string) {
  return { base: skillDigest(files(text)), userId };
}

test("the account's skills this computer lacks are installed, and nothing goes up", () => {
  const plan = planSkillsMerge({
    cloud: [cloud("review", "Review.")],
    local: [],
    settings: settings(),
    userId,
  });
  assert.deepEqual(
    plan.install.map((skill) => skill.name),
    ["review"],
  );
  assert.equal(plan.next, undefined);
  assert.equal(plan.agreed.review, skillDigest(files("Review.")));
});

test("a skill only here goes up when it syncs, and stays when it is kept on this device", () => {
  const plan = planSkillsMerge({
    cloud: [],
    local: [local("notes", "Notes."), local("mine", "Mine.", false)],
    settings: settings(),
    userId,
  });
  // Blame's folder syncs by default, Claude Code's does not.
  assert.deepEqual(
    plan.next?.map((skill) => skill.name),
    ["notes"],
  );
  const optedIn = planSkillsMerge({
    cloud: [],
    local: [local("mine", "Mine.", false)],
    settings: settings({ sync: { mine: { mode: "account" } } }),
    userId,
  });
  assert.deepEqual(
    optedIn.next?.map((skill) => skill.name),
    ["mine"],
  );
});

test("the account's version replaces this one only when this one did not change since they agreed", () => {
  const changedThere = planSkillsMerge({
    cloud: [cloud("notes", "New.")],
    local: [local("notes", "Old.")],
    settings: settings({ sync: { notes: agreedOn("Old.") } }),
    userId,
  });
  assert.equal(changedThere.overwrite.length, 1);
  assert.equal(changedThere.next, undefined);

  const changedHere = planSkillsMerge({
    cloud: [cloud("notes", "Old.")],
    local: [local("notes", "Mine.")],
    settings: settings({ sync: { notes: agreedOn("Old.") } }),
    userId,
  });
  assert.equal(changedHere.overwrite.length, 0);
  assert.equal(changedHere.next?.[0]?.digest, skillDigest(files("Mine.")));

  // Never agreed (another account, or the first sign-in here): this
  // computer's version is kept and goes up.
  const neverAgreed = planSkillsMerge({
    cloud: [cloud("notes", "Theirs.")],
    local: [local("notes", "Mine.")],
    settings: settings({
      sync: { notes: { base: skillDigest(files("Theirs.")), userId: "other" } },
    }),
    userId,
  });
  assert.equal(neverAgreed.overwrite.length, 0);
  assert.equal(neverAgreed.next?.[0]?.digest, skillDigest(files("Mine.")));
});

test("a skill removed from the account elsewhere goes only when it is Blame's and unchanged", () => {
  const unchanged = planSkillsMerge({
    cloud: [],
    local: [local("notes", "Old.")],
    settings: settings({ sync: { notes: agreedOn("Old.") } }),
    userId,
  });
  assert.equal(unchanged.remove.length, 1);
  assert.equal(unchanged.next, undefined);

  const edited = planSkillsMerge({
    cloud: [],
    local: [local("notes", "Edited.")],
    settings: settings({ sync: { notes: agreedOn("Old.") } }),
    userId,
  });
  assert.equal(edited.remove.length, 0);
  assert.equal(edited.records.notes?.mode, "device");

  const claudes = planSkillsMerge({
    cloud: [],
    local: [local("review", "Old.", false)],
    settings: settings({
      sync: { review: { mode: "account", ...agreedOn("Old.") } },
    }),
    userId,
  });
  assert.equal(claudes.remove.length, 0);
  assert.equal(claudes.records.review?.mode, "device");
});

test("removed, renamed or switched to this device: the account drops it, and it is not installed again", () => {
  const plan = planSkillsMerge({
    cloud: [cloud("gone", "Gone."), cloud("kept", "Kept.")],
    local: [local("kept", "Kept.")],
    settings: settings({ pendingDrops: ["gone"] }),
    userId,
  });
  assert.equal(plan.install.length, 0);
  assert.deepEqual(
    plan.next?.map((skill) => skill.name),
    ["kept"],
  );
  assert.deepEqual(plan.dropped, ["gone"]);
});

test("a skill too large to sync, or kept on this device, never touches the account's copy", () => {
  const plan = planSkillsMerge({
    cloud: [cloud("big", "Theirs."), cloud("private", "Theirs.")],
    local: [local("big", undefined), local("private", "Mine.")],
    settings: settings({ sync: { private: { mode: "device" } } }),
    userId,
  });
  assert.equal(plan.next, undefined);
  assert.equal(plan.overwrite.length, 0);
  assert.equal(plan.install.length, 0);
});
