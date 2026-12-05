import { readdir, readFile } from "node:fs/promises";
import {
  claudeCodePaths,
  claudeDesktopFolders,
  clineCliSettings,
  clineFolder,
  codexFolder,
  cursorMcpFile,
  displayPath,
  pathsFor,
  vscodeExtensionSettings,
  vscodeMcpFile,
  type ScanEnvironment,
} from "./environment.ts";
import {
  antigravity,
  continueDev,
  gemini,
  goose,
  kilo,
  openCode,
  qwen,
  roo,
  zed,
} from "./collect-open-source.ts";
import {
  emptySource,
  exists,
  hasContent,
  readJson,
  record,
  subfolders,
  type CollectedSource,
} from "./files.ts";
import { findCommands, findSkills, type FoundSkill } from "./skills.ts";
import {
  claudeSyncedSkills,
  drivesClaude,
  hiddenClaudeSkills,
} from "./claude-skills.ts";
import {
  parseCodexConfig,
  parseJsonc,
  parseServersTable,
  type ImportedServer,
} from "./servers.ts";

/** Everything the other tools keep that Blame can see. Read-only. */
export async function collectSources(scan: ScanEnvironment) {
  const sources = (
    await Promise.all([
      claudeDesktop(scan),
      claudeCode(scan),
      codex(scan),
      cursor(scan),
      vscode(scan),
      cline(scan),
      openCode(scan),
      kilo(scan),
      roo(scan),
      antigravity(scan),
      gemini(scan),
      qwen(scan),
      goose(scan),
      continueDev(scan),
      zed(scan),
    ])
  ).map(withoutCredentialUrls);
  return Promise.all(sources.map(withoutClaudeAppSkills));
}

// A skill written for Claude's own tools (its browser, Claude in Chrome,
// computer use) is left out wherever it was copied to.
async function withoutClaudeAppSkills(
  source: CollectedSource,
): Promise<CollectedSource> {
  const hidden: string[] = [];
  const kept: FoundSkill[] = [];
  for (const skill of source.skills)
    if (await drivesClaude(skill)) hidden.push(skill.name);
    else kept.push(skill);
  if (!hidden.length) return source;
  return {
    ...source,
    skills: kept,
    unsupported: [...source.unsupported, ...hiddenClaudeSkills(hidden)],
  };
}

// Settings → MCP syncs a signed-in account's server addresses with Blame's
// cloud and refuses an address that carries a login or a query, so a server
// whose token sits in its URL is left to be added by hand.
function withoutCredentialUrls(source: CollectedSource): CollectedSource {
  const kept = source.servers.filter(
    (server) => !server.url || !carriesCredential(server.url),
  );
  const left = source.servers.length - kept.length;
  return {
    ...source,
    servers: kept,
    unsupported: left
      ? [
          ...source.unsupported,
          {
            label: "Servers with a token in their address",
            count: left,
            reason:
              "Add them in Settings → MCP and put the token in a header, so it is not synced with the address.",
          },
        ]
      : source.unsupported,
  };
}

function carriesCredential(value: string) {
  try {
    const url = new URL(value);
    return Boolean(url.username || url.password || url.search || url.hash);
  } catch {
    return true;
  }
}

async function claudeDesktop(scan: ScanEnvironment) {
  const p = pathsFor(scan.platform);
  const source = emptySource("claude-desktop", "Claude Desktop", scan);
  for (const folder of claudeDesktopFolders(scan)) {
    const file = p.join(folder, "claude_desktop_config.json");
    if (!(await exists(folder))) continue;
    source.location = displayPath(scan, folder);
    source.detected = true;
    const config = await readJson(file);
    if (config === undefined) break;
    source.servers.push(
      ...parseServersTable(record(config).mcpServers).servers,
    );
    const extensions = await subfolders(p.join(folder, "Claude Extensions"));
    if (extensions.length)
      source.unsupported.push({
        label: "Desktop extensions",
        count: extensions.length,
        reason: "Blame cannot run Claude extensions (.mcpb) yet.",
      });
    break;
  }
  return source;
}

