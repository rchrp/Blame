// Builds the Blame server's process (src/server/blame-server.ts) into one
// Node module, out/server/blame-server.mjs: the sources bundled, every
// package (the workspace's included, whose prompts and assets sit beside
// their modules) left to node_modules, as electron-vite does for the main
// process. `node out/server/blame-server.mjs serve` runs it.
import { fileURLToPath } from "node:url";
import { build } from "vite";

const desktop = fileURLToPath(new URL("../", import.meta.url));

await build({
  configFile: false,
  root: desktop,
  logLevel: "warn",
  ssr: { external: true },
  build: {
    ssr: "src/server/blame-server.ts",
    outDir: "out/server",
    emptyOutDir: true,
    target: "node24",
    minify: false,
    sourcemap: false,
    rolldownOptions: {
      output: { entryFileNames: "blame-server.mjs", format: "es" },
    },
  },
});
