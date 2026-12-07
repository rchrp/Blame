import { join } from "node:path";
import {
  app,
  BrowserWindow,
  ipcMain,
  type IpcMainInvokeEvent,
} from "electron";
import type { RuntimeProgress } from "../runtime-manager";
import type { RuntimePowerEvent } from "../runtime-power";
import type {
  RuntimeOperationEvent,
  RuntimeOperationKind,
} from "../runtime-operations.ts";
import {
  cancelRuntimeInstall,
  configureRuntimeOperations,
  runRuntimeOperation,
  runtimeOperationState,
  runtimeStatus,
  startRuntimePower,
  uninstallRuntimeNow,
  type RuntimeOperationName,
} from "../runtime-power-setup.ts";
import { callWorkspace, workspaceOnServer } from "../workspace-client.ts";

type RuntimeOperationInput = {
  kind?: RuntimeOperationKind;
  operationId?: string;
};

const operationKinds = new Set<RuntimeOperationKind>([
  "install",
  "start",
  "update",
  "repair",
  "reset",
]);

/**
 * The Blame Runtime for the app windows: its state, the operations they
 * ask for, and when it starts and stops (see runtime-power.ts), which every
 * window hears on `workspace:runtime-power`. Operations run one at a time
 * for every window (runtime-operations.ts), which hear them on
 * `workspace:runtime-operation`. On a Blame server the app is connected to,
 * it is the server's runtime, which the server runs.
 */
export function registerRuntimeIpcHandlers() {
  const server = workspaceOnServer();
  if (!server) {
    startRuntimePower(broadcastRuntimePower);
    configureRuntimeOperations({
      journalPath: join(app.getPath("userData"), "runtime-operation.json"),
      notify: broadcastRuntimeOperation,
    });
  }
  ipcMain.handle("workspace:get-runtime-status", () =>
    server ? callWorkspace("runtime.status", undefined) : runtimeStatus(),
  );
  ipcMain.handle("workspace:get-runtime-operation", () =>
    server ? {} : runtimeOperationState(),
  );
  ipcMain.handle("workspace:cancel-runtime-install", () =>
    server ? false : cancelRuntimeInstall(),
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
  ipcMain.handle(channel, (event, input: RuntimeOperationInput = {}) => {
    // `ensure` says which operation it is for the windows (install, update
    // or start); repair and reset are what they say.
    const kind =
      name === "ensure" && input.kind && operationKinds.has(input.kind)
        ? input.kind
        : name;
    return workspaceOnServer()
      ? callWorkspace("runtime.operation", {
          name,
          operationId: input.operationId,
        })
      : runRuntimeOperation(
          kind,
          runtimeProgressReporter(event, input.operationId),
        );
  });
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
  broadcast("workspace:runtime-power", event);
}

function broadcastRuntimeOperation(event: RuntimeOperationEvent) {
  broadcast("workspace:runtime-operation", event);
}

function broadcast(channel: string, event: unknown) {
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed() || window.webContents.isDestroyed()) continue;
    window.webContents.send(channel, event);
  }
}
