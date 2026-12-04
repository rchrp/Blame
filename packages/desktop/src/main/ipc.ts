import { dirname, join } from "node:path";
import { cloudSandboxes } from "./engine/cloud-sandbox-previews.ts";
import { registerPreviewDevicesIpc } from "./ipc/preview-devices-ipc";
import {
  app,
  ipcMain,
  shell,
  systemPreferences,
  type BrowserWindow,
  type WebContents,
} from "electron";
import { openAttachment } from "./attachment-open";
import { installApplicationMenu } from "./application-menu";
import { registerAgentIpcHandlers } from "./agent-ipc";
import { agentOwnsWorkspace, engineGitFlowCall } from "./agent-workspaces";
import { engineBinary, harnessBinary } from "./engine/engine-binary";
import { engineDesktopServices } from "./engine/engine-desktop-services";
import {
  registerEngineIpcHandlers,
  storyServerForPath,
  storyServerPort,
  storyServers,
} from "./engine/engine-host-ipc";
import { registerStoryServerSetupIpc } from "./engine/story-server-setup";
import { registerAppearanceIpcHandlers } from "./appearance-ipc";
import { registerAgentScreenshotIpcHandlers } from "./ipc/agent-screenshots-ipc";
import { registerPreviewServingIpcHandlers } from "./ipc/preview-serving-ipc";
import { registerAgentGithubAccessIpcHandlers } from "./ipc/agent-github-access-ipc";
import { registerAgentImportIpcHandlers } from "./ipc/agent-import-ipc";
import { registerSkillsIpcHandlers } from "./skills/skills-ipc";
import { registerProjectAppIpcHandlers } from "./ipc/project-app-ipc";
import { registerGitIdentityIpcHandlers } from "./ipc/git-identity-ipc";
import { registerSpeechIpcHandlers } from "./ipc/speech-ipc";
import { deviceCredentialServices } from "./device-credentials/device-credential-service";
import { SpeechOwnKeyStore } from "./speech/speech-own-key-store";
import { registerBacklogStatusPipIpcHandlers } from "./backlog-status-pip-ipc";
import { registerCloudAuthIpcHandlers } from "./cloud-auth-ipc";
import { registerLocalApiIpcHandlers } from "./local-api/local-api-ipc";
import { LocalApiService } from "./local-api/local-api-service";
import { registerDesktopUpdateIpcHandlers } from "./desktop-update-ipc";
import { registerWhatsNewIpcHandlers } from "./whats-new-ipc";
import { DeployService } from "./deploy/deploy-service";
import { registerDeployIpcHandlers } from "./ipc/deploy-ipc";
import { registerMcpIpcHandlers } from "./mcp-ipc";
import { engineHostEnvironment } from "./engine/engine-host-environment";
import {
  registerPreviewBrowserIpcHandlers,
  releaseAgentPreviewSession,
} from "./preview-browser-ipc";
import { PreviewService } from "./preview-runtime/preview-service";
import { registerPreviewRuntimeIpcHandlers } from "./ipc/preview-runtime-ipc";
import type { DesktopBridgeGrant } from "./preview-browser/preview-bridge-grant";
import { registerGithubIssueIpcHandlers } from "./github-issue-ipc";
import { registerPrivacyIpcHandlers } from "./privacy-settings";
import { registerTerminalIpcHandlers } from "./terminal-ipc";
import { registerRunLogIpcHandlers } from "./run-log-ipc";
import { registerPreviewSurfacesIpc } from "./ipc/preview-surfaces-ipc";
import { configurePreviewVariables } from "./preview-environment/variables-store";
import { registerPreviewEnvironmentIpcHandlers } from "./ipc/preview-environment-ipc";
import { registerRuntimeIpcHandlers } from "./ipc/runtime-ipc";
import {
  blameServerRemote,
  linkBlameServer,
  serveBlameServer,
  serverLocalApiSession,
  serverPort,
} from "./blame-server-link";
import {
  prepareStoryAppTurn,
  stopStoryAppRuntime,
} from "./engine/engine-story-services";
import { registerWorkspaceIpcHandlers } from "./workspace-ipc";
import { callWorkspace } from "./workspace-client";

