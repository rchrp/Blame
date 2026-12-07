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
import { runtimeDownloadBytes } from "./runtime-download-size.ts";
import {
  RuntimeOperations,
  type RuntimeOperationEvent,
  type RuntimeOperationKind,
} from "./runtime-operations.ts";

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

const commands = {
  ensure: ensureRuntimeReady,
  repair: repairRuntime,
  reset: resetRuntime,
};

export type RuntimeOperationName = keyof typeof commands;

// Each kind of operation and the command that does it: an install, an
// update and a start all bring the runtime up with `ensure`.
const operationCommands: Record<RuntimeOperationKind, RuntimeOperationName> = {
  install: "ensure",
  start: "ensure",
  update: "ensure",
  repair: "repair",
  reset: "reset",
};

let operations = createOperations({ notify: () => undefined });

function createOperations(input: {
  journalPath?: string;
  notify(event: RuntimeOperationEvent): void;
}) {
  return new RuntimeOperations<RuntimeStatusReport>({
    ...input,
    run: (operation, onProgress, signal) =>
      runtimeLifecycleOperation(async () => {
        resetRuntimeGitIdentityConfigured();
        const report = await commands[operationCommands[operation]]({
          env: runtimeToolEnvironment(),
          onProgress,
          signal,
        });
        if (report.status === "ready") schedulePreviewCleanup();
        return report;
      }),
    succeeded: (report) => report.status === "ready",
    failure: runtimeOperationFailure,
  });
}

/**
 * Where the journal of the running operation lives and who hears about
 * operations: set once by the app's main process (a Blame server keeps the
 * defaults: no journal, its clients asked themselves).
 */
export function configureRuntimeOperations(input: {
  journalPath?: string;
  notify(event: RuntimeOperationEvent): void;
}) {
  operations = createOperations(input);
}

export function runtimeStatus() {
  return getRuntimeStatus({ env: runtimeToolEnvironment() }).then((report) => {
    if (report.status === "ready") operations.settled();
    const downloadBytes = runtimeDownloadBytes();
    return downloadBytes ? { ...report, downloadBytes } : report;
  });
}

/** Runs an operation, or joins the one under way. */
export function runRuntimeOperation(
  name: RuntimeOperationName | RuntimeOperationKind,
  onProgress?: (progress: RuntimeProgress) => void,
) {
  return operations.run(name === "ensure" ? "install" : name, onProgress);
}

export function runtimeOperationState() {
  return operations.state();
}

export function cancelRuntimeInstall() {
  return operations.cancel();
}

/** The app quits: stop what runs; the next launch resumes it. */
export function interruptRuntimeOperation() {
  operations.interrupt();
}

export function uninstallRuntimeNow() {
  if (operations.state().running)
    return Promise.reject(
      new Error("Blame Runtime is busy. Try again once it is done."),
    );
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

function runtimeOperationFailure(report: RuntimeStatusReport) {
  const issue = report.issues[0];
  return (
    issue?.action ??
    `Blame Runtime is not ready after the operation (${report.status}).`
  );
}

function runtimeStartFailure(report: RuntimeStatusReport) {
  const issue = report.issues[0];
  return issue?.action ?? `Blame Runtime could not start (${report.status}).`;
}
