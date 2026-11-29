// Setting up a Blame server from the app ("Add a server", Settings →
// Servers): its checks, the install or update of the Blame server there,
// and the model keys its agents use, entered here and kept sealed on the
// server (never this computer's own keys).
//
// The package installed is the one of this app's version: built from this
// checkout in development, downloaded from this version's GitHub release
// once packaged, its SHA256 checked against the release's SHA256SUMS, and
// kept in the app's data.

import { app, ipcMain, type WebContents } from "electron";
import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { basename, join } from "node:path";
import {
  checkServer,
  installServer,
  setupScript,
  setupServer,
  type InstallTarget,
  type ServerCheck,
} from "../../server/server-install.ts";
import { releasesRepository } from "../desktop-update-channel.ts";
import type { StoryServers } from "./story-servers.ts";
import {
  removeServerKey,
  saveServerKey,
  serverKeys,
} from "./story-server-keys.ts";

type Arch = "arm64" | "x64";

/** The server package for an architecture, as this app's version has it. */
export async function serverPackage(
  arch: Arch,
): Promise<{ path: string; version: string }> {
  if (!app.isPackaged) {
    // Built by the checkout's own script in a Node process of its own: the
    // build is long, and this process's executable is Electron, not Node.
    const archive = await packageFromCheckout(arch);
    const version = /^blame-server-(.+)-linux-(?:arm64|x64)\.tar\.gz$/.exec(
      basename(archive),
    )?.[1];
    if (!version) throw new Error(`Unexpected server package: ${archive}`);
    return { path: archive, version };
  }
  const version = app.getVersion();
  const name = `blame-server-${version}-linux-${arch}.tar.gz`;
  const directory = join(app.getPath("userData"), "server-packages");
  const path = join(directory, name);
  const base = `https://github.com/${releasesRepository}/releases/download/v${version}`;
  const sums = await fetch(`${base}/SHA256SUMS`);
  if (!sums.ok)
    throw new Error(
      `This version's Blame server package could not be found (${sums.status}).`,
    );
  const expected = (await sums.text())
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .find(([, file]) => file === name)?.[0];
  if (!expected) throw new Error(`The release of ${version} has no ${name}.`);
  if (existsSync(path) && (await sha256(path)) === expected)
    return { path, version };
  await mkdir(directory, { recursive: true });
  const download = await fetch(`${base}/${name}`);
  if (!download.ok)
    throw new Error(`${name} could not be downloaded (${download.status}).`);
  const partial = `${path}.partial`;
  await writeFile(partial, Buffer.from(await download.arrayBuffer()));
  if ((await sha256(partial)) !== expected) {
    await rm(partial, { force: true });
    throw new Error(`${name} does not match the release's checksum.`);
  }
  await rename(partial, path);
  return { path, version };
}

/** `scripts/server-package.mjs` of this checkout: the archive it built. */
function packageFromCheckout(arch: Arch) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [join(app.getAppPath(), "scripts", "server-package.mjs"), "--arch", arch],
      {
        cwd: app.getAppPath(),
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let output = "";
    child.stdout.on("data", (chunk) => (output += String(chunk)));
    child.stderr.on("data", (chunk) => (output += String(chunk)));
    child.once("error", reject);
    child.once("close", (code) => {
      const archive = output.trim().split("\n").at(-1)?.trim() ?? "";
      if (code === 0 && archive.endsWith(".tar.gz")) resolve(archive);
      else
        reject(
          new Error(
            `The server package was not built (${code}): ${output.trim().slice(-1500)}`,
          ),
        );
    });
  });
}

function sha256(path: string) {
  return new Promise<string>((resolve, reject) => {
    const hash = createHash("sha256");
    createReadStream(path)
      .on("data", (chunk) => hash.update(chunk))
      .on("error", reject)
      .on("end", () => resolve(hash.digest("hex")));
  });
}