export type DesktopIpcOptions = {
  mainWindow(): BrowserWindow | undefined;
  // Any window showing the app, the status PiP aside.
  isAppWindow(sender: WebContents): boolean;
  packaged: boolean;
  registerCoreHandlers(): void;
  backlogStatusPip: {
    preloadPath: string;
    rendererFile: string;
    rendererUrl?: string;
  };
  // The engine host's utility process and where the engine keeps its data.
  engineHost: {
    modulePath: string;
    dataDir: string;
  };
  // The API this computer runs for use without an account.
  localApi: ConstructorParameters<typeof LocalApiService>[0];
  beforeInstall(): Promise<void>;
};

let previewService: PreviewService | undefined;
let localApi: Pick<LocalApiService, "session" | "shutdown"> | undefined;

/** Stops the local API; used on quit, once agents have stopped writing. */
export function shutdownLocalApi() {
  return localApi?.shutdown() ?? Promise.resolve();
}

/** Suspends the cloud previews this desktop started; used on quit. */
export function suspendStartedCloudPreviews() {
  return previewService?.suspendStarted() ?? Promise.resolve();
}

export function registerDesktopIpcHandlers(options: DesktopIpcOptions) {
  // Before anything else: a Blame server, if the app is connected to one,
  // runs the work the handlers below then hand it.
  linkBlameServer();
  // First: every request to the Blame Runtime goes through its power.
  registerRuntimeIpcHandlers();
  const setProjectMenuReady = installApplicationMenu();
  ipcMain.on("project-menu:ready", (event, ready: unknown) => {
    if (!options.isAppWindow(event.sender) || typeof ready !== "boolean")
      return;
    setProjectMenuReady(event.sender, ready);
  });
  registerAppearanceIpcHandlers({ isAppWindow: options.isAppWindow });
  const previews = new PreviewService(
    agentOwnsWorkspace,
    options.packaged,
  );
  previewService = previews;
  serveAppStoryParts(previews);
  const deploy = new DeployService(options.packaged);
  registerPreviewDevicesIpc({ isAppWindow: options.isAppWindow });
  registerPreviewSurfacesIpc({ service: previews, isAppWindow: options.isAppWindow });
  options.registerCoreHandlers();
  ipcMain.handle("shell:open-attachment", (event, input: unknown) => {
    if (!options.isAppWindow(event.sender)) throw new Error("Untrusted attachment request");
    return openAttachment(input);
  });
  ipcMain.handle("media:request-microphone", () => requestMicrophoneAccess());
  ipcMain.handle("media:open-microphone-settings", () =>
    openMicrophoneSettings(),
  );
  registerCloudAuthIpcHandlers({
    isAppWindow: options.isAppWindow,
    packaged: options.packaged,
  });
  // On another computer, the server's own API is the app's.
  localApi = blameServerRemote()
    ? { session: serverLocalApiSession, shutdown: async () => undefined }
    : new LocalApiService(options.localApi);
  configurePreviewVariables(
    join(dirname(options.localApi.dataDirectory), "preview-variables.json"),
    options.localApi.secrets,
  );
  registerLocalApiIpcHandlers({
    isAppWindow: options.isAppWindow,
    service: localApi,
  });
  registerBacklogStatusPipIpcHandlers({
    ...options.backlogStatusPip,
  });
  registerAgentIpcHandlers();
  registerEngineIpcHandlers({
    ...options.engineHost,
    binary: engineBinary({
      applicationPath: app.getAppPath(),
      resourcesPath: process.resourcesPath,
      packaged: app.isPackaged,
    }),
    harness: harnessBinary({
      applicationPath: app.getAppPath(),
      resourcesPath: process.resourcesPath,
      packaged: app.isPackaged,
    }),
    clientVersion: app.getVersion(),
    isAppWindow: options.isAppWindow,
    environment: engineHostEnvironment(),
    // A session's preview browsers stay open while it works.
    onActivity: ({ session, running }) => {
      if (running) return;
      releaseAgentPreviewSession(session);
      // The turn's component previews end with it: files, then servers.
      void import("./component-preview/component-preview-agent").then(
        ({ endSessionComponentPreviews }) =>
          endSessionComponentPreviews(session),
      );
    },
    desktop: engineDesktopServices(previews),
    storyServers: {
      file: join(app.getPath("userData"), "servers.json"),
      cloud: cloudSandboxes(previews),
    },
    prepareCall: (method, input, call) =>
      engineGitFlowCall(method, input, call, (worktree) =>
        previews.syncBarrier(worktree),
      ),
  });
  registerStoryServerSetupIpc({
    isAppWindow: options.isAppWindow,
    servers: storyServers,
  });
  registerPreviewServingIpcHandlers({ isAppWindow: options.isAppWindow });
  registerPreviewRuntimeIpcHandlers({
    isAppWindow: options.isAppWindow,
    service: previews,
    woken: (storyId) => storyServers()?.woken(storyId),
  });
  registerDeployIpcHandlers({
    isAppWindow: options.isAppWindow,
    service: deploy,
  });
  registerPreviewBrowserIpcHandlers({
    bridgeGrant: (source) =>
      source.kind === "cloud"
        ? previews.bridgeGrant(source.sessionId)
        : callWorkspace("workspace.localPreviewBridgeGrant", {
            worktree: source.worktree,
          }).then((grant) => throughServerPorts(grant, source.worktree)),
  });
  registerAgentScreenshotIpcHandlers({ isAppWindow: options.isAppWindow });
  registerProjectAppIpcHandlers({ isAppWindow: options.isAppWindow });
  registerGitIdentityIpcHandlers({ isAppWindow: options.isAppWindow });
  registerAgentGithubAccessIpcHandlers({ isAppWindow: options.isAppWindow });
  registerSpeechIpcHandlers({
    isAppWindow: options.isAppWindow,
    deviceProviderKey: async () =>
      (
        await deviceCredentialServices.deviceCredentialResolve({
          providerId: "openrouter",
        })
      )?.apiKey || undefined,
    store: new SpeechOwnKeyStore(
      join(dirname(options.localApi.dataDirectory), "speech"),
      options.localApi.secrets,
    ),
  });
  registerPreviewEnvironmentIpcHandlers({ isAppWindow: options.isAppWindow });
  registerMcpIpcHandlers();
  registerAgentImportIpcHandlers({ isAppWindow: options.isAppWindow });
  registerSkillsIpcHandlers({ isAppWindow: options.isAppWindow });
  registerTerminalIpcHandlers();
  registerRunLogIpcHandlers();
  registerPrivacyIpcHandlers();
  registerGithubIssueIpcHandlers({ isAppWindow: options.isAppWindow });
  registerDesktopUpdateIpcHandlers({ beforeInstall: options.beforeInstall });
  registerWhatsNewIpcHandlers();
  registerWorkspaceIpcHandlers({
    beforeGitWrite: (worktree) => previews.syncBarrier(worktree),
  });
}

