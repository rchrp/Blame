// Assembles the Blame server for a Linux computer (docs: ~/Documents/
// Blame-server/DESIGN.md, "Installation sur un VPS"), into
// out/server-package/blame-server-<version>-linux-<arch>.tar.gz:
//
//   bin/blame-server        the launcher (node lib/blame-server.mjs)
//   lib/blame-server.mjs    the server's process, bundled (build-server.mjs)
//   lib/workspace/<name>/   the workspace packages it loads, built, as an
//                           npm workspace (`workspace:*` becomes `*`)
//   lib/package.json        what npm installs on the server: the packages'
//                           own dependencies, for the server's platform
//   engine/                 blame-engine and blame-harness, static musl
//   version
//
// The npm packages are installed on the server (`npm install --omit=dev` in
// lib/): several have native code for one platform only.
//
//   node scripts/server-package.mjs [--arch arm64|x64] [--version v]

import { execFileSync } from "node:child_process";
import { cp, mkdir, readFile, rm, writeFile, chmod } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const desktop = resolve(fileURLToPath(new URL("..", import.meta.url)));
const repository = resolve(desktop, "../..");

// The workspace packages the server's process loads, with what each ships.
const workspacePackages = [
  "agent-runtime",
  "api",
  "deploy-contract",
  "engine-client",
  "harness-core",
  "preview-contract",
  "preview-runtime",
  "speech-contract",
];
// The npm packages the bundle itself imports.
const bundleDependencies = [
  "yaml",
  "ws",
  "@xterm/headless",
  "@xterm/addon-serialize",
];
// agent-browser's native CLI, one package per platform.
const agentBrowserPlatforms = [
  "@agent-browser/cli-linux-arm64-gnu",
  "@agent-browser/cli-linux-x64-gnu",
];