/** The window's calls to set up a server. */
export function registerStoryServerSetupIpc(options: {
  isAppWindow(sender: WebContents): boolean;
  servers(): StoryServers | undefined;
}) {
  const guard = (sender: WebContents) => {
    if (!options.isAppWindow(sender))
      throw new Error("Untrusted server setup request");
  };
  const target = (value: unknown): InstallTarget => {
    const host = String(
      (value as { host?: unknown } | null)?.host ?? "",
    ).trim();
    if (!validHost(host))
      throw new Error(
        "Give the server as your SSH config names it, like my-vps or me@my-vps.",
      );
    return {
      host,
      ...(options.servers()?.sshConfig(host)
        ? { configFile: options.servers()!.sshConfig(host) }
        : {}),
    };
  };
  const servers = () => {
    const found = options.servers();
    if (!found) throw new Error("Blame servers are not available here.");
    return found;
  };
  const progress = (sender: WebContents, host: string) => (text: string) => {
    if (!sender.isDestroyed())
      sender.send("story-servers:install-progress", { host, text });
  };
  const summary = (check: ServerCheck) => ({
    arch: check.arch ?? null,
    problems: check.problems,
    notes: check.notes,
    installed: check.installed ?? null,
    docker: Boolean(check.facts.docker && check.facts.compose),
    available: app.isPackaged ? app.getVersion() : "development",
    fixes: check.fixes,
    canFix: check.canFix,
    script: setupScript(check),
  });
  ipcMain.handle("story-servers:check", async (event, value: unknown) => {
    guard(event.sender);
    return summary(await checkServer(target(value)));
  });
  ipcMain.handle("story-servers:setup", async (event, value: unknown) => {
    guard(event.sender);
    const at = target(value);
    return summary(
      await setupServer(at, { progress: progress(event.sender, at.host) }),
    );
  });
  ipcMain.handle("story-servers:install", async (event, value: unknown) => {
    guard(event.sender);
    const at = target(value);
    const say = progress(event.sender, at.host);
    const check = await checkServer(at);
    if (check.problems.length || !check.arch)
      throw new Error(
        `${at.host} cannot run the Blame server: ${check.problems.join(" ")}`,
      );
    say(
      app.isPackaged
        ? "Downloading the Blame server package…\n"
        : "Building the Blame server package from this checkout…\n",
    );
    const archive = await serverPackage(check.arch);
    // A server added already connects again by itself once it restarted.
    const result = await installServer(at, archive, { progress: say });
    return { version: result.version, notes: result.notes };
  });
  ipcMain.handle("story-servers:keys", async (event, value: unknown) => {
    guard(event.sender);
    return serverKeys(servers().connected(target(value).host));
  });
  ipcMain.handle("story-servers:save-key", async (event, value: unknown) => {
    guard(event.sender);
    const input = (value ?? {}) as {
      providerId?: unknown;
      apiKey?: unknown;
      baseUrl?: unknown;
      label?: unknown;
    };
    if (typeof input.providerId !== "string" || !input.providerId)
      throw new Error("Choose the key's provider.");
    if (typeof input.apiKey !== "string" || !input.apiKey.trim())
      throw new Error("Enter the key.");
    return saveServerKey(servers().connected(target(value).host), {
      providerId: input.providerId,
      apiKey: input.apiKey.trim(),
      ...(typeof input.label === "string" && input.label.trim()
        ? { label: input.label.trim() }
        : {}),
      ...(typeof input.baseUrl === "string" && input.baseUrl.trim()
        ? { baseUrl: input.baseUrl.trim() }
        : {}),
    });
  });
  ipcMain.handle("story-servers:remove-key", async (event, value: unknown) => {
    guard(event.sender);
    const id = String((value as { id?: unknown } | null)?.id ?? "");
    if (!id) throw new Error("No key to remove.");
    return removeServerKey(servers().connected(target(value).host), id);
  });
}

/** A host as SSH takes it: no option, no space, no shell. */
export function validHost(host: string) {
  return /^[A-Za-z0-9_.@:[\]-]{1,255}$/.test(host) && !host.startsWith("-");
}
