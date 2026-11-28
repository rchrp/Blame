// Who starts and stops the Blame Runtime VM (see runtime-power.ts): the
// process that runs the workspace server, the app's main process or a Blame
// server, each telling its clients through `notify`; and the operations a
// person asks of it (its status, getting it ready, repairing, resetting or
// uninstalling it), one at a time with its starts and stops. Linux has no
// VM: the runtime there is the computer's own Docker.

import { runtimeToolEnvironment } from "./host-tool-path.ts";
import {
  ensureRuntimeReady,
  getRuntimeStatus,
  repairRuntime,
  resetRuntime,
  stopRuntime,
  uninstallRuntime,
  type RuntimeProgress,
  type RuntimeStatusReport,
} from "./runtime-manager.ts";
import {
  configureRuntimePower,
  onRuntimeRunning,
  runtimeLifecycleOperation,
  type RuntimeAvailability,
  type RuntimePowerEvent,
} from "./runtime-power.ts";
import { schedulePreviewCleanup } from "./project-setup.ts";
import { resetRuntimeGitIdentityConfigured } from "./workspace-runtime.ts";

export function startRuntimePower(notify: (event: RuntimePowerEvent) => void) {
  if (process.platform !== "darwin" && process.platform !== "win32") return;
  configureRuntimePower({
    availability: async () =>
      runtimeAvailability(
        await getRuntimeStatus({ env: runtimeToolEnvironment() }),
      ),
    async start(onProgress) {
      resetRuntimeGitIdentityConfigured();
      const report = await ensureRuntimeReady({
        env: runtimeToolEnvironment(),
        onProgress,
      });
      if (runtimeAvailability(report) !== "running")
        throw new Error(runtimeStartFailure(report));
    },
    stop: () => stopRuntime({ env: runtimeToolEnvironment() }),
    notify,
  });
  onRuntimeRunning(schedulePreviewCleanup);
}

const operations = {
  ensure: ensureRuntimeReady,
  repair: repairRuntime,
  reset: resetRuntime,
};

export type RuntimeOperationName = keyof typeof operations;

export function runtimeStatus() {
  return getRuntimeStatus({ env: runtimeToolEnvironment() });
}

export function runRuntimeOperation(
  name: RuntimeOperationName,
  onProgress?: (progress: RuntimeProgress) => void,
) {
  return runtimeLifecycleOperation(async () => {
    resetRuntimeGitIdentityConfigured();
    const report = await operations[name]({
      env: runtimeToolEnvironment(),
      onProgress,
    });
    if (report.status === "ready") schedulePreviewCleanup();
    return report;
  });
}

export function uninstallRuntimeNow() {
  return runtimeLifecycleOperation(() => {
    resetRuntimeGitIdentityConfigured();
    return uninstallRuntime({ env: runtimeToolEnvironment() });
  });
}

// An installed runtime whose provisioning lags behind still runs: the app
// updates it once no local story needs it.
export function runtimeAvailability(
  report: RuntimeStatusReport,
): RuntimeAvailability {
  if (report.status === "ready" || report.updateRequired) return "running";
  if (report.status === "missing" || report.status === "unsupported")
    return "unavailable";
  return "stopped";
}

function runtimeStartFailure(report: RuntimeStatusReport) {
  const issue = report.issues[0];
  return issue?.action ?? `Blame Runtime could not start (${report.status}).`;
}
