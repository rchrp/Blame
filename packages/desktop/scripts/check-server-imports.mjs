import { readFile, stat } from "node:fs/promises";
import { builtinModules, createRequire } from "node:module";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseSync } from "vite";

// The Blame server (src/server/blame-server.ts) and the workspace server it
// runs (src/main/workspace-server.ts) run without Electron: the app's main
// process calls the workspace server, and the Blame server runs the same
// modules in plain Node. This follows every static and dynamic import
// its sources can load and fails on Electron (`electron`, `electron-log`,
// any `electron-*` package), on a workspace package that depends on
// Electron, and on an import it cannot follow. `import type` and
// `export type` are erased, so they may name Electron's types.

const desktop = fileURLToPath(new URL("../", import.meta.url));

// The Blame server's process, and the workspace server the app loads.
const entries = ["src/server/blame-server.ts", "src/main/workspace-server.ts"];

export async function checkServerImports(
  roots = entries.map((entry) => resolve(desktop, entry)),
) {
  const failures = [];
  const visited = new Set();
  const packages = new Set();
  const queue = [roots].flat();
  while (queue.length) {
    const path = queue.pop();
    if (visited.has(path)) continue;
    visited.add(path);
    const at = relative(process.cwd(), path);
    const source = await readFile(path, "utf8");
    for (const specifier of loadedSpecifiers(source, path, failures)) {
      if (builtin(specifier)) continue;
      if (specifier.startsWith(".")) {
        const target = await sourceFile(resolve(dirname(path), specifier));
        if (target) queue.push(target);
        else failures.push(`${at} imports ${specifier}, which is not a file`);
        continue;
      }
      const name = packageName(specifier);
      if (electronPackage(name))
        failures.push(`${at} imports ${specifier}, which needs Electron`);
      else packages.add(`${name}\0${path}`);
    }
  }
  for (const entry of packages) {
    const [name, importer] = entry.split("\0");
    if (!name.startsWith("@blame/")) continue;
    const dependencies = await workspaceDependencies(name, importer);
    const electron = dependencies.filter(electronPackage);
    if (electron.length)
      failures.push(
        `${relative(process.cwd(), importer)} imports ${name}, which depends on ${electron.join(", ")}`,
      );
  }
  if (failures.length)
    throw new Error(
      `The Blame server must run without Electron:\n${[...new Set(failures)].join("\n")}`,
    );
  return visited.size;
}

// What a module loads when it runs: type-only imports and exports are
// erased, an `import { type A }` is not (it still loads its module).
function loadedSpecifiers(source, path, failures) {
  const { errors, module } = parseSync(path, source, { sourceType: "module" });
  if (errors.length)
    throw new Error(`Cannot parse ${path}: ${errors[0].message}`);
  const typeOnly = (start) =>
    /^(import|export)\s+type\s/.test(source.slice(start));
  const specifiers = [
    ...module.staticImports
      .filter((entry) => !typeOnly(entry.start))
      .map((entry) => entry.moduleRequest.value),
    ...module.staticExports
      .filter((entry) => !typeOnly(entry.start))
      .flatMap((entry) =>
        entry.entries.flatMap((item) =>
          item.moduleRequest ? [item.moduleRequest.value] : [],
        ),
      ),
  ];
  for (const { moduleRequest } of module.dynamicImports) {
    const literal = /^(["'`])([^"'`$]+)\1$/.exec(
      source.slice(moduleRequest.start, moduleRequest.end),
    );
    if (literal) specifiers.push(literal[2]);
    else
      failures.push(
        `${relative(process.cwd(), path)} has a dynamic import this check cannot follow`,
      );
  }
  return specifiers;
}

// Sources import with and without their extension, as Vite resolves them.
async function sourceFile(path) {
  for (const candidate of [path, `${path}.ts`, resolve(path, "index.ts")]) {
    const found = await stat(candidate).catch(() => undefined);
    if (found?.isFile()) return candidate;
  }
  return undefined;
}

// A workspace package's manifest, found where Node looks for the package
// (its exports may not expose package.json).
async function workspaceDependencies(name, importer) {
  for (const directory of createRequire(importer).resolve.paths(name) ?? []) {
    const manifest = resolve(directory, name, "package.json");
    const text = await readFile(manifest, "utf8").catch(() => undefined);
    if (text) return Object.keys(JSON.parse(text).dependencies ?? {});
  }
  throw new Error(`Cannot find ${name} from ${importer}`);
}

function electronPackage(name) {
  return name === "electron" || name.startsWith("electron-");
}

function builtin(specifier) {
  const name = specifier.replace(/^node:/, "");
  return builtinModules.includes(name.split("/")[0]);
}

function packageName(specifier) {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const modules = await checkServerImports();
  console.log(`The Blame server loads ${modules} modules, none of Electron.`);
}