export async function packageServer(options = {}) {
  const arch = options.arch ?? "arm64";
  const version = options.version ?? defaultVersion();
  const out = join(desktop, "out", "server-package");
  const root = join(out, `blame-server-${version}`);
  await rm(root, { recursive: true, force: true });
  await mkdir(join(root, "lib", "workspace"), { recursive: true });

  // The server's process, built with the workspace's packages left out.
  execFileSync(process.execPath, [join(desktop, "scripts/build-server.mjs")], {
    cwd: desktop,
    stdio: "inherit",
  });
  await cp(join(desktop, "out/server"), join(root, "lib"), { recursive: true });

  for (const name of workspacePackages) {
    const source = join(repository, "packages", name);
    const manifest = JSON.parse(
      await readFile(join(source, "package.json"), "utf8"),
    );
    const target = join(root, "lib", "workspace", name);
    const shipped = manifest.files ?? ["dist"];
    for (const entry of shipped) {
      if (!existsSync(join(source, entry)))
        throw new Error(`${manifest.name} is not built: ${entry} is missing.`);
      await cp(join(source, entry), join(target, entry), {
        recursive: true,
        filter: (path) => !/\.(test|e2e\.test)\.js(\.map)?$/.test(path),
      });
    }
    // Run as built: no scripts, no development dependencies, and the other
    // workspace packages by name.
    // Each dependency at the version this checkout runs (the lockfile's).
    const dependencies = Object.fromEntries(
      Object.entries(manifest.dependencies ?? {}).map(([dependency, range]) => [
        dependency,
        String(range).startsWith("workspace:")
          ? "*"
          : pinned(dependency, String(range), source),
      ]),
    );
    await writeFile(
      join(target, "package.json"),
      `${JSON.stringify(
        {
          name: manifest.name,
          version: manifest.version ?? "0.0.0",
          private: true,
          type: manifest.type,
          ...(manifest.exports ? { exports: manifest.exports } : {}),
          ...(manifest.main ? { main: manifest.main } : {}),
          ...(manifest.imports ? { imports: manifest.imports } : {}),
          dependencies,
        },
        null,
        2,
      )}\n`,
    );
  }

  const installed = (name) => installedVersion(name, desktop);
  const agentBrowserVersion = JSON.parse(
    await readFile(join(desktop, "package.json"), "utf8"),
  ).optionalDependencies?.[agentBrowserPlatforms[0]];
  await writeFile(
    join(root, "lib", "package.json"),
    `${JSON.stringify(
      {
        name: "blame-server",
        private: true,
        type: "module",
        workspaces: workspacePackages.map((name) => `workspace/${name}`),
        dependencies: Object.fromEntries(
          bundleDependencies.map((name) => [name, installed(name)]),
        ),
        optionalDependencies: Object.fromEntries(
          agentBrowserPlatforms.map((name) => [name, agentBrowserVersion]),
        ),
      },
      null,
      2,
    )}\n`,
  );

  // The engine and its harness, built for Linux (build-engine-binaries.mjs),
  // or the release workflow's (BLAME_ENGINE_BINARIES_DIR).
  const engine = join(
    process.env.BLAME_ENGINE_BINARIES_DIR?.trim() ||
      join(repository, "target", "engine-binaries"),
    `linux-${arch}`,
  );
  for (const binary of ["blame-engine", "blame-harness"])
    if (!existsSync(join(engine, binary)))
      throw new Error(
        `No ${binary} for linux-${arch}: run \`node scripts/build-engine-binaries.mjs linux-${arch}\`.`,
      );
  await cp(engine, join(root, "engine"), { recursive: true });
  // Executable whatever their source: the release workflow's come from a
  // downloaded artifact, which keeps no file mode.
  for (const binary of ["blame-engine", "blame-harness"])
    await chmod(join(root, "engine", binary), 0o755);

  await mkdir(join(root, "bin"), { recursive: true });
  await writeFile(
    join(root, "bin", "blame-server"),
    `#!/bin/sh
# The Blame server of this installation, with its engine.
here="$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)"
export BLAME_ENGINE_BIN="\${BLAME_ENGINE_BIN:-$here/engine/blame-engine}"
export BLAME_HARNESS_BIN="\${BLAME_HARNESS_BIN:-$here/engine/blame-harness}"
export BLAME_SERVER_VERSION="$(cat "$here/version")"
# The Node.js the installer found (a version manager's too: neither SSH's
# commands nor systemd see nvm), else the PATH's.
node_bin="$(cat "$here/../../node" 2>/dev/null)"
[ -x "$node_bin" ] || node_bin="$(command -v node)"
if [ -z "$node_bin" ]; then
  echo "blame-server: Node.js 24 or later is needed" >&2
  exit 1
fi
export PATH="$(dirname "$node_bin"):$PATH"
exec "$node_bin" "$here/lib/blame-server.mjs" "$@"
`,
  );
  await chmod(join(root, "bin", "blame-server"), 0o755);
  await writeFile(join(root, "version"), `${version}\n`);

  const archive = join(out, `blame-server-${version}-linux-${arch}.tar.gz`);
  execFileSync("tar", ["-czf", archive, "-C", root, "."], {
    // macOS tar: no AppleDouble files in the archive.
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  });
  return { archive, root, version, arch };
}

// A dependency's range pinned to the version this checkout resolves; an
// alias (`npm:name@range`) stays one.
function pinned(dependency, range, from) {
  if (!/^(npm:|[\^~]?\d|\*|latest)/.test(range)) return range;
  const version = installedVersion(dependency, from);
  if (!version) return range;
  if (!range.startsWith("npm:")) return version;
  const name = range.slice(4).replace(/@[^@]*$/, "");
  return `npm:${name}@${version}`;
}

// The version of a package as `from` resolves it in this checkout.
function installedVersion(name, from) {
  const paths =
    createRequire(join(from, "package.json")).resolve.paths(name) ?? [];
  for (const directory of paths) {
    const manifest = join(directory, name, "package.json");
    if (existsSync(manifest))
      return JSON.parse(readFileSync(manifest, "utf8")).version;
  }
  return undefined;
}

function defaultVersion() {
  const commit = execFileSync("git", ["rev-parse", "--short=10", "HEAD"], {
    cwd: repository,
    encoding: "utf8",
  }).trim();
  const dirty = execFileSync(
    "git",
    [
      "status",
      "--porcelain",
      "--untracked-files=no",
      "--",
      "packages",
      "crates",
    ],
    {
      cwd: repository,
      encoding: "utf8",
    },
  ).trim();
  return `dev-${commit}${dirty ? "-dirty" : ""}`;
}

function option(name) {
  const index = process.argv.indexOf(`--${name}`);
  return index > 0 ? process.argv[index + 1] : undefined;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const result = await packageServer({
    arch: option("arch"),
    version: option("version"),
  });
  console.log(result.archive);
}
