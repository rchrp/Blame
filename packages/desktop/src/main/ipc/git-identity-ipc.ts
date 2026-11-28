import { ipcMain, type WebContents } from "electron";
import { callWorkspace } from "../workspace-client";

export function registerGitIdentityIpcHandlers(input: {
  isAppWindow(sender: WebContents): boolean;
}) {
  ipcMain.handle("git-identity:read", (event, value: unknown) => {
    if (!input.isAppWindow(event.sender))
      throw new Error("Git identity request was rejected");
    const root = record(value).root;
    return callWorkspace("workspace.gitIdentity", {
      root: typeof root === "string" && root ? root : undefined,
    });
  });
  ipcMain.handle("git-identity:save", async (event, value: unknown) => {
    if (!input.isAppWindow(event.sender))
      throw new Error("Git identity request was rejected");
    const body = record(value);
    return callWorkspace("workspace.saveGitIdentity", {
      email: typeof body.email === "string" ? body.email : "",
      name: typeof body.name === "string" ? body.name : "",
    });
  });
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
}
