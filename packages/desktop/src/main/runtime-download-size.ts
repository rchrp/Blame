import { existsSync, readFileSync } from "node:fs";
import { dirname, join, win32 } from "node:path";
import { setupPath } from "./host-tool-path.ts";

/**
 * What installing the Blame Runtime downloads on this computer, in bytes:
 * the size the release published for its image (macOS) or root filesystem
 * (Windows). Undefined when the packaged manifest does not say (a build
 * from source), so the app never shows a guessed number.
 */
export function runtimeDownloadBytes(
  input: {
    arch?: string;
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
    readManifest?: (path: string) => string | undefined;
  } = {},
): number | undefined {
  const platform = input.platform ?? process.platform;
  const arch = input.arch ?? process.arch;
  const env = input.env ?? process.env;
  const read = input.readManifest ?? readManifestFile;
  for (const path of manifestCandidates(platform, env)) {
    const text = read(path);
    if (!text) continue;
    try {
      const manifest = JSON.parse(text) as {
        images?: Record<string, { size?: unknown }>;
        rootfs?: Record<string, { size?: unknown }>;
      };
      const size =
        platform === "darwin"
          ? manifest.images?.[arch === "arm64" ? "aarch64" : "x86_64"]?.size
          : manifest.rootfs?.[arch === "arm64" ? "arm64" : "amd64"]?.size;
      return typeof size === "number" && Number.isSafeInteger(size) && size > 0
        ? size
        : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

// The manifest sits next to the folder that holds the runtime command.
function manifestCandidates(platform: NodeJS.Platform, env: NodeJS.ProcessEnv) {
  if (platform !== "darwin" && platform !== "win32") return [];
  const path = platform === "win32" ? win32 : { dirname, join };
  const binFolder = platform === "darwin" ? "macos" : "windows";
  return setupPath({ env, platform })
    .split(platform === "win32" ? ";" : ":")
    .filter((folder) =>
      folder
        .replaceAll("\\", "/")
        .endsWith(`runtime/${binFolder}/bin`),
    )
    .map((folder) => path.join(path.dirname(folder), "manifest.json"));
}

function readManifestFile(path: string) {
  try {
    return existsSync(path) ? readFileSync(path, "utf8") : undefined;
  } catch {
    return undefined;
  }
}
