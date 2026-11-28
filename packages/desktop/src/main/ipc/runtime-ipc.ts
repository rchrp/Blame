import { BrowserWindow, ipcMain, type IpcMainInvokeEvent } from "electron";
import { runtimeToolEnvironment } from "../host-tool-path";
import {
  ensureRuntimeReady,
  getRuntimeStatus,
  repairRuntime,
  resetRuntime,
  uninstallRuntime,
  type RuntimeProgress,
} from "../runtime-manager";
import {
  runtimeLifecycleOperation,
  type RuntimePowerEvent,
} from "../runtime-power";
import { startRuntimePower } from "../runtime-power-setup.ts";
import { callWorkspace, workspaceOnServer } from "../workspace-client.ts";
import { resetRuntimeGitIdentityConfigured } from "../workspace-runtime";

type RuntimeOperationInput = {
  operationId?: string;
};

/**
 * The Blame Runtime for the app windows: its state, the operations they
 * ask for, and when it starts and stops (see runtime-power.ts), which every
 * window hears on `workspace:runtime-power`.
 */
export function registerRuntimeIpcHandlers() {
  // A Blame server the app is connected to starts and stops it itself.
  if (!workspaceOnServer()) startRuntimePower(broadcastRuntimePower);
  ipcMain.handle("workspace:get-runtime-status", () =>
    getRuntimeStatus({ env: runtimeToolEnvironment() }),
  );
  registerRuntimeOperationHandler(
    "workspace:ensure-runtime-ready",
    ensureRuntimeReady,
  );
  registerRuntimeOperationHandler("workspace:repair-runtime", repairRuntime);
  registerRuntimeOperationHandler("workspace:reset-runtime", resetRuntime);
  ipcMain.handle("workspace:uninstall-runtime", () =>
    runtimeLifecycleOperation(() => {
      resetRuntimeGitIdentityConfigured();
      return uninstallRuntime({ env: runtimeToolEnvironment() });
    }),
  );
}

function registerRuntimeOperationHandler(
  channel: string,
  operation: typeof ensureRuntimeReady,
) {
  ipcMain.handle(channel, (event, input: RuntimeOperationInput = {}) =>
    runtimeLifecycleOperation(async () => {
      resetRuntimeGitIdentityConfigured();
      const report = await operation({
        env: runtimeToolEnvironment(),
        onProgress: runtimeProgressReporter(event, input.operationId),
      });
      if (report.status === "ready")
        void callWorkspace("workspace.schedulePreviewCleanup", undefined);
      return report;
    }),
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
