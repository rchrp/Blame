import { BrowserWindow, ipcMain, type IpcMainInvokeEvent } from "electron";
import type { RuntimeProgress } from "../runtime-manager";
import type { RuntimePowerEvent } from "../runtime-power";
import {
  runRuntimeOperation,
  runtimeStatus,
  startRuntimePower,
  uninstallRuntimeNow,
  type RuntimeOperationName,
} from "../runtime-power-setup.ts";
import { callWorkspace, workspaceOnServer } from "../workspace-client.ts";

type RuntimeOperationInput = {
  operationId?: string;
};

/**
 * The Blame Runtime for the app windows: its state, the operations they
 * ask for, and when it starts and stops (see runtime-power.ts), which every
 * window hears on `workspace:runtime-power`. On a Blame server the app is
 * connected to, it is the server's runtime, which the server runs.
 */
export function registerRuntimeIpcHandlers() {
  const server = workspaceOnServer();
  if (!server) startRuntimePower(broadcastRuntimePower);
  ipcMain.handle("workspace:get-runtime-status", () =>
    server ? callWorkspace("runtime.status", undefined) : runtimeStatus(),
  );
  registerRuntimeOperationHandler("workspace:ensure-runtime-ready", "ensure");
  registerRuntimeOperationHandler("workspace:repair-runtime", "repair");
  registerRuntimeOperationHandler("workspace:reset-runtime", "reset");
  ipcMain.handle("workspace:uninstall-runtime", () =>
    server
      ? callWorkspace("runtime.uninstall", undefined)
      : uninstallRuntimeNow(),
  );
}

function registerRuntimeOperationHandler(
  channel: string,
  name: RuntimeOperationName,
) {
  ipcMain.handle(channel, (event, input: RuntimeOperationInput = {}) =>
    workspaceOnServer()
      ? callWorkspace("runtime.operation", {
          name,
          operationId: input.operationId,
        })
      : runRuntimeOperation(
          name,
          runtimeProgressReporter(event, input.operationId),
        ),
  );
}

function runtimeProgressReporter(
  event: IpcMainInvokeEvent,
  operationId?: string,
) {
  if (!operationId || !/^[a-f0-9-]{36}$/.test(operationId)) return undefined;
  const channel = `workspace:runtime-progress:${operationId}`;
  return (progress: RuntimeProgress) => {
    if (event.sender.isDestroyed()) return;
    try {
      event.sender.send(channel, progress);
    } catch {
      return;
    }
  };
}

function broadcastRuntimePower(event: RuntimePowerEvent) {
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed() || window.webContents.isDestroyed()) continue;
    window.webContents.send("workspace:runtime-power", event);
  }
}
