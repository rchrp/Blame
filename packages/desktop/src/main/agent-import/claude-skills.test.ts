import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { scanEnvironment } from "./environment.ts";
import { scanAgentSetups, type BlameMcpStore } from "./import.ts";

const store: BlameMcpStore = { list: async () => [], add: async () => [] };

const skill = (name: string, body = "Body") =>
  `---\nname: ${name}\ndescription: The ${name} skill\n---\n${body}\n`;

async function homeWith(files: Record<string, string>) {
  const home = await mkdtemp(join(tmpdir(), "blame-claude-skills-"));
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(home, path)), { recursive: true });
    await writeFile(join(home, path), content);
  }
  return home;
}

const synced = ".claude/skills/synced/org_user";

test("Claude's app skills are hidden, its other skills offered unticked, the person's own ticked", async () => {
  const home = await homeWith({
    [`${synced}/manifest.json`]: JSON.stringify({
      skills: [
        {
          skillId: "built-in-browser",
          name: "built-in-browser",
          source: "anthropic-example",
        },
        { skillId: "morning", name: "morning", source: "anthropic-example" },
        {
          skillId: "deep-research",
          name: "deep-research",
          source: "anthropic-example",
        },
        { skillId: "pdf", name: "pdf", source: "anthropic" },
        { skillId: "release-notes", name: "release-notes", source: "user" },
      ],
    }),
    [`${synced}/built-in-browser/SKILL.md`]: skill(
      "built-in-browser",
      "Use mcp__Claude_Browser__navigate.",
    ),
    [`${synced}/morning/SKILL.md`]: skill("morning"),
    [`${synced}/deep-research/SKILL.md`]: skill("deep-research"),
    [`${synced}/pdf/SKILL.md`]: skill("pdf"),
    [`${synced}/release-notes/SKILL.md`]: skill("release-notes"),
    // Copied by hand into another tool, it is still Claude's.
    ".codex/skills/chrome-helper/SKILL.md": skill(
      "chrome-helper",
      "Call mcp__claude-in-chrome__navigate.",
    ),
    ".codex/skills/notes/SKILL.md": skill("notes"),
  });
  try {
    const scan = await scanAgentSetups(
      scanEnvironment(home, {}, "darwin"),
      store,
    );
    const source = (id: string) => scan.sources.find((s) => s.id === id)!;
    const rows = (id: string) =>
      source(id)
        .items.filter((item) => item.category === "skill")
        .map(
          (item) => `${item.name}${item.defaultSelected ? "" : " (unticked)"}`,
        );

    assert.deepEqual(rows("claude-code"), [
      "deep-research (unticked)",
      "pdf (unticked)",
      "release-notes",
    ]);
    const pdf = source("claude-code").items.find((i) => i.name === "pdf")!;
    assert.match(pdf.warnings[0]!, /Browse catalogue/);
    const hidden = source("claude-code").unsupported.find((u) =>
      u.label.startsWith("Claude's own skills"),
    )!;
    assert.equal(hidden.count, 2);
    assert.match(hidden.reason, /built-in-browser, morning/);

    assert.deepEqual(rows("codex"), ["notes"]);
    assert.equal(
      source("codex").unsupported.find((u) =>
        u.label.startsWith("Claude's own skills"),
      )?.count,
      1,
    );
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("without a manifest only the names of Claude's app skills are hidden", async () => {
  const home = await homeWith({
    [`${synced}/computer-use/SKILL.md`]: skill("computer-use"),
    [`${synced}/pdf/SKILL.md`]: skill("pdf"),
  });
  try {
    const scan = await scanAgentSetups(
      scanEnvironment(home, {}, "darwin"),
      store,
    );
    const items = scan.sources.find((s) => s.id === "claude-code")!.items;
    assert.deepEqual(
      items.map((item) => [item.name, item.defaultSelected]),
      [["pdf", true]],
    );
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
