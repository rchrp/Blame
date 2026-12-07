import { createPreviewTerminalClient } from "./preview-terminal-client";
import { opaqueWindowArgument } from "../main/window-blur";
import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import type { EngineHostEvent } from "@blame/agent-runtime/engine-protocol";
import type { RuntimeProgress } from "@blame/app";
import type { BlameDesktopApi } from "./types";

type AuthCallback = Parameters<BlameDesktopApi["auth"]["onCallback"]>[0];
type AuthCallbackResult = Parameters<AuthCallback>[0];
type AuthCallbackDelivery = {
  id: number;
  result: AuthCallbackResult;
};

type EngineEventListener = Parameters<BlameDesktopApi["engine"]["follow"]>[1];
type EngineActivityListener = Parameters<BlameDesktopApi["engine"]["onActivity"]>[0];
type EnginePlanListener = Parameters<BlameDesktopApi["engine"]["onPlan"]>[0];
type EngineStoryListener = Parameters<BlameDesktopApi["engine"]["onStory"]>[0];
type EngineEpicListener = Parameters<
  NonNullable<BlameDesktopApi["engine"]["onEpic"]>
>[0];
// One listener for every engine event this window gets, dispatched here.
const engineFollowers = new Map<string, EngineEventListener>();
const engineActivityListeners = new Set<EngineActivityListener>();
const enginePlanListeners = new Set<EnginePlanListener>();
const engineStoryListeners = new Set<EngineStoryListener>();
const engineEpicListeners = new Set<EngineEpicListener>();
ipcRenderer.on("engine:event", (_event, value: EngineHostEvent) => {
  if (value.type === "follow") engineFollowers.get(value.subscription)?.(value.event);
  else if (value.type === "plan") for (const listener of enginePlanListeners) listener(value);
  else if (value.type === "activity")
    for (const listener of engineActivityListeners) listener(value);
  else if (value.type === "epic") for (const listener of engineEpicListeners) listener(value);
  else for (const listener of engineStoryListeners) listener(value);
});

const authCallbacks = new Set<AuthCallback>();
const deliveredAuthCallbackIds = new Set<number>();

function invokeRuntimeOperation(
  channel: string,
  onProgress?: (progress: RuntimeProgress) => void,
  kind?: string,
) {
  const operationId = globalThis.crypto.randomUUID();
  const progressChannel = `workspace:runtime-progress:${operationId}`;
  const handler = (_event: unknown, progress: RuntimeProgress) =>
    onProgress?.(progress);
  if (onProgress) ipcRenderer.on(progressChannel, handler);
  return ipcRenderer.invoke(channel, { kind, operationId }).finally(() => {
    if (onProgress) ipcRenderer.removeListener(progressChannel, handler);
  });
}

function invokeDeploy(
  input: Parameters<BlameDesktopApi["deploy"]["start"]>[0],
  onProgress?: Parameters<BlameDesktopApi["deploy"]["start"]>[1],
) {
  const progressChannel = `deploy:progress:${input.operationId}`;
  const handler = (
    _event: unknown,
    progress: Parameters<NonNullable<typeof onProgress>>[0],
  ) => onProgress?.(progress);
  if (onProgress) ipcRenderer.on(progressChannel, handler);
  return ipcRenderer.invoke("deploy:start", input).finally(() => {
    if (onProgress) ipcRenderer.removeListener(progressChannel, handler);
  });
}

function deliverAuthCallback(value: unknown) {
  if (!isAuthCallbackDelivery(value) || authCallbacks.size === 0) return;
  if (deliveredAuthCallbackIds.has(value.id)) {
    ipcRenderer.send("auth:callback-received", value.id);
    return;
  }
  deliveredAuthCallbackIds.add(value.id);
  try {
    for (const callback of authCallbacks) callback(value.result);
  } finally {
    ipcRenderer.send("auth:callback-received", value.id);
  }
}

function isAuthCallbackDelivery(value: unknown): value is AuthCallbackDelivery {
  if (!value || typeof value !== "object") return false;
  const delivery = value as Partial<AuthCallbackDelivery>;
  return Number.isSafeInteger(delivery.id) && Boolean(delivery.result);
}

ipcRenderer.on("auth:callback", (_event, delivery) => {
  deliverAuthCallback(delivery);
});