async function claudeCode(scan: ScanEnvironment) {
  const p = pathsFor(scan.platform);
  const { folder, json } = claudeCodePaths(scan);
  const source = emptySource("claude-code", "Claude Code", scan, folder);
  source.detected = (await exists(folder)) || (await exists(json));
  const config = record(await readJson(json));
  source.servers.push(...parseServersTable(config.mcpServers, "user").servers);
  // Servers added with `claude mcp add` in a project, kept under its path.
  for (const [project, value] of Object.entries(record(config.projects)))
    source.servers.push(
      ...parseServersTable(record(value).mcpServers, project).servers,
    );

  const skillsRoot = p.join(folder, "skills");
  // Blame reads `~/.claude/skills/<name>` in place; the skills claude.ai syncs
  // there live a level deeper and are copied.
  for (const skill of await findSkills(skillsRoot, scan, {
    skip: (n) => n === "synced",
  }))
    source.inPlace.push({
      name: skill.name,
      description: skill.description,
      kind: "skill",
    });
  // claude.ai's own skills among them are hidden or offered unticked.
  const synced = await claudeSyncedSkills(
    await findSkills(p.join(skillsRoot, "synced"), scan, { depth: 2 }),
    scan,
  );
  source.skills.push(
    ...synced.offered.map((skill) => ({
      ...skill,
      key: `synced/${skill.key}`,
    })),
  );
  source.unsupported.push(...hiddenClaudeSkills(synced.hidden));
  for (const command of await findCommands(p.join(folder, "commands")))
    source.inPlace.push({ ...command, kind: "command" });

  if (await hasContent(p.join(folder, "CLAUDE.md")))
    source.unsupported.push({
      label: "Global instructions (CLAUDE.md)",
      count: 1,
      reason: "Blame has no global instructions yet.",
    });
  const agents = (
    await readdir(p.join(folder, "agents")).catch(() => [])
  ).filter((name) => name.endsWith(".md"));
  if (agents.length)
    source.unsupported.push({
      label: "Subagents",
      count: agents.length,
      reason: "Blame does not run Claude Code subagent definitions.",
    });
  const plugins = Object.keys(
    record(
      record(
        await readJson(p.join(folder, "plugins", "installed_plugins.json")),
      ).plugins,
    ),
  );
  if (plugins.length)
    source.unsupported.push({
      label: "Plugins",
      count: plugins.length,
      reason: "Blame has no Claude Code plugin system.",
    });
  const settings = record(await readJson(p.join(folder, "settings.json")));
  const hooks = Object.keys(record(settings.hooks)).length;
  if (hooks)
    source.unsupported.push({
      label: "Hooks",
      count: hooks,
      reason: "Blame has no hooks.",
    });
  return source;
}

async function codex(scan: ScanEnvironment) {
  const p = pathsFor(scan.platform);
  const folder = codexFolder(scan);
  const source = emptySource("codex", "Codex", scan, folder);
  source.detected = await exists(folder);
  const config = await readFile(p.join(folder, "config.toml"), "utf8").catch(
    () => undefined,
  );
  if (config !== undefined) {
    const parsed = parseCodexConfig(config);
    source.servers.push(...parsed.servers);
    if (parsed.bundled)
      source.unsupported.push({
        label: "Servers bundled with the Codex app",
        count: parsed.bundled,
        reason: "The app installs and manages them; they only work inside it.",
      });
  }
  // `.system` holds the skills Codex ships.
  source.skills.push(
    ...(await findSkills(p.join(folder, "skills"), scan, {
      skip: (n) => n.startsWith("."),
    })),
  );
  if (await hasContent(p.join(folder, "AGENTS.md")))
    source.unsupported.push({
      label: "Global instructions (AGENTS.md)",
      count: 1,
      reason: "Blame has no global instructions yet.",
    });
  return source;
}

async function cursor(scan: ScanEnvironment) {
  const file = cursorMcpFile(scan);
  const source = emptySource(
    "cursor",
    "Cursor",
    scan,
    pathsFor(scan.platform).dirname(file),
  );
  source.detected = await exists(pathsFor(scan.platform).dirname(file));
  source.servers.push(
    ...parseServersTable(record(await readJson(file)).mcpServers).servers,
  );
  return source;
}

async function vscode(scan: ScanEnvironment) {
  const file = vscodeMcpFile(scan);
  const source = emptySource(
    "vscode",
    "VS Code",
    scan,
    pathsFor(scan.platform).dirname(file),
  );
  source.detected = await exists(pathsFor(scan.platform).dirname(file));
  source.servers.push(
    ...parseServersTable(record(await readJson(file)).servers).servers,
  );
  return source;
}

async function cline(scan: ScanEnvironment) {
  const locations = [
    clineCliSettings(scan),
    vscodeExtensionSettings(
      scan,
      "saoudrizwan.claude-dev",
      "cline_mcp_settings.json",
    ),
  ];
  const source = emptySource("cline", "Cline", scan, locations[0]!.folder);
  for (const location of locations) {
    if (!(await exists(location.folder))) continue;
    if (!source.detected) source.location = displayPath(scan, location.folder);
    source.detected = true;
    source.servers.push(
      ...parseServersTable(record(await readJson(location.file)).mcpServers)
        .servers,
    );
  }
  const skills = pathsFor(scan.platform).join(clineFolder(scan), "skills");
  source.skills.push(...(await findSkills(skills, scan)));
  source.detected ||= source.skills.length > 0;
  return source;
}
