// The engine host on a Blame server: the app's engine host (EngineHost of
// @blame/agent-runtime) with its engine and harness, its story service and
// the Claude Code bridge, run in the server's own process. Its events go to
// every attached app; the desktop services its tools ask for run here or are
// asked of an app (server-desktop-services.ts). It keeps its sessions, the
// stories' ledger and the epics in the server's data folder.

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  EngineHost,
  desktopServices,
  harnessEnvironment,
  harnessServeArgs,
  type EngineApprovalChange,
  type EngineHostEvent,
  type EngineHostMethod,
} from "@blame/agent-runtime/engine";
import type { EngineHostInput } from "@blame/agent-runtime/engine-protocol";
import { engineBinary, harnessBinary } from "../main/engine/engine-binary.ts";
import { EngineHostRouter } from "../main/engine/engine-host-router.ts";
import { vmWorkspaceRoots } from "../main/engine/vm-engine.ts";
import { setupPath } from "../main/host-tool-path.ts";
import {
  serverDesktopRequest,
  type AskApp,
} from "./server-desktop-services.ts";
import {
  serverAgentPreview,
  type CloudAgentPreview,
} from "./server-agent-preview.ts";
import { DeviceCredentialStore } from "../main/device-credentials/device-credential-store.ts";
import { fileSecretStorage } from "./file-secret-storage.ts";
import type { ProjectMirrors } from "./project-mirrors.ts";

export type ServerEngineOptions = {
  /** packages/desktop: where the engine binaries of this checkout are found. */
  applicationPath: string;
  dataDirectory: string;
  version: string;
  ask: AskApp;
  emit(event: EngineHostEvent): void;
  onApproval?(change: EngineApprovalChange): void;
  log(line: string): void;
  /** A Cloud Sandbox's own preview, which its agent's tools drive here. */
  cloudPreview?: CloudAgentPreview;
  /**
   * The machine this host is for the stories that name one: this server's
   * `server:<id>` while it works for an app's API, none while it works for
   * its own.
   */
  storyRunner?(): string | undefined;
  /** The copies of the projects whose stories an app placed here. */
  mirrors?: ProjectMirrors;
};

export type ServerEngine = ReturnType<typeof startServerEngine>;

export function startServerEngine(options: ServerEngineOptions) {
  const lookup = {
    applicationPath: options.applicationPath,
    resourcesPath: options.applicationPath,
    packaged: false,
  };
  const binary = engineBinary(lookup);
  const harness = harnessBinary(lookup);
  // Which sessions run, and where: what the previews and git flows check.
  const activity = new EngineHostRouter();
  const nobody = { id: 0, isDestroyed: () => false, send: () => undefined };
  if ("missing" in binary || "missing" in harness) {
    const missing =
      "missing" in binary
        ? binary.missing
        : (harness as { missing: string }).missing;
    options.log(missing);
    return {
      call: async (): Promise<unknown> => {
        throw new Error(missing);
      },
      activeWorkspaces: () => [] as string[],
      shutdown: async () => undefined,
    };
  }
  for (const directory of ["engine", "claude-code", "github-cli"])
    mkdirSync(join(options.dataDirectory, directory), {
      recursive: true,
      mode: 0o700,
    });
  // The agent's browser and preview tools, for local previews.
  const agentPreview = serverAgentPreview(
    options.dataDirectory,
    options.cloudPreview,
  );
  const services = desktopServices(
    serverDesktopRequest({
      ask: options.ask,
      agentPreview,
      applicationPath: options.applicationPath,
      // Keys entered for this server ("on this device"), sealed with its key.
      deviceKeys: new DeviceCredentialStore(
        join(options.dataDirectory, "device-credentials"),
        fileSecretStorage(options.dataDirectory),
      ),
      mirrors: options.mirrors,
      cloudPreview: Boolean(options.cloudPreview),
    }),
  );
  const environment = {
    ...process.env,
    PATH: setupPath(),
    BLAME_GITHUB_CLI_DIR: join(options.dataDirectory, "github-cli"),
    BLAME_MCP_SETTINGS_PATH:
      process.env.BLAME_MCP_SETTINGS_PATH?.trim() ||
      join(options.dataDirectory, "mcp-settings.json"),
    BLAME_CLAUDE_CODE_STATE_DIR: join(options.dataDirectory, "claude-code"),
  };
  // The host reads them from its own environment, as in the app's utility process.
  Object.assign(process.env, environment);
  const host = new EngineHost({
    binary: binary.path,
    dataDir: join(options.dataDirectory, "engine"),
    storyLedgerFile: join(options.dataDirectory, "story-turns.json"),
    storyRunner: options.storyRunner,
    orchestratorStateFile: join(
      options.dataDirectory,
      "orchestrator-epics.json",
    ),
    clientVersion: options.version,
    harnessCommand: [harness.path, ...harnessServeArgs()],
    env: { ...environment, ...harnessEnvironment(process.execPath) },
    emit: (event) => {
      activity.route(event);
      options.emit(event);
    },
    desktop: services,
    onApproval: options.onApproval,
    ...(process.platform === "darwin"
      ? {
          vm: {
            workspaceRoots: vmWorkspaceRoots,
            hostAlias: "host.lima.internal",
            // The server installs the engine in the VM and says how to run it.
            prepare: async () => {
              const command = await services.prepareVmEngine!({});
              return { ...command, env: { ...process.env, ...command.env } };
            },
          },
        }
      : {}),
    catalogUrl: process.env.BLAME_MODELS_DEV_URL || undefined,
    onLog: ({ source, text }) => {
      if (source === "engine-stderr" || /threw|ignored/.test(text))
        options.log(`[engine] ${text}`);
    },
  });
  return {
    call(method: EngineHostMethod, input: unknown) {
      activity.observe(nobody, method, input as EngineHostInput<typeof method>);
      return host.call(method, input as never) as Promise<unknown>;
    },
    activeWorkspaces: () => activity.activeWorkspaces(),
    /** Ends running turns as interrupted and stops the engine. */
    /** Ends running turns as interrupted, then the engine and its browser stop. */
    shutdown: async () => {
      await host.call("shutdown", undefined as never);
      await agentPreview.close();
    },
  };
}
