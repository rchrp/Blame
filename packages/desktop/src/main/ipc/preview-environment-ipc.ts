import { ipcMain, type WebContents } from "electron";
import { callWorkspace } from "../workspace-client";

// The Variables tab of a story preview: read the resolved environment, set
// or remove a story override or project variable, dismiss an agent request.
// The workspace server (here, or a Blame server) keeps the variables.

export function registerPreviewEnvironmentIpcHandlers(input: {
  isAppWindow(sender: WebContents): boolean;
}) {
  const guard = (sender: WebContents) => {
    if (!input.isAppWindow(sender))
      throw new Error("Preview variables request was rejected");
  };
  ipcMain.handle("preview-environment:describe", (event, value) => {
    guard(event.sender);
    const body = record(value);
    return callWorkspace("preview-environment:describe", {
      worktree: text(body.worktree, "worktree"),
      databaseMode: databaseMode(body.databaseMode),
    });
  });
  ipcMain.handle("preview-environment:set", (event, value) => {
    guard(event.sender);
    const body = record(value);
    return callWorkspace("preview-environment:set", {
      worktree: text(body.worktree, "worktree"),
      key: text(body.key, "key"),
      scope: body.scope === "project" ? "project" : "story",
      ...(typeof body.value === "string" ? { value: body.value } : {}),
      ...(typeof body.serviceId === "string" && body.serviceId
        ? { serviceId: body.serviceId }
        : {}),
    });
  });
  ipcMain.handle("preview-environment:database-evidence", (event, value) => {
    guard(event.sender);
    return callWorkspace("preview-environment:database-evidence", {
      root: text(record(value).root, "root"),
    });
  });
  ipcMain.handle("preview-environment:dismiss-request", (event, value) => {
    guard(event.sender);
    const body = record(value);
    return callWorkspace("preview-environment:dismiss-request", {
      worktree: text(body.worktree, "worktree"),
      key: text(body.key, "key"),
    });
  });
}

function record(value: unknown) {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown, name: string) {
  if (typeof value !== "string" || !value.trim())
    throw new Error(`Preview variables request needs a ${name}`);
  return value.trim();
}

function databaseMode(value: unknown) {
  return value === "compose" || value === "existing" ? value : undefined;
}
