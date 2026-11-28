// The windows' IPC for workspaces: each channel is a method of the
// workspace server (workspace-methods.ts), which runs in this process or on
// the Blame server the app is connected to. Only what needs a window stays
// here: where the server's events go, a cloud preview synced before Git
// writes, and whether the window reading a preview's state is on screen.

import { BrowserWindow, ipcMain, type IpcMainInvokeEvent } from "electron";
import { callWorkspace, workspaceOnServer } from "./workspace-client.ts";
import { workspaceChannels, workspaceGitWrites } from "./workspace-methods.ts";
import { startWorkspaceServer } from "./workspace-server.ts";

export function registerWorkspaceIpcHandlers(
  input: {
    beforeGitWrite?(worktree: string): Promise<void>;
  } = {},
) {
  // A Blame server runs its own; here, every window is a client.
  if (!workspaceOnServer())
    startWorkspaceServer((channel, payload) => {
      for (const window of BrowserWindow.getAllWindows())
        window.webContents.send(channel, payload);
    });
  for (const channel of workspaceChannels)
    ipcMain.handle(channel, async (event, value) => {
      if (workspaceGitWrites.includes(channel))
        await input.beforeGitWrite?.((value as { root: string }).root);
      return callWorkspace(
        channel,
        windowInput(channel, event, value) as never,
      );
    });
}

// Reading a preview's state while it is on screen is use: the server wakes it.
function windowInput(
  channel: string,
  event: IpcMainInvokeEvent,
  value: unknown,
) {
  if (channel !== "workspace:project-preview-runtime-state") return value;
  const window = BrowserWindow.fromWebContents(event.sender);
  const visible = Boolean(window?.isVisible() && !window.isMinimized());
  return { ...(value as object), visible };
}
