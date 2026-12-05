import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { skillFilesDigest } from "@blame/agent-runtime/skill-source";
import { referenceOf, syncFilesOf } from "./skill-sync-files.ts";

const commit = "c".repeat(40);
const skill = "---\nname: art\ndescription: Draws.\n---\nDraw.\n";

/** A skill folder as an install from GitHub leaves it. */
async function installed(root: string) {
  const directory = path.join(root, "art");
  await mkdir(path.join(directory, "fonts"), { recursive: true });
  const font = Buffer.from([0, 1, 2, 3, 0]);
  await writeFile(path.join(directory, "SKILL.md"), skill);
  await writeFile(path.join(directory, "fonts", "a.ttf"), font);
  const digest = skillFilesDigest([
    { path: "SKILL.md", data: Buffer.from(skill) },
    { path: "fonts/a.ttf", data: font },
  ]);
  await writeFile(
    path.join(directory, ".blame-source.json"),
    JSON.stringify({
      source: "github:o/r/skills/art",
      commit,
      digest,
      installedAt: new Date().toISOString(),
    }),
  );
  return directory;
}

test("a GitHub skill unchanged since install goes to the account as its address", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "blame-skill-sync-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = await installed(root);
  const read = await syncFilesOf(directory);
  assert.ok(read.ok);
  assert.deepEqual(
    read.files.map((file) => file.path),
    ["SKILL.md", ".blame-source.json"],
  );
  // The same text on every computer, whenever each installed it.
  const again = await syncFilesOf(await installed(path.join(root, "other")));
  assert.ok(again.ok);
  assert.equal(again.digest, read.digest);
  assert.deepEqual(
    referenceOf({ name: "art", digest: read.digest, files: read.files }),
    { source: "o/r/skills/art", folder: "skills/art", commit },
  );
});

test("an edited GitHub skill goes as its files, and a binary one cannot", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "blame-skill-sync-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = await installed(root);
  await writeFile(path.join(directory, "SKILL.md"), `${skill}More.\n`);
  const read = await syncFilesOf(directory);
  assert.deepEqual(read, {
    ok: false,
    reason: "fonts/a.ttf is not a text file.",
  });
  await rm(path.join(directory, "fonts"), { recursive: true });
  const text = await syncFilesOf(directory);
  assert.ok(text.ok);
  assert.ok(text.files.some((file) => file.path === "SKILL.md"));
  assert.equal(
    referenceOf({ name: "art", digest: text.digest, files: text.files }),
    undefined,
  );
});

test("only a SKILL.md and a valid GitHub record make a reference", () => {
  const record = (value: object) => ({
    path: ".blame-source.json",
    content: JSON.stringify({ sync: "reference", ...value }),
  });
  const skillFile = { path: "SKILL.md", content: skill };
  const of = (files: { path: string; content: string }[]) =>
    referenceOf({ name: "art", digest: "0".repeat(64), files });
  assert.equal(
    of([skillFile, record({ source: "local:art.zip", commit, digest: "d" })]),
    undefined,
  );
  assert.equal(
    of([skillFile, record({ source: "github:o/r/../x", commit, digest: "d" })]),
    undefined,
  );
  assert.equal(
    of([
      skillFile,
      record({ source: "github:o/r", commit: "main", digest: "d" }),
    ]),
    undefined,
  );
  assert.deepEqual(
    of([skillFile, record({ source: "github:o/r", commit, digest: "d" })]),
    { source: "o/r", folder: "", commit },
  );
  // An installed skill's own record, edited skill and all, is not one.
  assert.equal(
    of([
      skillFile,
      {
        path: ".blame-source.json",
        content: JSON.stringify({ source: "github:o/r", commit, digest: "d" }),
      },
    ]),
    undefined,
  );
});
