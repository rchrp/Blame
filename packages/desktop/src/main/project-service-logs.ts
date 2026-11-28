// The logs of a preview's services: followed into the worktree's run log
// while the preview runs, streamed to a window that shows one service, and
// read once for the agent. When the containers' log is gone, the setup
// log's lines of that service stand in.

import { randomUUID } from "node:crypto";
import { runtimeBackground } from "./runtime-power";
import { sendToClients } from "./server-events.ts";
import { localPreviewPaths } from "./preview-runtime/local/local-preview-files.ts";
import {
  followLocalPreviewLogs,
  localPreviewLogs,
} from "./preview-runtime/local/local-preview-runner.ts";
import { listLocalPreviewServices } from "./preview-runtime/local/local-preview-state.ts";
import {
  readFile as readRuntimeFile,
  resolveWorkspacePath as resolveRuntimePath,
} from "./workspace-runtime";
import {
  worktreeActivity,
  appendRunLog,
  appendRunLogSection,
  commandErrorText,
  errorMessage,
} from "./worktree-work.ts";

export type ProjectServiceLogsInput = {
  service: string;
  worktree: string;
};

type ProjectLogStream = {
  abort: AbortController;
};

type ProjectServiceLogStream = {
  abort?: AbortController;
  hasOutput: boolean;
  retry?: NodeJS.Timeout;
  service: string;
  stopped: boolean;
  worktree: string;
};
const projectLogStreams = new Map<string, ProjectLogStream>();
const projectServiceLogStreams = new Map<string, ProjectServiceLogStream>();

/** Every log stream stops: the app or the server is quitting. */
export function stopProjectLogStreams() {
  for (const stream of projectLogStreams.values()) stream.abort.abort();
  for (const stream of projectServiceLogStreams.values()) {
    stream.stopped = true;
    stream.abort?.abort();
  }
  projectLogStreams.clear();
  projectServiceLogStreams.clear();
}

export async function startProjectServiceLogs(input: ProjectServiceLogsInput) {
  const worktree = resolveRuntimePath(input.worktree);
  const streamId = randomUUID();
  const stream = {
    hasOutput: false,
    service: input.service,
    stopped: false,
    worktree,
  };
  projectServiceLogStreams.set(streamId, stream);
  setTimeout(() => {
    void startProjectServiceLogProcess(streamId, stream).catch((error) =>
      emitProjectServiceLog(streamId, "stderr", errorMessage(error)),
    );
  }, 0);
  return { streamId };
}

async function startProjectServiceLogProcess(
  streamId: string,
  stream: ProjectServiceLogStream,
) {
  if (stream.stopped || projectServiceLogStreams.get(streamId) !== stream)
    return;
  stream.abort = new AbortController();
  const result = await followLocalPreviewLogs(
    stream.worktree,
    stream.service,
    (chunk) => {
      stream.hasOutput = true;
      emitProjectServiceLog(streamId, "stdout", chunk);
    },
    stream.abort.signal,
  ).catch((error: unknown) => {
    emitProjectServiceLog(streamId, "stderr", errorMessage(error));
    return undefined;
  });
  if (projectServiceLogStreams.get(streamId) !== stream) return;
  stream.abort = undefined;
  if (stream.stopped || stream.hasOutput) {
    projectServiceLogStreams.delete(streamId);
    emitProjectServiceLog(streamId, "exit", String(result?.exitCode ?? ""));
    return;
  }
  void fallbackProjectServiceLog(streamId, stream, result?.exitCode ?? null);
}

async function fallbackProjectServiceLog(
  streamId: string,
  stream: ProjectServiceLogStream,
  code: number | null,
) {
  if (await emitArchivedProjectServiceLog(streamId, stream)) {
    projectServiceLogStreams.delete(streamId);
    emitProjectServiceLog(streamId, "exit", String(code ?? ""));
    return;
  }
  stream.retry = setTimeout(() => {
    void startProjectServiceLogProcess(streamId, stream).catch((error) =>
      emitProjectServiceLog(streamId, "stderr", errorMessage(error)),
    );
  }, 1_000);
}

async function emitArchivedProjectServiceLog(
  streamId: string,
  stream: ProjectServiceLogStream,
) {
  const content = await archivedProjectServiceLog(
    stream.worktree,
    stream.service,
  );
  if (!content) return false;
  stream.hasOutput = true;
  emitProjectServiceLog(streamId, "stdout", content);
  return true;
}

