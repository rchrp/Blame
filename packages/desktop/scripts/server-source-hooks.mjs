// Runs the Blame server from its TypeScript sources, for development and
// tests: `node --experimental-strip-types --import ./scripts/server-source-hooks.mjs
// src/server/blame-server.ts serve`. Main process sources import without
// extensions, as Vite resolves them; nothing here may load Electron.
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "electron" || specifier.startsWith("electron-"))
      throw new Error(`The Blame server loaded ${specifier}`);
    try {
      return next(specifier, context);
    } catch (error) {
      if (!specifier.startsWith(".")) throw error;
      for (const candidate of [`${specifier}.ts`, `${specifier}/index.ts`])
        try {
          return next(candidate, context);
        } catch {}
      throw error;
    }
  },
});
