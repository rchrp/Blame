// What the main process adds to the agents, which all run in the engine host
// (engine/engine-host-ipc.ts): which worktrees an agent is writing in
// (agent-workspaces.ts), and the app's calls with no agent in them (Open
// PR's checks, a Direct story's files, a security audit's map).
import { ipcMain } from "electron";
import { callEngineHost, engineActiveWorkspaces } from "./engine/engine-host-ipc";
import { registerSecurityAuditIpcHandlers } from "./security-audit-ipc";
import { watchAgentWorkspaces } from "./agent-workspaces.ts";

export function registerAgentIpcHandlers() {
  watchAgentWorkspaces(engineActiveWorkspaces);
  registerSecurityAuditIpcHandlers((input) =>
    callEngineHost("mapSecurityAudit", input),
  );
  ipcMain.handle("agent:pull-request-availability", (_event, input) =>
    callEngineHost("pullRequestAvailability", input),
  );
  ipcMain.handle("agent:pull-request-state", (_event, input) =>
    callEngineHost("pullRequestState", input),
  );
  ipcMain.handle("agent:direct-story-files", (_event, input) =>
    callEngineHost("directStoryFiles", input),
  );
}