const api: BlameDesktopApi = {
  previewDevices: {
    availability: (scope) =>
      ipcRenderer.invoke("preview-devices:availability", scope),
    state: (scope) => ipcRenderer.invoke("preview-devices:state", scope),
    start: (scope) => ipcRenderer.invoke("preview-devices:start", scope),
    action: (scope, args) =>
      ipcRenderer.invoke("preview-devices:action", scope, args),
    channel: (scope) => ipcRenderer.invoke("preview-devices:channel", scope),
    prerequisite: (scope, id) =>
      ipcRenderer.invoke("preview-devices:prerequisite", scope, id),
    stop: (input) => ipcRenderer.invoke("preview-devices:stop", input),
  },
  previewSurfaces: {
    enabled: () => ipcRenderer.invoke("preview-surfaces:enabled"),
    open: (scope) => ipcRenderer.invoke("preview-surfaces:open", scope),
    action: (scope, args) =>
      ipcRenderer.invoke("preview-surfaces:action", scope, args),
  },
  previewTerminal: createPreviewTerminalClient(ipcRenderer),
  auth: {
    request: (input) => ipcRenderer.invoke("cloud-auth:request", input),
    ready: () => {
      void ipcRenderer
        .invoke("auth:renderer-ready")
        .then(deliverAuthCallback)
        .catch(() => undefined);
    },
    onCallback: (callback) => {
      authCallbacks.add(callback);
      return () => authCallbacks.delete(callback);
    },
  },
  localApi: {
    session: () => ipcRenderer.invoke("local-api:session"),
  },
  billing: {
    ready: () => ipcRenderer.send("billing:renderer-ready"),
    onRefreshLicense: (callback) => {
      const handler = () => callback();
      ipcRenderer.on("billing:refresh-license", handler);
      return () =>
        ipcRenderer.removeListener("billing:refresh-license", handler);
    },
  },
  deploy: {
    configure: (connection) =>
      ipcRenderer.invoke("deploy:configure", connection),
    disconnect: () => ipcRenderer.invoke("deploy:disconnect"),
    preflight: (input) => ipcRenderer.invoke("deploy:preflight", input),
    start: (input, onProgress) => invokeDeploy(input, onProgress),
  },
  privacy: {
    get: () => ipcRenderer.invoke("privacy:get"),
    set: (preferences) => ipcRenderer.invoke("privacy:set", preferences),
  },
  whatsNew: {
    current: () => ipcRenderer.invoke("whats-new:current"),
    dismiss: (version) => ipcRenderer.invoke("whats-new:dismiss", version),
    onAvailable: (callback) => {
      const handler = (
        _event: unknown,
        notes: Parameters<typeof callback>[0],
      ) => callback(notes);
      ipcRenderer.on("whats-new:available", handler);
      return () => ipcRenderer.removeListener("whats-new:available", handler);
    },
    pending: () => ipcRenderer.invoke("whats-new:get"),
  },
  mcp: {
    authorize: (name) => ipcRenderer.invoke("mcp:authorize", name),
    disconnectOAuth: (name) => ipcRenderer.invoke("mcp:disconnect-oauth", name),
    detachCloud: (userId) => ipcRenderer.invoke("mcp:detach-cloud", userId),
    list: () => ipcRenderer.invoke("mcp:list"),
    mergeCloud: (userId, servers) =>
      ipcRenderer.invoke("mcp:merge-cloud", userId, servers),
    recovery: () => ipcRenderer.invoke("mcp:recovery"),
    dismissRecovery: () => ipcRenderer.invoke("mcp:dismiss-recovery"),
    save: (server, previousName) =>
      ipcRenderer.invoke("mcp:save", server, previousName),
    remove: (name) => ipcRenderer.invoke("mcp:remove", name),
    setEnabled: (name, enabled) =>
      ipcRenderer.invoke("mcp:set-enabled", name, enabled),
  },
  openDirectoryPicker: (options) =>
    ipcRenderer.invoke("dialog:open-directory", options),
  requestMicrophoneAccess: () => ipcRenderer.invoke("media:request-microphone"),
  openMicrophoneSettings: () =>
    ipcRenderer.invoke("media:open-microphone-settings"),
  openExternalLink: (url) => ipcRenderer.send("shell:open-external", url),
  reportIssue: (report) => ipcRenderer.invoke("github-issue:open", report),
  openPath: (path) => ipcRenderer.invoke("shell:open-path", path),
  openAttachment: (input) => ipcRenderer.invoke("shell:open-attachment", input),
  backlogStatusPip: {
    onRequest: (callback) => {
      const handler = (
        _event: unknown,
        request: Parameters<typeof callback>[0],
      ) => callback(request);
      ipcRenderer.on("backlog-status-pip:request", handler);
      return () =>
        ipcRenderer.removeListener("backlog-status-pip:request", handler);
    },
    onSnapshot: (callback) => {
      const handler = (
        _event: unknown,
        snapshot: Parameters<typeof callback>[0],
      ) => callback(snapshot);
      ipcRenderer.on("backlog-status-pip:snapshot", handler);
      // The window may start listening after the first snapshot was sent:
      // ask for the latest one so it never waits on a story change.
      void ipcRenderer
        .invoke("backlog-status-pip:latest-snapshot")
        .then((snapshot) => {
          if (snapshot !== undefined) callback(snapshot);
        });
      return () =>
        ipcRenderer.removeListener("backlog-status-pip:snapshot", handler);
    },
    open: () => ipcRenderer.invoke("backlog-status-pip:open"),
    publish: (snapshot) =>
      ipcRenderer.send("backlog-status-pip:snapshot", snapshot),
    request: (input) => ipcRenderer.invoke("backlog-status-pip:request", input),
    close: () => ipcRenderer.send("backlog-status-pip:close"),
    setMode: (input) =>
      ipcRenderer.invoke("backlog-status-pip:set-mode", input),
  },
  securityAudits: {
    map: (input) => ipcRenderer.invoke("security-audits:map", input),
  },
  platform: process.platform,
  opaqueWindow: process.argv.includes(opaqueWindowArgument),
  appearance: {
    setTheme: (theme) => ipcRenderer.invoke("appearance:set-theme", theme),
  },
  systemNotifications: {
    show: (input) => ipcRenderer.invoke("notifications:show", input),
    onClick: (callback) => {
      const handler = (
        _event: unknown,
        target: Parameters<typeof callback>[0],
      ) => callback(target);
      ipcRenderer.on("notifications:clicked", handler);
      return () => ipcRenderer.removeListener("notifications:clicked", handler);
    },
  },
  appStatus: {
    setActivity: (input) => ipcRenderer.invoke("app:set-activity", input),
    requestAttention: () => ipcRenderer.invoke("app:request-attention"),
  },
  updates: {
    check: () => ipcRenderer.invoke("updates:check"),
    download: () => ipcRenderer.invoke("updates:download"),
    getStatus: () => ipcRenderer.invoke("updates:get-status"),
    install: () => ipcRenderer.invoke("updates:install"),
    onStatus: (callback) => {
      const handler = (
        _event: unknown,
        status: Parameters<typeof callback>[0],
      ) => callback(status);
      ipcRenderer.on("updates:status", handler);
      return () => ipcRenderer.removeListener("updates:status", handler);
    },
    setChannel: (channel) => ipcRenderer.invoke("updates:set-channel", channel),
  },
  projectApp: {
    inspectPort: (input) =>
      ipcRenderer.invoke("project-app:inspect-port", input),
    onRequest: (callback) => {
      const handler = (
        _event: unknown,
        request: Parameters<typeof callback>[0],
      ) => callback(request);
      ipcRenderer.on("project-app:request", handler);
      return () => ipcRenderer.removeListener("project-app:request", handler);
    },
    respond: (id, result) =>
      ipcRenderer.invoke("project-app:respond", { id, result }),
  },
  gitIdentity: {
    read: (input) => ipcRenderer.invoke("git-identity:read", input),
    save: (input) => ipcRenderer.invoke("git-identity:save", input),
  },
  speechKey: {
    status: () => ipcRenderer.invoke("speech-key:status"),
    save: (input) => ipcRenderer.invoke("speech-key:save", input),
    remove: () => ipcRenderer.invoke("speech-key:remove"),
    useProviderKey: (connection) =>
      ipcRenderer.invoke("speech-key:use-provider-key", connection),
    test: () => ipcRenderer.invoke("speech-key:test"),
    transcribe: (input) => ipcRenderer.invoke("speech-key:transcribe", input),
  },
  projectWindows: {
    onMenuAction: (callback) => {
      const handler = (_event: unknown, action: "new" | "open") =>
        callback(action);
      ipcRenderer.on("project-menu:action", handler);
      ipcRenderer.send("project-menu:ready", true);
      return () => {
        ipcRenderer.removeListener("project-menu:action", handler);
        ipcRenderer.send("project-menu:ready", false);
      };
    },
    focusProject: (path) => ipcRenderer.invoke("window:focus-project", path),
    openProject: (path) => ipcRenderer.invoke("window:open-project", path),
    reportProject: (path) => ipcRenderer.send("window:report-project", path),
  },
  windowControls: {
    close: () => ipcRenderer.send("window:close"),
    isFocused: () => ipcRenderer.invoke("window:is-focused"),
    isMaximized: () => ipcRenderer.invoke("window:is-maximized"),
    minimize: () => ipcRenderer.invoke("window:minimize"),
    onMaximized: (callback) => {
      const handler = (_event: unknown, maximized: boolean) =>
        callback(maximized);
      ipcRenderer.on("window:maximized", handler);
      return () => ipcRenderer.removeListener("window:maximized", handler);
    },
    onFocused: (callback) => {
      const handler = (_event: unknown, focused: boolean) => callback(focused);
      ipcRenderer.on("window:focused", handler);
      return () => ipcRenderer.removeListener("window:focused", handler);
    },
    setButtonsOffset: (x, y) =>
      ipcRenderer.send("window:set-buttons-offset", x, y),
    setButtonsVisible: (visible) =>
      ipcRenderer.send("window:set-buttons-visible", visible),
    setPresentation: (input) =>
      ipcRenderer.invoke("window:set-presentation", input),
    toggleMaximize: () => ipcRenderer.invoke("window:toggle-maximize"),
  },
  previewServing: {
    getReviewBuilds: (input) =>
      ipcRenderer.invoke("preview-serving:get-review-builds", input),
    setReviewBuilds: (input) =>
      ipcRenderer.invoke("preview-serving:set-review-builds", input),
  },
  agentGithubAccess: {
    getLevel: (input) => ipcRenderer.invoke("agent-github-access:get", input),
    setLevel: (input) => ipcRenderer.invoke("agent-github-access:set", input),
  },
  agentImport: {
    apply: (choices) => ipcRenderer.invoke("agent-import:apply", choices),
    scan: () => ipcRenderer.invoke("agent-import:scan"),
  },
  skills: {
    list: (input) => ipcRenderer.invoke("skills:list", input),
    read: (file) => ipcRenderer.invoke("skills:read", file),
    create: (draft) => ipcRenderer.invoke("skills:create", draft),
    update: (file, draft) => ipcRenderer.invoke("skills:update", file, draft),
    remove: (file) => ipcRenderer.invoke("skills:remove", file),
    setEnabled: (file, enabled) =>
      ipcRenderer.invoke("skills:set-enabled", file, enabled),
    setSync: (file, sync) => ipcRenderer.invoke("skills:set-sync", file, sync),
    reveal: (file) => ipcRenderer.invoke("skills:reveal", file),
    preview: (input) => ipcRenderer.invoke("skills:preview", input),
    pickLocal: () => ipcRenderer.invoke("skills:pick-local"),
    install: (input) => ipcRenderer.invoke("skills:install", input),
    checkUpdate: (file) => ipcRenderer.invoke("skills:check-update", file),
    updateFromSource: (file) =>
      ipcRenderer.invoke("skills:update-from-source", file),
    mergeCloud: (userId, skills) =>
      ipcRenderer.invoke("skills:merge-cloud", userId, skills),
    confirmCloud: (userId, merge) =>
      ipcRenderer.invoke("skills:confirm-cloud", userId, merge),
    detachCloud: (userId) => ipcRenderer.invoke("skills:detach-cloud", userId),
  },
  previewEnvironment: {
    describe: (input) =>
      ipcRenderer.invoke("preview-environment:describe", input),
    set: (input) => ipcRenderer.invoke("preview-environment:set", input),
    dismissRequest: (input) =>
      ipcRenderer.invoke("preview-environment:dismiss-request", input),
  },
  agentScreenshots: {
    cache: (input) => ipcRenderer.invoke("agent-screenshots:cache", input),
    copy: (input) => ipcRenderer.invoke("agent-screenshots:copy", input),
    saveAs: (input) => ipcRenderer.invoke("agent-screenshots:save-as", input),
    delete: (input) => ipcRenderer.invoke("agent-screenshots:delete", input),
    list: (input) => ipcRenderer.invoke("agent-screenshots:list", input),
    read: (input) => ipcRenderer.invoke("agent-screenshots:read", input),
  },
  previewBrowser: {
    capture: (input) => ipcRenderer.invoke("preview-browser:capture", input),
    create: (input) => ipcRenderer.invoke("preview-browser:create", input),
    destroy: (input) => ipcRenderer.invoke("preview-browser:destroy", input),
    load: (input) => ipcRenderer.invoke("preview-browser:load", input),
    onState: (input, callback) => {
      const channel = `preview-browser:state:${input.id}`;
      const handler = (
        _event: unknown,
        state: Parameters<typeof callback>[0],
      ) => callback(state);
      ipcRenderer.on(channel, handler);
      return () => ipcRenderer.removeListener(channel, handler);
    },
    reload: (input) => ipcRenderer.invoke("preview-browser:reload", input),
    setDevtoolsScope: (input) =>
      ipcRenderer.invoke("preview-browser:set-devtools-scope", input),
    setBounds: (input) =>
      ipcRenderer.invoke("preview-browser:set-bounds", input),
  },
  previewRuntime: {
    configure: (connection) =>
      ipcRenderer.invoke("preview-runtime:configure", connection),
    disconnect: () => ipcRenderer.invoke("preview-runtime:disconnect"),
    create: (input) => ipcRenderer.invoke("preview-runtime:create", input),
    get: (input) => ipcRenderer.invoke("preview-runtime:get", input),
    findForUserStory: (input) =>
      ipcRenderer.invoke("preview-runtime:find-for-story", input),
    openExternal: (input) =>
      ipcRenderer.invoke("preview-runtime:open-external", input),
    command: (input) => ipcRenderer.invoke("preview-runtime:command", input),
    syncIn: (input) => ipcRenderer.invoke("preview-runtime:sync-in", input),
    syncOut: (input) => ipcRenderer.invoke("preview-runtime:sync-out", input),
    syncStatus: (input) =>
      ipcRenderer.invoke("preview-runtime:sync-status", input),
    onEvent: (input, callback, onError) => {
      let active = true;
      const subscriptionId = globalThis.crypto.randomUUID();
      const eventChannel = `preview-runtime:event:${subscriptionId}`;
      const errorChannel = `preview-runtime:error:${subscriptionId}`;
      const eventHandler = (
        _event: unknown,
        value: Parameters<typeof callback>[0],
      ) => callback(value);
      const errorHandler = (_event: unknown, message: string) =>
        onError?.(message);
      ipcRenderer.on(eventChannel, eventHandler);
      ipcRenderer.on(errorChannel, errorHandler);
      void ipcRenderer
        .invoke("preview-runtime:subscribe", {
          ...input,
          subscriptionId,
        })
        .catch((error) => {
          if (active) onError?.(preloadErrorMessage(error));
        });
      return () => {
        active = false;
        ipcRenderer.removeListener(eventChannel, eventHandler);
        ipcRenderer.removeListener(errorChannel, errorHandler);
        void ipcRenderer
          .invoke("preview-runtime:unsubscribe", { subscriptionId })
          .catch(() => undefined);
      };
    },
    onLog: (input, callback, onError) => {
      let active = true;
      const subscriptionId = globalThis.crypto.randomUUID();
      const eventChannel = `preview-runtime:log:${subscriptionId}`;
      const errorChannel = `preview-runtime:error:${subscriptionId}`;
      const eventHandler = (
        _event: unknown,
        value: Parameters<typeof callback>[0],
      ) => callback(value);
      const errorHandler = (_event: unknown, message: string) =>
        onError?.(message);
      ipcRenderer.on(eventChannel, eventHandler);
      ipcRenderer.on(errorChannel, errorHandler);
      void ipcRenderer
        .invoke("preview-runtime:subscribe-logs", {
          ...input,
          subscriptionId,
        })
        .catch((error) => {
          if (active) onError?.(preloadErrorMessage(error));
        });
      return () => {
        active = false;
        ipcRenderer.removeListener(eventChannel, eventHandler);
        ipcRenderer.removeListener(errorChannel, errorHandler);
        void ipcRenderer
          .invoke("preview-runtime:unsubscribe", { subscriptionId })
          .catch(() => undefined);
      };
    },
  },
  workspace: {
    pathExists: (input) => ipcRenderer.invoke("workspace:path-exists", input),
    listDirectory: (input) =>
      ipcRenderer.invoke("workspace:list-directory", input),
    readFile: (input) => ipcRenderer.invoke("workspace:read-file", input),
    searchFiles: (input) => ipcRenderer.invoke("workspace:search-files", input),
    gitDiff: (input) => ipcRenderer.invoke("workspace:git-diff", input),
    gitDiffStats: (input) =>
      ipcRenderer.invoke("workspace:git-diff-stats", input),
    gitDiffBetween: (input) =>
      ipcRenderer.invoke("workspace:git-diff-between", input),
    gitDiffFrom: (input) =>
      ipcRenderer.invoke("workspace:git-diff-from", input),
    gitSnapshot: (input) => ipcRenderer.invoke("workspace:git-snapshot", input),
    gitStatus: (input) => ipcRenderer.invoke("workspace:git-status", input),
    gitCommitCount: (input) =>
      ipcRenderer.invoke("workspace:git-commit-count", input),
    gitLog: (input) => ipcRenderer.invoke("workspace:git-log", input),
    gitFileDiff: (input) =>
      ipcRenderer.invoke("workspace:git-file-diff", input),
    gitCommitDiff: (input) =>
      ipcRenderer.invoke("workspace:git-commit-diff", input),
    gitConflictFile: (input) =>
      ipcRenderer.invoke("workspace:git-conflict-file", input),
    gitAcceptConflictFile: (input) =>
      ipcRenderer.invoke("workspace:git-accept-conflict-file", input),
    gitResolveConflictFile: (input) =>
      ipcRenderer.invoke("workspace:git-resolve-conflict-file", input),
    gitAbortConflict: (input) =>
      ipcRenderer.invoke("workspace:git-abort-conflict", input),
    gitContinueConflict: (input) =>
      ipcRenderer.invoke("workspace:git-continue-conflict", input),
    gitStageFiles: (input) =>
      ipcRenderer.invoke("workspace:git-stage-files", input),
    gitUnstageFiles: (input) =>
      ipcRenderer.invoke("workspace:git-unstage-files", input),
    gitRollbackFiles: (input) =>
      ipcRenderer.invoke("workspace:git-rollback-files", input),
    gitDeleteFiles: (input) =>
      ipcRenderer.invoke("workspace:git-delete-files", input),
    gitCommit: (input) => ipcRenderer.invoke("workspace:git-commit", input),
    gitPush: (input) => ipcRenderer.invoke("workspace:git-push", input),
    gitBranches: (input) =>
      ipcRenderer.invoke("workspace:git-branches", input),
    gitTrackBranch: (input) =>
      ipcRenderer.invoke("workspace:git-track-branch", input),
    gitPublishBranch: (input) =>
      ipcRenderer.invoke("workspace:git-publish-branch", input),
    listGitDirectory: (input) =>
      ipcRenderer.invoke("workspace:list-git-directory", input),
    readGitFile: (input) =>
      ipcRenderer.invoke("workspace:read-git-file", input),
    gitRepositoryFingerprint: (input) =>
      ipcRenderer.invoke("workspace:git-repository-fingerprint", input),
    gitRepositoryIdentity: (input) =>
      ipcRenderer.invoke("workspace:git-repository-identity", input),
    ensureGitRepository: (input) =>
      ipcRenderer.invoke("workspace:ensure-git-repository", input),
    cloneRepository: (input) =>
      ipcRenderer.invoke("workspace:clone-repository", input),
    cancelRepositoryClone: (input) =>
      ipcRenderer.invoke("workspace:cancel-clone-repository", input),
    prepareNewProject: (input) =>
      ipcRenderer.invoke("workspace:prepare-new-project", input),
    finishNewProject: (input) =>
      ipcRenderer.invoke("workspace:finish-new-project", input),
    createWorktree: (input) =>
      ipcRenderer.invoke("workspace:create-worktree", input),
    checkHostDependencies: (input) =>
      ipcRenderer.invoke("workspace:check-host-dependencies", input),
    databaseEvidence: (input) =>
      ipcRenderer.invoke("preview-environment:database-evidence", input),
    prepareProjectPreview: (input) =>
      ipcRenderer.invoke("workspace:prepare-project-preview", input),
    runProjectSetup: (input) =>
      ipcRenderer.invoke("workspace:run-project-setup", input),
    collectProjectInitializationDiagnostics: (input) =>
      ipcRenderer.invoke(
        "workspace:collect-project-initialization-diagnostics",
        input,
      ),
    stopProjectSetup: (input) =>
      ipcRenderer.invoke("workspace:stop-project-setup", input),
    removeWorktree: (input) =>
      ipcRenderer.invoke("workspace:remove-worktree", input),
    resolveProjectPreviewUrl: (input) =>
      ipcRenderer.invoke("workspace:resolve-project-preview-url", input),
    ensureProjectPreviewUrl: (input) =>
      ipcRenderer.invoke("workspace:ensure-project-preview-url", input),
    runtimeStatus: () => ipcRenderer.invoke("workspace:get-runtime-status"),
    ensureRuntimeReady: (onProgress, kind) =>
      invokeRuntimeOperation(
        "workspace:ensure-runtime-ready",
        onProgress,
        kind,
      ),
    runtimeOperationState: () =>
      ipcRenderer.invoke("workspace:get-runtime-operation"),
    onRuntimeOperation: (callback) => {
      const handler = (
        _event: unknown,
        event: Parameters<typeof callback>[0],
      ) => callback(event);
      ipcRenderer.on("workspace:runtime-operation", handler);
      return () =>
        ipcRenderer.removeListener("workspace:runtime-operation", handler);
    },
    cancelRuntimeInstall: () =>
      ipcRenderer.invoke("workspace:cancel-runtime-install"),
    onRuntimePowerChange: (callback) => {
      const handler = (
        _event: unknown,
        event: Parameters<typeof callback>[0],
      ) => callback(event);
      ipcRenderer.on("workspace:runtime-power", handler);
      return () =>
        ipcRenderer.removeListener("workspace:runtime-power", handler);
    },
    repairRuntime: (onProgress) =>
      invokeRuntimeOperation("workspace:repair-runtime", onProgress),
    resetRuntime: (onProgress) =>
      invokeRuntimeOperation("workspace:reset-runtime", onProgress),
    projectRuntimeHealthy: (input) =>
      ipcRenderer.invoke("workspace:project-runtime-healthy", input),
    projectPreviewRuntimeState: (input) =>
      ipcRenderer.invoke("workspace:project-preview-runtime-state", input),
    onProjectPreviewRuntimeChanged: (callback) => {
      const handler = (_event: unknown, change: { worktree: string }) =>
        callback(change);
      ipcRenderer.on("workspace:project-preview-runtime-changed", handler);
      return () =>
        ipcRenderer.removeListener(
          "workspace:project-preview-runtime-changed",
          handler,
        );
    },
    controlProjectPreview: (input) =>
      ipcRenderer.invoke("workspace:control-project-preview", input),
    applyProjectPreviewInitialization: (input) =>
      ipcRenderer.invoke(
        "workspace:apply-project-preview-initialization",
        input,
      ),
    listProjectServices: (input) =>
      ipcRenderer.invoke("workspace:list-project-services", input),
    startProjectServiceLogs: (input) =>
      ipcRenderer.invoke("workspace:start-project-service-logs", input),
    stopProjectServiceLogs: (input) =>
      ipcRenderer.invoke("workspace:stop-project-service-logs", input),
    onProjectServiceLog: (streamId, callback) => {
      const channel = `workspace:project-service-log:${streamId}`;
      const handler = (
        _event: unknown,
        event: Parameters<typeof callback>[0],
      ) => callback(event);
      ipcRenderer.on(channel, handler);
      return () => ipcRenderer.removeListener(channel, handler);
    },
    onSetupEvent: (runId, callback) => {
      const channel = `workspace:setup:event:${runId}`;
      const handler = (
        _event: unknown,
        event: Parameters<typeof callback>[0],
      ) => callback(event);
      ipcRenderer.on(channel, handler);
      return () => ipcRenderer.removeListener(channel, handler);
    },
    onCloneEvent: (runId, callback) => {
      const channel = `workspace:clone:event:${runId}`;
      const handler = (
        _event: unknown,
        event: Parameters<typeof callback>[0],
      ) => callback(event);
      ipcRenderer.on(channel, handler);
      return () => ipcRenderer.removeListener(channel, handler);
    },
    onProjectCreationEvent: (runId, callback) => {
      const channel = `workspace:project-creation:event:${runId}`;
      const handler = (
        _event: unknown,
        event: Parameters<typeof callback>[0],
      ) => callback(event);
      ipcRenderer.on(channel, handler);
      return () => ipcRenderer.removeListener(channel, handler);
    },
  },
  runLogs: {
    append: (id, lines) => ipcRenderer.send("run-log:append", id, lines),
    read: (id, from, to) => ipcRenderer.invoke("run-log:read", id, from, to),
    copy: (id, before, after, endsSelection) =>
      ipcRenderer.invoke("run-log:copy", id, before, after, endsSelection),
    close: (id) => ipcRenderer.send("run-log:close", id),
  },
  terminal: {
    start: (input) => ipcRenderer.invoke("terminal:start", input),
    write: (input) => ipcRenderer.invoke("terminal:write", input),
    resize: (input) => ipcRenderer.invoke("terminal:resize", input),
    stop: (id) => ipcRenderer.invoke("terminal:stop", id),
    onEvent: (id, callback) => {
      const channel = `terminal:event:${id}`;
      const handler = (
        _event: unknown,
        event: Parameters<typeof callback>[0],
      ) => callback(event);
      ipcRenderer.on(channel, handler);
      return () => ipcRenderer.removeListener(channel, handler);
    },
  },
  storyServers: {
    list: () => ipcRenderer.invoke("story-servers:list"),
    add: (input) => ipcRenderer.invoke("story-servers:add", input),
    remove: (host) => ipcRenderer.invoke("story-servers:remove", host),
    check: (host) => ipcRenderer.invoke("story-servers:check", { host }),
    setup: (host) => ipcRenderer.invoke("story-servers:setup", { host }),
    install: (host) => ipcRenderer.invoke("story-servers:install", { host }),
    onInstallProgress: (callback) => {
      const handler = (
        _event: IpcRendererEvent,
        progress: Parameters<typeof callback>[0],
      ) => callback(progress);
      ipcRenderer.on("story-servers:install-progress", handler);
      return () =>
        ipcRenderer.removeListener("story-servers:install-progress", handler);
    },
    keys: (host) => ipcRenderer.invoke("story-servers:keys", { host }),
    saveKey: (input) => ipcRenderer.invoke("story-servers:save-key", input),
    removeKey: (input) => ipcRenderer.invoke("story-servers:remove-key", input),
    place: (placements, projectId) =>
      ipcRenderer.invoke("story-servers:place", placements, projectId),
    onChanged: (callback) => {
      const handler = (_event: IpcRendererEvent, servers: Parameters<typeof callback>[0]) =>
        callback(servers);
      ipcRenderer.on("story-servers:changed", handler);
      return () => ipcRenderer.removeListener("story-servers:changed", handler);
    },
  },
  engine: {
    call: (method, input) => ipcRenderer.invoke("engine:call", method, input),
    follow: (session, onEvent, location) => {
      const subscription = globalThis.crypto.randomUUID();
      engineFollowers.set(subscription, onEvent);
      void ipcRenderer
        .invoke("engine:call", "follow", { session, subscription, location })
        .catch((error) => {
          if (!engineFollowers.has(subscription)) return;
          onEvent({ type: "state", state: "stopped", error: preloadErrorMessage(error) });
        });
      return () => {
        if (!engineFollowers.delete(subscription)) return;
        void ipcRenderer
          .invoke("engine:call", "unfollow", { subscription })
          .catch(() => undefined);
      };
    },
    onActivity: (callback) => {
      engineActivityListeners.add(callback);
      return () => engineActivityListeners.delete(callback);
    },
    onPlan: (callback) => {
      enginePlanListeners.add(callback);
      return () => enginePlanListeners.delete(callback);
    },
    onStory: (callback) => {
      engineStoryListeners.add(callback);
      return () => engineStoryListeners.delete(callback);
    },
    onEpic: (callback) => {
      engineEpicListeners.add(callback);
      return () => engineEpicListeners.delete(callback);
    },
  },
  // What the app asks besides agents (they are all on platform.engine).
  agent: {
    pullRequestAvailability: (input) =>
      ipcRenderer.invoke("agent:pull-request-availability", input),
    pullRequestState: (input) =>
      ipcRenderer.invoke("agent:pull-request-state", input),
    directStoryFiles: (input) =>
      ipcRenderer.invoke("agent:direct-story-files", input),
  },
};

function preloadErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Preview subscription failed";
}

contextBridge.exposeInMainWorld("blame", api);
