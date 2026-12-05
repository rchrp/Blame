#!/usr/bin/env node
// Rebuilds the skills catalogue Settings → Skills offers
// (packages/app/src/lib/skills-catalog.json) from the public repositories
// below. Each skill is pinned to the commit read here: an install takes that
// commit, the one whose files were listed, never whatever the branch holds
// later. Only skills under an open-source license are kept: a skill folder's
// own LICENSE file wins over its repository's.
//
//   GITHUB_TOKEN=… node scripts/refresh-skills-catalog.mjs
//
// The token is optional; without it GitHub allows 60 API requests an hour,
// which is enough for one run.

import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { parse: parseYaml } = createRequire(
  join(root, "packages/desktop/package.json"),
)("yaml");
const output = join(root, "packages/app/src/lib/skills-catalog.json");

/** The repositories read, and where their skills are. */
const sources = [
  {
    repository: "anthropics/skills",
    publisher: "Anthropic",
    folder: "skills",
    // Points people to Claude's own courses: not useful in Blame.
    skip: ["academy-guide"],
  },
  {
    repository: "obra/superpowers",
    publisher: "Superpowers",
    folder: "skills",
    // Skills about the Superpowers plugin itself, not useful on their own.
    skip: ["using-superpowers", "diagnosing-superpowers"],
  },
  {
    repository: "vercel-labs/agent-skills",
    publisher: "Vercel",
    folder: "skills",
  },
  {
    repository: "huggingface/skills",
    publisher: "Hugging Face",
    folder: "skills",
  },
  {
    repository: "openai/skills",
    publisher: "OpenAI",
    folder: "skills/.curated",
    // Made for Codex's own features (its pets, its REPL, moving to it).
    skip: ["hatch-pet", "playwright-interactive", "migrate-to-codex", "cli-creator"],
  },
];

const openLicenses = [
  ["Apache-2.0", /Apache License,?\s+Version 2\.0/i],
  ["MIT", /\bMIT License\b|Permission is hereby granted, free of charge/i],
  ["BSD-3-Clause", /Redistribution and use in source and binary forms/i],
  ["ISC", /\bISC License\b/i],
  ["CC0-1.0", /CC0 1\.0 Universal/i],
];
const openSpdx = new Set(openLicenses.map(([id]) => id));
const licenseFiles = ["LICENSE", "LICENSE.txt", "LICENSE.md"];

const headers = {
  accept: "application/vnd.github+json",
  "user-agent": "Blame skills catalogue",
  ...(process.env.GITHUB_TOKEN
    ? { authorization: `Bearer ${process.env.GITHUB_TOKEN}` }
    : {}),
};

async function api(path) {
  const response = await fetch(`https://api.github.com/${path}`, { headers });
  if (!response.ok)
    throw new Error(`GitHub answered ${response.status} for ${path}`);
  return response.json();
}

async function raw(repository, commit, path) {
  const response = await fetch(
    `https://raw.githubusercontent.com/${repository}/${commit}/${path}`,
    { headers: { "user-agent": headers["user-agent"] } },
  );
  if (response.status === 404) return undefined;
  if (!response.ok)
    throw new Error(`GitHub answered ${response.status} for ${path}`);
  return response.text();
}

function licenseOf(text) {
  return openLicenses.find(([, pattern]) => pattern.test(text))?.[0];
}

function frontMatter(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text.replace(/^﻿/, ""));
  if (!match) return {};
  try {
    return parseYaml(match[1]) ?? {};
  } catch {
    return {};
  }
}

const skills = [];
const left = [];
for (const source of sources) {
  const { repository } = source;
  const info = await api(`repos/${repository}`);
  const commit = (await api(`repos/${repository}/commits/${info.default_branch}`))
    .sha;
  const tree = await api(`repos/${repository}/git/trees/${commit}?recursive=1`);
  const paths = new Set(tree.tree.map((entry) => entry.path));
  const repositoryLicense = info.license?.spdx_id;
  const folders = [...paths]
    .filter((path) => path.startsWith(`${source.folder}/`))
    .filter((path) => path.endsWith("/SKILL.md"))
    .map((path) => path.slice(0, -"/SKILL.md".length))
    // Only a skill directly in the folder, not one nested in another.
    .filter((path) => !path.slice(source.folder.length + 1).includes("/"))
    .sort();
  for (const path of folders) {
    const folderName = path.split("/").at(-1);
    if (source.skip?.includes(folderName)) continue;
    const skillFile = await raw(repository, commit, `${path}/SKILL.md`);
    const data = frontMatter(skillFile ?? "");
    const name = typeof data.name === "string" ? data.name.trim() : "";
    const description =
      typeof data.description === "string"
        ? data.description.trim().replace(/\s+/g, " ")
        : "";
    let license;
    const ownFile = licenseFiles.find((file) => paths.has(`${path}/${file}`));
    if (ownFile)
      license = licenseOf((await raw(repository, commit, `${path}/${ownFile}`)) ?? "");
    else if (openSpdx.has(repositoryLicense)) license = repositoryLicense;
    if (!name || !description || !license) {
      left.push(`${repository}/${path}${license ? "" : " (no open license)"}`);
      continue;
    }
    const files = [...paths].filter((item) => item.startsWith(`${path}/`));
    skills.push({
      id: `${repository}/${path}`.toLowerCase(),
      name,
      description:
        description.length > 400 ? `${description.slice(0, 397)}…` : description,
      publisher: source.publisher,
      repository,
      path,
      commit,
      license,
      scripts: files.some((item) =>
        /\.(?:sh|bash|zsh|py|rb|js|mjs|cjs|ts|pl|ps1|bat|cmd)$/i.test(item),
      ),
    });
  }
}

await writeFile(
  output,
  `${JSON.stringify({ generatedAt: new Date().toISOString().slice(0, 10), skills }, null, 2)}\n`,
);
console.log(`${skills.length} skills written to ${output}`);
if (left.length) console.log(`Left out:\n  ${left.join("\n  ")}`);