async function archivedProjectServiceLog(worktree: string, service: string) {
  try {
    const log = await readRuntimeFile(setupLogPath(worktree));
    return archivedServiceLogSection(log, service);
  } catch {
    return "";
  }
}

// Compose prefixes each line of a service with its container name, such
// as "api-1  | ": a line that only mentions the service is not its output.
function archivedServiceLogSection(log: string, service: string) {
  const prefix = new RegExp(
    `^${service.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-\\d+\\s+\\|`,
  );
  const lines = log.split("\n").filter((line) => prefix.test(line));
  return lines.length ? `${lines.join("\n")}\n` : "";
}

export async function stopProjectServiceLogs(streamId: string) {
  const stream = projectServiceLogStreams.get(streamId);
  if (!stream) return false;
  stream.stopped = true;
  if (stream.retry) clearTimeout(stream.retry);
  projectServiceLogStreams.delete(streamId);
  stream.abort?.abort();
  return true;
}

export async function readProjectServiceLogs(input: {
  service?: string;
  tailLines?: number;
  timeoutMs?: number;
  worktree: string;
}) {
  const worktree = resolveRuntimePath(input.worktree);
  const services = await listLocalPreviewServices(worktree);
  const service = selectedProjectService(input.service, services);
  if (!service) {
    return {
      available: false,
      reason: input.service
        ? `Service "${input.service}" was not found.`
        : "No services found yet.",
      services,
    };
  }
  const snapshot = await projectServiceLogSnapshot(
    worktree,
    service,
    input.tailLines,
    input.timeoutMs,
  );
  return { service, services, ...snapshot };
}

async function projectServiceLogSnapshot(
  worktree: string,
  service: string,
  tailLines?: number,
  timeoutMs?: number,
) {
  const result = await localPreviewLogs(worktree, service, {
    tail: serviceLogTailLines(tailLines),
    timeoutMs: timeoutMs ?? 15_000,
  }).catch((error: unknown) => ({
    exitCode: 1,
    stdout: "",
    stderr: errorMessage(error),
  }));
  if (result?.exitCode === 0 && (result.stdout || result.stderr))
    return {
      available: true,
      source: "container",
      stderr: result.stderr,
      stdout: result.stdout,
    };
  return projectServiceLogFallback(
    worktree,
    service,
    result?.exitCode ? new Error(result.stderr) : undefined,
  );
}

async function projectServiceLogFallback(
  worktree: string,
  service: string,
  error?: unknown,
) {
  const archived = await archivedProjectServiceLog(worktree, service);
  if (archived)
    return {
      available: false,
      reason:
        "The container log command failed; archived setup logs are shown.",
      source: "setup-log",
      stderr: "",
      stdout: archived,
    };
  return {
    available: false,
    reason: "The container log command did not return usable logs.",
    source: "container",
    stderr: error ? commandErrorText(error).trim() : "",
    stdout: "",
  };
}

function selectedProjectService(
  service: string | undefined,
  services: string[],
) {
  if (!service) return services[0];
  return services.includes(service) ? service : undefined;
}

function serviceLogTailLines(value: number | undefined) {
  if (!Number.isFinite(value)) return 120;
  return Math.min(Math.max(Math.trunc(value ?? 120), 1), 1000);
}

// Follows the services' logs into the run log while the preview runs. Not
// a use of the runtime: it ends when the runtime stops.
export async function startProjectLogStream(worktree: string) {
  if (worktreeActivity.isClosed(worktree)) return;
  await stopProjectLogStream(worktree);
  await appendRunLogSection(worktree, "container logs");
  if (worktreeActivity.isClosed(worktree)) return;
  const stream: ProjectLogStream = { abort: new AbortController() };
  projectLogStreams.set(worktree, stream);
  void runtimeBackground(() =>
    followLocalPreviewLogs(
      worktree,
      undefined,
      (chunk) => appendRunLog(worktree, chunk),
      stream.abort.signal,
    ),
  )
    .catch(() => undefined)
    .finally(() => {
      if (projectLogStreams.get(worktree) === stream)
        projectLogStreams.delete(worktree);
    });
}

export async function stopProjectLogStream(worktree: string) {
  const stream = projectLogStreams.get(worktree);
  if (!stream) return;
  projectLogStreams.delete(worktree);
  stream.abort.abort();
}

function setupLogPath(worktree: string) {
  return localPreviewPaths(worktree).setupLog;
}

function emitProjectServiceLog(
  streamId: string,
  type: "stdout" | "stderr" | "exit",
  data: string,
) {
  sendToClients(`workspace:project-service-log:${streamId}`, {
    streamId,
    type,
    data,
  });
}
