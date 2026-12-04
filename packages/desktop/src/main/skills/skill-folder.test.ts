import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  composeSkillFile,
  freeSkillFolder,
  parseSkillFile,
  readSkillFolder,
  safeSkillPath,
  skillDigest,
  skillFolderName,
  writeSkillFolder,
} from "./skill-folder.ts";

test("a new SKILL.md holds the name, the description and the instructions", () => {
  const text = composeSkillFile({
    name: "Code review",
    description: "Use when: reviewing a diff",
    instructions: "Read the diff.\n",
  });
  assert.equal(
    text,
    '---\nname: Code review\ndescription: "Use when: reviewing a diff"\n---\n\nRead the diff.\n',
  );
  assert.deepEqual(parseSkillFile(text, "folder"), {
    name: "Code review",
    description: "Use when: reviewing a diff",
    instructions: "Read the diff.",
  });
});

test("an edit keeps the front matter's other keys", () => {
  const previous =
    "---\nname: ship\nargument-hint: [version]\ndisable-model-invocation: true\n---\nOld.\n";
  const text = composeSkillFile(
    { name: "release", description: "", instructions: "New." },
    previous,
  );
  assert.match(
    text,
    /^---\nname: release\nargument-hint: \[version\]\ndisable-model-invocation: true\n---\n\nNew\.\n$/,
  );
});

test("a file without front matter is read with its folder's name", () => {
  assert.deepEqual(parseSkillFile("Just do it.", "notes"), {
    name: "notes",
    description: "",
    instructions: "Just do it.",
  });
});

test("folder names are plain, and a taken one gets a number", async () => {
  assert.equal(skillFolderName("Révision de code!"), "revision-de-code");
  assert.equal(skillFolderName("///"), "skill");
  const root = await mkdtemp(path.join(tmpdir(), "skill-folder-"));
  try {
    await mkdir(path.join(root, "notes"));
    assert.equal(
      await freeSkillFolder(root, "Notes"),
      path.join(root, "notes-2"),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a folder goes to the account as text files, or says why it cannot", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "skill-folder-"));
  try {
    const skill = path.join(root, "notes");
    await mkdir(path.join(skill, "reference"), { recursive: true });
    await writeFile(
      path.join(skill, "SKILL.md"),
      "---\nname: notes\n---\nHi.\n",
    );
    await writeFile(path.join(skill, "reference", "a.md"), "A");
    const read = await readSkillFolder(skill);
    assert.ok(read.ok);
    assert.deepEqual(
      read.files.map((file) => file.path),
      ["reference/a.md", "SKILL.md"],
    );
    assert.equal(read.digest, skillDigest([...read.files].reverse()));

    await writeFile(
      path.join(skill, "image.png"),
      Buffer.from([137, 80, 0, 1]),
    );
    const binary = await readSkillFolder(skill);
    assert.equal(binary.ok, false);

    await rm(path.join(skill, "image.png"));
    await symlink("/etc/hosts", path.join(skill, "link"));
    assert.equal((await readSkillFolder(skill)).ok, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the account's files replace a folder whole, and never leave it", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "skill-folder-"));
  try {
    const skill = path.join(root, "notes");
    await mkdir(skill);
    await writeFile(path.join(skill, "old.md"), "old");
    await writeSkillFolder(skill, [
      { path: "SKILL.md", content: "new" },
      { path: "docs/a.md", content: "a" },
    ]);
    assert.equal(await readFile(path.join(skill, "SKILL.md"), "utf8"), "new");
    assert.equal(await readFile(path.join(skill, "docs", "a.md"), "utf8"), "a");
    await assert.rejects(readFile(path.join(skill, "old.md")));

    for (const bad of ["../x.md", "/etc/x", "a/../../x", "C:/x", ""])
      assert.throws(() => safeSkillPath(bad));
    await assert.rejects(
      writeSkillFolder(skill, [{ path: "../escape.md", content: "x" }]),
    );
    // The failed write left the folder as it was.
    assert.equal(await readFile(path.join(skill, "SKILL.md"), "utf8"), "new");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
