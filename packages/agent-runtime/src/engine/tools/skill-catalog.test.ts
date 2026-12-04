import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { skillCatalog } from "./skill-catalog.js";
import { conversationSkills, pickerSkills } from "./skills.js";

async function skill(folder: string, name: string, body = "Do it.") {
  await mkdir(folder, { recursive: true });
  await writeFile(
    join(folder, "SKILL.md"),
    `---\nname: ${name}\ndescription: ${name} things\n---\n${body}\n`,
  );
  return join(folder, "SKILL.md");
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "skill-catalog-"));
  const home = join(root, "home");
  const project = join(root, "project");
  const own = await skill(join(home, ".agents", "skills", "notes"), "notes");
  const claude = await skill(
    join(home, ".claude", "skills", "review"),
    "review",
  );
  await mkdir(join(home, ".claude", "commands"), { recursive: true });
  await writeFile(join(home, ".claude", "commands", "ship.md"), "Ship it.\n");
  const shared = await skill(
    join(project, ".claude", "skills", "deploy"),
    "deploy",
  );
  const settings = join(root, "skills-settings.json");
  return { claude, home, own, project, root, settings, shared };
}

test("the catalog says where each skill lives, with or without a project", async () => {
  const paths = await fixture();
  try {
    const withProject = await skillCatalog({
      home: paths.home,
      workspaceRoot: paths.project,
    });
    const origin = (name: string) =>
      withProject.find((entry) => entry.name === name)?.origin;
    assert.equal(origin("notes"), "blame");
    assert.equal(origin("review"), "claude");
    assert.equal(origin("ship"), "claude");
    assert.equal(origin("deploy"), "project");
    assert.equal(origin("blame-help"), "built-in");
    assert.equal(
      withProject.find((entry) => entry.name === "ship")?.command,
      true,
    );

    const alone = await skillCatalog({ home: paths.home });
    assert.equal(
      alone.some((entry) => entry.name === "deploy"),
      false,
    );
    assert.ok(alone.some((entry) => entry.name === "notes"));
  } finally {
    await rm(paths.root, { recursive: true, force: true });
  }
});

test("a skill Settings turns off is marked, left out of the picker and the prompt", async () => {
  const paths = await fixture();
  const previous = process.env.BLAME_SKILLS_SETTINGS_PATH;
  process.env.BLAME_SKILLS_SETTINGS_PATH = paths.settings;
  try {
    await writeFile(
      paths.settings,
      JSON.stringify({ disabled: [paths.claude] }),
    );
    const catalog = await skillCatalog({ home: paths.home });
    assert.equal(
      catalog.find((entry) => entry.name === "review")?.disabled,
      "settings",
    );
    assert.equal(
      catalog.find((entry) => entry.name === "notes")?.disabled,
      undefined,
    );

    const picker = await pickerSkills({
      home: paths.home,
      workspaceRoot: paths.project,
    });
    assert.equal(
      picker.some((entry) => entry.name === "review"),
      false,
    );
    const conversation = await conversationSkills(
      { home: paths.home, workspaceRoot: paths.project },
      [],
    );
    assert.doesNotMatch(conversation.prompt, /review things/);
    assert.match(conversation.prompt, /notes things/);

    // An unreadable settings file turns nothing off.
    await writeFile(paths.settings, "{");
    const again = await skillCatalog({ home: paths.home });
    assert.equal(
      again.find((entry) => entry.name === "review")?.disabled,
      undefined,
    );
  } finally {
    if (previous === undefined) delete process.env.BLAME_SKILLS_SETTINGS_PATH;
    else process.env.BLAME_SKILLS_SETTINGS_PATH = previous;
    await rm(paths.root, { recursive: true, force: true });
  }
});
