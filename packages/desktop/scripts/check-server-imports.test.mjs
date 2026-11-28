import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { checkServerImports } from "./check-server-imports.mjs";

async function tree(files) {
  const root = await mkdtemp(join(tmpdir(), "blame-server-imports-"));
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return root;
}

test("the workspace server may name Electron's types, never load it", async () => {
  const root = await tree({
    "src/server.ts": [
      'import type { WebContents } from "electron";',
      'export type { Session } from "electron";',
      'import { run } from "./run";',
      'export { files } from "./files/index.ts";',
      'export const later = () => import("./later.ts");',
      "export type Window = WebContents;",
      "run();",
    ].join("\n"),
    "src/run.ts":
      'import { join } from "node:path";\nexport const run = () => join("a");',
    "src/files/index.ts": "export const files = [];",
    "src/later.ts": 'import YAML from "yaml";\nexport default YAML;',
  });
  try {
    assert.equal(await checkServerImports(join(root, "src/server.ts")), 4);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Electron, its packages and imports the check cannot follow fail it", async () => {
  const root = await tree({
    "src/server.ts": [
      'import "./log";',
      'import { type BrowserWindow } from "electron";',
      "export const open = (name: string) => import(`./${name}.ts`);",
      'import { gone } from "./gone";',
      "export type Window = BrowserWindow;",
      "gone();",
    ].join("\n"),
    "src/log.ts": 'import log from "electron-log";\nexport default log;',
  });
  try {
    await assert.rejects(
      checkServerImports(join(root, "src/server.ts")),
      (error) => {
        assert.match(
          error.message,
          /server\.ts imports electron, which needs Electron/,
        );
        assert.match(
          error.message,
          /log\.ts imports electron-log, which needs Electron/,
        );
        assert.match(error.message, /dynamic import this check cannot follow/);
        assert.match(error.message, /imports \.\/gone, which is not a file/);
        return true;
      },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a workspace package that depends on Electron fails it", async () => {
  const root = await tree({
    "src/server.ts": 'import { window } from "@blame/shell";\nwindow();',
    "node_modules/@blame/shell/package.json": JSON.stringify({
      name: "@blame/shell",
      exports: { ".": "./index.js" },
      dependencies: { "electron-window-state": "5.0.3" },
    }),
    "node_modules/@blame/shell/index.js": "export const window = () => {};",
  });
  try {
    await assert.rejects(
      checkServerImports(join(root, "src/server.ts")),
      /imports @blame\/shell, which depends on electron-window-state/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