// macOS asks once. After a refusal it answers "denied" without showing
// anything again, so the app offers to open the Microphone settings.
async function requestMicrophoneAccess() {
  if (process.platform !== "darwin") return true;
  const status = systemPreferences.getMediaAccessStatus("microphone");
  if (status === "granted") return true;
  if (status === "denied" || status === "restricted") return false;
  try {
    return await systemPreferences.askForMediaAccess("microphone");
  } catch {
    return false;
  }
}

function openMicrophoneSettings() {
  if (process.platform === "darwin") {
    return shell.openExternal(
      "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
    );
  }
  if (process.platform === "win32") {
    return shell.openExternal("ms-settings:privacy-microphone");
  }
}

// A Blame server runs the stories; their cloud previews, devices and GitHub
// access are still the app's, so the server asks for these parts.
function serveAppStoryParts(previews: PreviewService) {
  serveBlameServer("app.prepareStoryTurn", async (input) => {
    await prepareStoryAppTurn(previews, input as never);
    return null;
  });
  serveBlameServer("app.stopStoryRuntime", async (input) => {
    await stopStoryAppRuntime(previews, input as never);
    return null;
  });
  serveBlameServer("app.syncBarrier", async (input) => {
    const { worktree } = (input ?? {}) as { worktree?: unknown };
    await previews.syncBarrier(String(worktree ?? ""));
    return null;
  });
}

// A preview on another computer is reached through SSH: each route's own
// port, forwarded here. The page keeps the server's localhost port.
async function throughServerPorts(grant: DesktopBridgeGrant, worktree: string) {
  // The whole app on a server, or one story on a server the person added.
  const forward = blameServerRemote()
    ? serverPort
    : storyServerForPath(worktree)
      ? (port: number) => storyServerPort(worktree, port)!
      : undefined;
  if (!forward) return grant;
  const routes = await Promise.all(
    grant.routes.map(async (route) => {
      const url = new URL(route.providerUrl);
      url.port = String(await forward(Number(url.port)));
      return { ...route, providerUrl: url.toString() };
    }),
  );
  return { ...grant, routes };
}
