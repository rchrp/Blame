import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { deflateRawSync, gzipSync } from "node:zlib";
import {
  checkSkillUpdate,
  installSkill,
  previewSkills,
  updateSkill,
} from "./skill-settings-install.js";
import { readSkillSource, skillFolderDigest } from "./skill-source.js";
import { readZip } from "./skill-zip.js";

const skillText = (name: string, body = "Do the thing.") =>
  `---\nname: ${name}\ndescription: Does the thing for ${name}.\n---\n${body}\n`;

type Repo = {
  /** commit → files */
  commits: Record<string, Record<string, string>>;
  head: string;
  /** commit → folder path → tree id */
  trees?: Record<string, Record<string, string>>;
};

/** A GitHub holding these repositories, and the hosts each request went to. */
function fakeGithub(repos: Record<string, Repo>) {
  const requests: string[] = [];
  const fetchImplementation = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    requests.push(`${url.hostname}${url.pathname}`);
    if (url.hostname === "codeload.github.com") {
      const [owner, repo, , ref] = url.pathname.split("/").filter(Boolean);
      const files = repos[`${owner}/${repo}`]?.commits[ref!];
      return files
        ? new Response(gzipSync(tarOf(`${owner}-${repo}-${ref}`, files)))
        : new Response("", { status: 404 });
    }
    const commit = /^\/repos\/([^/]+\/[^/]+)\/commits\/(.+)$/.exec(
      url.pathname,
    );
    if (commit) {
      const repo = repos[commit[1]!];
      const sha = commit[2] === "HEAD" ? repo?.head : commit[2];
      return repo && sha
        ? new Response(
            JSON.stringify({ sha, commit: { tree: { sha: `root-${sha}` } } }),
          )
        : new Response("{}", { status: 404 });
    }
    const contents = /^\/repos\/([^/]+\/[^/]+)\/contents\/?(.*)$/.exec(
      url.pathname,
    );
    if (contents) {
      const repo = repos[contents[1]!];
      const ref = url.searchParams.get("ref")!;
      const parent = decodeURIComponent(contents[2] ?? "");
      const trees = repo?.trees?.[ref] ?? {};
      const entries = Object.entries(trees)
        .filter(([path]) => path.slice(0, path.lastIndexOf("/")) === parent)
        .map(([path, sha]) => ({
          name: path.split("/").at(-1),
          sha,
          type: "dir",
        }));
      return new Response(JSON.stringify(entries));
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  return { fetchImplementation, requests };
}

function tarOf(top: string, files: Record<string, string>) {
  const blocks: Buffer[] = [];
  const entry = (name: string, type: string, data = Buffer.alloc(0)) => {
    const header = Buffer.alloc(512);
    header.write(name, 0, 100, "utf8");
    header.write("0000644\0", 100);
    header.write(`${data.length.toString(8).padStart(11, "0")}\0`, 124);
    header.write("        ", 148);
    header.write(type, 156);
    header.write("ustar\u000000", 257);
    let sum = 0;
    for (const byte of header) sum += byte;
    header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
    blocks.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  };
  entry(`${top}/`, "5");
  for (const [path, text] of Object.entries(files))
    entry(`${top}/${path}`, "0", Buffer.from(text));
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

/** A .zip with these entries; a name ending in / is a folder. */
function zipOf(entries: Record<string, string>, deflate = true) {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(entries)) {
    const data = Buffer.from(text);
    const packed = deflate && data.length ? deflateRawSync(data) : data;
    const method = deflate && data.length ? 8 : 0;
    const nameBytes = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, packed);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + packed.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const commitA = "a".repeat(40);
const commitB = "b".repeat(40);

describe("skills installed from Settings", () => {
  let home: string;
  before(async () => {
    home = await mkdtemp(join(tmpdir(), "blame-skill-settings-"));
  });
  after(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it("reads a .skill archive as Claude exports it, its Mac leftovers skipped", async () => {
    for (const deflate of [true, false]) {
      const tree = readZip(
        zipOf(
          {
            "review/": "",
            "review/SKILL.md": skillText("review"),
            "review/scripts/run.py": "print(1)\n",
            "__MACOSX/review/._SKILL.md": "junk",
          },
          deflate,
        ),
      );
      assert.equal(
        tree.data.get("review/SKILL.md")?.toString(),
        skillText("review"),
      );
      assert.equal(
        tree.data.get("review/scripts/run.py")?.toString(),
        "print(1)\n",
      );
      assert.equal(
        [...tree.files.keys()].some((path) => path.includes("MACOSX")),
        false,
      );
    }
    const file = join(home, "review.skill");
    await writeFile(
      file,
      zipOf({
        "review/SKILL.md": skillText("review"),
        "review/run.sh": "ls\n",
      }),
    );
    const preview = await previewSkills({ kind: "local", path: file });
    assert.equal(preview.label, "review.skill");
    const [item] = preview.skills;
    assert.ok(item?.ok);
    assert.equal(item.skill.name, "review");
    assert.deepEqual(item.skill.scripts, ["run.sh"]);
  });

  it("refuses an archive whose paths leave its folder", () => {
    assert.throws(
      () => readZip(zipOf({ "../evil/SKILL.md": skillText("evil") })),
      /unsafe file path/,
    );
  });

  it("lists every skill of a repository, a broken one with its problem", async () => {
    const { fetchImplementation } = fakeGithub({
      "o/many": {
        head: commitA,
        commits: {
          [commitA]: {
            "README.md": "hi",
            "skills/alpha/SKILL.md": skillText("alpha"),
            "skills/beta/SKILL.md": skillText("beta"),
            "skills/broken/SKILL.md": "no front matter",
          },
        },
      },
    });
    const preview = await previewSkills(
      { kind: "github", source: "https://github.com/o/many" },
      fetchImplementation,
    );
    assert.equal(preview.commit, commitA);
    assert.deepEqual(
      preview.skills.map((item) => [item.folder, item.ok]),
      [
        ["skills/alpha", true],
        ["skills/beta", true],
        ["skills/broken", false],
      ],
    );
    assert.equal(
      preview.skills[0]!.url,
      `https://github.com/o/many/tree/${commitA}/skills/alpha`,
    );
  });

  it("finds skills kept deeper than skills/, but not one inside another", async () => {
    const { fetchImplementation } = fakeGithub({
      "o/deep": {
        head: commitA,
        commits: {
          [commitA]: {
            "skills/.curated/gamma/SKILL.md": skillText("gamma"),
            "skills/.curated/gamma/examples/inner/SKILL.md": skillText("inner"),
          },
        },
      },
    });
    const preview = await previewSkills(
      { kind: "github", source: "o/deep" },
      fetchImplementation,
    );
    assert.deepEqual(
      preview.skills.map((item) => item.folder),
      ["skills/.curated/gamma"],
    );
  });

  it("installs a pinned skill with where it came from, and refuses a name in use", async () => {
    const { fetchImplementation } = fakeGithub({
      "o/pin": {
        head: commitB,
        commits: {
          [commitA]: {
            "skills/alpha/SKILL.md": skillText("alpha"),
            "skills/alpha/ref/notes.md": "notes",
          },
        },
      },
    });
    const into = join(home, "pin-skills");
    const origin = {
      kind: "github" as const,
      source: "o/pin/skills/alpha",
      commit: commitA,
    };
    await assert.rejects(
      installSkill(
        { origin, folder: "skills/alpha", into, taken: ["alpha"] },
        fetchImplementation,
      ),
      /already have a skill named "alpha"/,
    );
    const installed = await installSkill(
      { origin, folder: "skills/alpha", into, taken: [] },
      fetchImplementation,
    );
    assert.equal(installed.directory, join(into, "alpha"));
    assert.equal(
      await readFile(join(into, "alpha", "ref", "notes.md"), "utf8"),
      "notes",
    );
    const record = await readSkillSource(installed.directory);
    assert.equal(record?.source, "github:o/pin/skills/alpha");
    assert.equal(record?.commit, commitA);
    assert.equal(record?.digest, await skillFolderDigest(installed.directory));
    // Written as plain data.
    const mode = (await stat(join(into, "alpha", "SKILL.md"))).mode & 0o777;
    assert.equal(mode & 0o111, 0);
  });

  it("says whether the skill's folder changed on GitHub, and updates it with a backup", async () => {
    const repos: Record<string, Repo> = {
      "o/up": {
        head: commitA,
        commits: {
          [commitA]: { "skills/alpha/SKILL.md": skillText("alpha", "One.") },
          [commitB]: { "skills/alpha/SKILL.md": skillText("alpha", "Two.") },
        },
        trees: {
          [commitA]: { "skills/alpha": "tree-1" },
          [commitB]: { "skills/alpha": "tree-2" },
        },
      },
    };
    const github = fakeGithub(repos);
    const into = join(home, "up-skills");
    const { directory } = await installSkill(
      {
        origin: { kind: "github", source: "o/up/skills/alpha" },
        folder: "skills/alpha",
        into,
        taken: [],
      },
      github.fetchImplementation,
    );
    assert.deepEqual(
      await checkSkillUpdate(directory, github.fetchImplementation),
      {
        available: false,
        commit: commitA,
        edited: false,
      },
    );
    // Another commit of the repository that leaves the skill as it was.
    repos["o/up"]!.head = commitB;
    repos["o/up"]!.trees![commitB] = { "skills/alpha": "tree-1" };
    assert.equal(
      (await checkSkillUpdate(directory, github.fetchImplementation)).available,
      false,
    );
    repos["o/up"]!.trees![commitB] = { "skills/alpha": "tree-2" };
    await writeFile(join(directory, "SKILL.md"), skillText("alpha", "Mine."));
    assert.deepEqual(
      await checkSkillUpdate(directory, github.fetchImplementation),
      {
        available: true,
        commit: commitB,
        edited: true,
      },
    );
    const backup = join(home, "backups", "alpha");
    const result = await updateSkill(
      { directory, backup },
      github.fetchImplementation,
    );
    assert.deepEqual(result, { name: "alpha", changed: true, commit: commitB });
    assert.match(await readFile(join(directory, "SKILL.md"), "utf8"), /Two\./);
    assert.match(await readFile(join(backup, "SKILL.md"), "utf8"), /Mine\./);
    assert.equal((await readSkillSource(directory))?.commit, commitB);
    const again = await updateSkill(
      { directory, backup: join(home, "backups", "again") },
      github.fetchImplementation,
    );
    assert.equal(again.changed, false);
    await assert.rejects(stat(join(home, "backups", "again")));
  });

  it("only updates a skill installed from GitHub", async () => {
    const file = join(home, "local.zip");
    await writeFile(file, zipOf({ "local/SKILL.md": skillText("local") }));
    const { directory } = await installSkill({
      origin: { kind: "local", path: file },
      folder: "local",
      into: join(home, "local-skills"),
      taken: [],
    });
    assert.equal((await readSkillSource(directory))?.source, "local:local.zip");
    await assert.rejects(checkSkillUpdate(directory), /installed from GitHub/);
  });
});
