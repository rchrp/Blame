import { mountApp } from "@blame/app";
import "./styles.css";

document.documentElement.dataset.blameDesktop = "true";
document.documentElement.dataset.blamePlatform = window.blame.platform;
if (window.blame.opaqueWindow) {
  document.documentElement.dataset.blameOpaqueWindow = "true";
}

const root = document.getElementById("root");
if (!(root instanceof HTMLElement)) throw new Error("Root element not found");

mountApp(root, {
  platform: {
    appearance: window.blame.appearance,
    auth: window.blame.auth,
    agent: window.blame.agent,
    engine: window.blame.engine,
    agentScreenshots: window.blame.agentScreenshots,
    previewServing: window.blame.previewServing,
    agentGithubAccess: window.blame.agentGithubAccess,
    agentImport: window.blame.agentImport,
    skills: window.blame.skills,
    previewEnvironment: window.blame.previewEnvironment,
    billing: window.blame.billing,
    localApi: window.blame.localApi,
    deploy: window.blame.deploy,
    mcp: window.blame.mcp,
    backlogStatusPip: window.blame.backlogStatusPip,
    platform: window.blame.platform,
    previewBrowser: window.blame.previewBrowser,
    previewDevices: window.blame.previewDevices,
    previewTerminal: window.blame.previewTerminal,
    previewSurfaces: window.blame.previewSurfaces,
    previewRuntime: window.blame.previewRuntime,
    securityAudits: window.blame.securityAudits,
    systemNotifications: window.blame.systemNotifications,
    appStatus: window.blame.appStatus,
    terminal: window.blame.terminal,
    runLogs: window.blame.runLogs,
    storyServers: window.blame.storyServers,
    updates: window.blame.updates,
    workspace: window.blame.workspace,
    windowControls: window.blame.windowControls,
    projectApp: window.blame.projectApp,
    gitIdentity: window.blame.gitIdentity,
    speechKey: window.blame.speechKey,
    privacy: window.blame.privacy,
    whatsNew: window.blame.whatsNew,
    projectWindows: window.blame.projectWindows,
    openDirectoryPickerDialog: (options) =>
      window.blame.openDirectoryPicker(options),
    openExternalLink: (url) => window.blame.openExternalLink(url),
    reportIssue: (report) => window.blame.reportIssue(report),
    requestMicrophoneAccess: () => window.blame.requestMicrophoneAccess(),
    openMicrophoneSettings: () => window.blame.openMicrophoneSettings(),
    openPath: (path) => window.blame.openPath(path),
    openAttachment: (input) => window.blame.openAttachment(input),
  },
});
