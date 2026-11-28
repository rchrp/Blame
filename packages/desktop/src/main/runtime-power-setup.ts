// Who starts and stops the Blame Runtime VM (see runtime-power.ts): the
// process that runs the workspace server, the app's main process or a Blame
// server, each telling its clients through `notify`. Linux has no VM.

import { runtimeToolEnvironment } from "./host-tool-path.ts";
import {
  ensureRuntimeReady,
  getRuntimeStatus,
  stopRuntime,
  type RuntimeStatusReport,
} from "./runtime-manager.ts";
import {
  configureRuntimePower,
  onRuntimeRunning,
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
