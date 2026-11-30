import { localPreviewToolsPath } from "./local-preview-tools.ts";
import { stopDevicesForWorktree } from "../../preview-devices/device-registry.ts";
import type {
  PreviewExecutionPlan,
  PreviewServing,
} from "@blame/preview-runtime";
import type { ProjectRunConfiguration } from "@blame/agent-runtime";
import {
  ComposeEngine,
  installTtydCommand,
  probeServices,
  runFunctionalProbes,
  type DockerHost,
  type EnginePhase,
  type ServiceState,
} from "@blame/preview-runtime/compose";
import {
  previewRunConfigurationServiceIds,
  selectedPreviewRunConfiguration,
  shouldStartBrowserPreview,
} from "../../preview-run-state.ts";
import {
  previewComposeProjectName,
  previewFailureLogExcerpt,
} from "../../preview-readiness.ts";
import { tunedDependencies } from "./local-preview-dependency-tuning.ts";
import { rm } from "../../workspace-runtime.ts";
import {
  compileLocalPreviewPlan,
  errorText,
  LocalPreviewError,
  localPreviewPaths,
  localPreviewManifest,
  readLocalDatabaseMode,
  readLocalPreviewFiles,
  readLocalPreviewManifest,
  type LocalPreviewFiles,
} from "./local-preview-files.ts";
import {
  previewEndpoint,
  previewLandingUrl,
  renderLocalPreview,
  type LocalRender,
} from "./local-preview-render.ts";
import { blameRuntimeDockerHost } from "./vm-docker-host.ts";
import { queueDependencyInstall } from "./local-preview-install-queue.ts";
import {
  localSharedSetup,
  localWorkspaceFingerprints,
} from "./local-preview-shared-setup.ts";
import {
  prepareColdStart,
  type ColdStart,
} from "./local-preview-cold-start.ts";
import { localPreviewHostGateway } from "../../preview-environment/host-gateway.ts";
import { environmentPreflightFailure } from "../../preview-environment/environment-preflight.ts";

// Runs a worktree's local preview on the shared Compose engine: Docker
// orders the services by health, the engine skips setup that is still
// valid, and readiness and functional probes use the cloud rules.

const previewResponseTimeoutMs = 120_000;
const previewPollIntervalMs = 1_000;

export type LocalPreviewRunOptions = {
  /** Output of the engine and its commands, for the run log. */
  log?: (chunk: string) => void;
  /** A step that means something to people, shown while it starts. */
  step?: (step: string) => void;
  /** How long a phase took, for the timing log. */
  timing?: (label: string, durationMs: number) => void;
  /** False once the preview should no longer start. */
  wanted?: () => Promise<boolean>;
  /** Serves the declared production builds (see local-preview-serving). */
  serving?: PreviewServing;
};

const phaseSteps: Record<EnginePhase, string | undefined> = {
  "compose.prepare": undefined,
  "compose.pull": "Downloading container images",
  "compose.build": "Building container images",
  // Each setup task names itself in the log instead.
  "dependencies.install": undefined,
  "services.start": "Starting the app services",
};

let dockerHost: DockerHost = blameRuntimeDockerHost;

/** Replaces the Blame Runtime with another Docker host, for tests. */
export function useLocalDockerHost(host: DockerHost) {
  dockerHost = host;
}

export function localDockerHost() {
  return dockerHost;
}

export function localPreviewEngine(
  worktree: string,
  options: LocalPreviewRunOptions = {},
  coldStart?: { current?: ColdStart },
) {
  return new ComposeEngine({
    host: dockerHost,
    stateDirectory: localPreviewPaths(worktree).engineState,
    sharedSetup: localSharedSetup(worktree),
    log: (chunk) => {
      options.log?.(chunk);
      if (chunk.includes("Waiting for the app window"))
        options.step?.("Waiting for the app window");
      const setup = /^Running setup (.+)\.$/m.exec(chunk);
      if (setup) options.step?.(`Running setup task ${setup[1]}`);
    },
    measure: async (phase, action) => {
      if (phase === "services.start") await coldStart?.current?.enter();
      const step = phaseSteps[phase];
      if (step) options.step?.(step);
      const measured = async () => {
        const startedAt = Date.now();
        try {
          return await action();
        } finally {
          options.timing?.(phase, Date.now() - startedAt);
        }
      };
      if (phase !== "dependencies.install") return measured();
      return queueDependencyInstall(measured, () =>
        options.step?.("Waiting for another preview's setup"),
      );
    },
  });
}

export type LocalPreviewContext = Awaited<
  ReturnType<typeof localPreviewContext>
>;

/**
 * The manifest, plan and selected run configuration of a worktree, from
 * its files when the caller read them already.
 */
export async function localPreviewContext(
  worktree: string,
  serving?: PreviewServing,
  files?: LocalPreviewFiles,
) {
  const { configurations, state, ...read } =
    files ?? (await readLocalPreviewFiles(worktree));
  const manifest = localPreviewManifest({ configurations, state, ...read });
  if (!manifest) {
    throw new LocalPreviewError(
      "preview_manifest_invalid",
      "A canonical preview manifest is required",
    );
  }
  const plan = compileLocalPreviewPlan(manifest, serving);
  const selected = selectedPreviewRunConfiguration(configurations, state);
  return { manifest, plan, configurations, state, selected };
}

/** The services a run configuration starts, with their dependencies. */
export function selectedServiceIds(context: LocalPreviewContext) {
  if (!context.selected) return [];
  const ids = new Set(context.plan.services.map(({ id }) => id));
  return previewRunConfigurationServiceIds(
    context.selected,
    context.manifest,
  ).filter((id) => ids.has(id));
}

/** Whether a start would run services of this configuration. */
export async function localPreviewStarts(
  worktree: string,
  configurationId: string | undefined,
) {
  const context = await localPreviewContext(worktree);
  return (
    context.selected?.id === configurationId &&
    selectedServiceIds(context).length > 0
  );
}

/**
 * Fails a start that would run nothing: a host-only configuration (a
 * native app, a wrapper that opens host tools) has no container service.
 */
export async function assertLocalPreviewHasServices(
  worktree: string,
  configuration: ProjectRunConfiguration,
) {
  if (configuration.previewTarget) return;
  const manifest = await readLocalPreviewManifest(worktree);
  if (
    manifest &&
    previewRunConfigurationServiceIds(configuration, manifest).length
  )
    return;
  throw new LocalPreviewError(
    "preview_configuration_host_only",
    `"${configuration.name}" runs on your computer only (${configuration.command}), so a container preview has nothing to start for it. Choose a run configuration with container services, or run this story in Direct mode.`,
  );
}

/**
 * Starts the selected run configuration and waits until it answers.
 * Returns the browser preview URL when the configuration has one.
 */
export async function startLocalPreview(
  worktree: string,
  options: LocalPreviewRunOptions = {},
) {
  const coldStart: { current?: ColdStart } = {};
  try {
    return await startSelectedServices(worktree, options, coldStart);
  } finally {
    coldStart.current?.end();
  }
}

async function startSelectedServices(
  worktree: string,
  options: LocalPreviewRunOptions,
  coldStart: { current?: ColdStart },
) {
  const context = await localPreviewContext(worktree, options.serving);
  const engine = localPreviewEngine(worktree, options, coldStart);
  const serviceIds = selectedServiceIds(context);
  const ownPorts = await runningPorts(engine, context.plan);
  const local = await renderLocalPreview({
    worktree,
    plan: context.plan,
    dockerHost,
    selected: context.selected,
    ownPorts,
    hostGateway: await currentHostGateway(),
    databaseMode: await readLocalDatabaseMode(worktree),
    tunedDependencies: await localTunedDependencies(worktree, context.plan),
  });
  logEnvironment(local.environment, options);
  const missing = environmentPreflightFailure(local.environment, serviceIds);
  if (missing)
    throw new LocalPreviewError("preview_environment_missing", missing);
  if (context.plan.tools?.ttyd && dockerHost === blameRuntimeDockerHost) {
    const installed = await dockerHost.run(
      "sh",
      ["-c", installTtydCommand(localPreviewToolsPath())],
      {
        timeoutMs: 120000,
      },
    );
    if (installed.exitCode)
      throw new Error(
        "Terminal tools could not be installed. Check the runtime connection and try again.",
      );
  }
  await engine.prepare(local.rendered, local.owner);
  if (!(await wanted(options))) return undefined;
  await stopOtherServices(engine, context.plan, serviceIds);
  coldStart.current = await prepareColdStart({
    host: dockerHost,
    worktree,
    plan: context.plan,
    serviceIds,
    dependencyKey: local.dependencyKey,
    owner: local.owner,
    running: await selectedRunning(engine, context.plan, serviceIds),
    log: options.log,
    step: options.step,
    timing: options.timing,
  });
  await engine.start(
    context.plan,
    serviceIds,
    localWorkspaceFingerprints(local),
  );
  if (!serviceIds.length || !(await wanted(options))) return undefined;
  const targets = local.rendered.targets;
  options.step?.("Waiting for the app to answer");
  await waitUntilReady(engine, context.plan, serviceIds, targets, options);
  const url = shouldStartBrowserPreview(
    context.configurations,
    context.state,
    context.manifest,
  )
    ? previewUrl(context, local.hostPorts)
    : undefined;
  if (url) await waitForAnswer(engine, context.plan, serviceIds, url, options);
  coldStart.current?.answered();
  await runFunctionalProbes({
    plan: context.plan,
    serviceIds,
    targets,
    exec: (serviceId, command) => engine.execInService(serviceId, command),
  });
  return url;
}

/** Renders a worktree's plan as a start would, without starting it. */
export async function renderLocalPreviewForStart(
  worktree: string,
  context: LocalPreviewContext,
) {
  return renderLocalPreview({
    worktree,
    plan: context.plan,
    dockerHost,
    selected: context.selected,
    ownPorts: await runningPorts(localPreviewEngine(worktree), context.plan),
    hostGateway: await currentHostGateway(),
    databaseMode: await readLocalDatabaseMode(worktree),
    tunedDependencies: await localTunedDependencies(worktree, context.plan),
  });
}

/**
 * Prepares a later start in the background: images and dependency
 * installs, with no service left running.
 */
export async function prefetchLocalPreview(
  worktree: string,
  options: LocalPreviewRunOptions = {},
) {
  const context = await localPreviewContext(worktree);
  const engine = localPreviewEngine(worktree, options);
  const local = await renderLocalPreview({
    worktree,
    plan: context.plan,
    dockerHost,
    selected: context.selected,
    ownPorts: await runningPorts(engine, context.plan),
    hostGateway: await currentHostGateway(),
    databaseMode: await readLocalDatabaseMode(worktree),
    tunedDependencies: await localTunedDependencies(worktree, context.plan),
  });
  await engine.prepare(local.rendered, local.owner);
  // A desktop app or a device may need no service, and fetches nothing.
  await engine.prefetch(
    context.plan,
    selectedServiceIds(context),
    localWorkspaceFingerprints(local),
  );
}

export async function stopLocalPreview(
  worktree: string,
  serviceIds?: string[],
) {
  const { stopSurfaceTerminals } =
    await import("../../preview-surfaces/surface-sessions.ts");
  stopSurfaceTerminals(undefined, worktree);
  await stopDevicesForWorktree(worktree);
  const engine = localPreviewEngine(worktree);
  if (!(await engine.prepared())) return;
  await releaseHibernation(worktree);
  if (!serviceIds) return engine.stop();
  if (!serviceIds.length) return;
  await engine.compose(["stop", "--timeout", "5", ...serviceIds]);
}

/** Removes the preview's containers, network and own volumes. */
export async function removeLocalPreview(worktree: string) {
  await stopDevicesForWorktree(worktree, true);
  await releaseHibernation(worktree);
  await localPreviewEngine(worktree).remove();
  await rm(localPreviewPaths(worktree).engineState);
}

type PreparedProject = Awaited<ReturnType<ComposeEngine["prepared"]>>;

export type LocalPreviewInspection = {
  context?: LocalPreviewContext;
  project?: PreparedProject;
  services: ServiceState[];
};

/** The worktree's preview context and its containers, read once. */
export async function inspectLocalPreview(
  worktree: string,
  files?: LocalPreviewFiles,
): Promise<LocalPreviewInspection> {
  try {
    const context = await localPreviewContext(worktree, undefined, files);
    const engine = localPreviewEngine(worktree);
    const project = await engine.prepared();
    const services = await engine.inspect(context.plan, { project });
    return { context, project, services };
  } catch {
    return { services: [] };
  }
}

export async function localPreviewServices(worktree: string) {
  return (await inspectLocalPreview(worktree)).services;
}

/**
 * The browser preview URL while its service runs. A fresh inspection of the
 * worktree saves reading its context and containers again.
 */
export async function localPreviewUrl(
  worktree: string,
  inspection?: LocalPreviewInspection,
) {
  const { context, project, services } =
    inspection ?? (await inspectLocalPreview(worktree));
  if (!project || !context) return undefined;
  if (
    !shouldStartBrowserPreview(
      context.configurations,
      context.state,
      context.manifest,
    )
  )
    return undefined;
  const endpoint = previewEndpoint(context.plan, context.selected);
  if (!endpoint) return undefined;
  if (!services.find(({ id }) => id === endpoint.serviceId)?.running)
    return undefined;
  return previewUrl(
    context,
    Object.fromEntries(
      Object.entries(project.targets).map(([key, { port }]) => [key, port]),
    ),
  );
}

/** Published endpoints of the running preview, for the preview bridge. */
export async function localPreviewEndpoints(worktree: string) {
  const engine = localPreviewEngine(worktree);
  const project = await engine.prepared();
  const context = await localPreviewContext(worktree).catch(() => undefined);
  if (!project || !context) return { routes: [], primary: undefined };
  const routes = context.plan.services.flatMap((service) =>
    service.endpoints
      .filter(({ protocol }) => protocol !== "tcp")
      .flatMap((endpoint) => {
        const target = project.targets[`${service.id}:${endpoint.id}`];
        return target
          ? [
              {
                serviceId: service.id,
                ...(service.surface ? { surface: service.surface.type } : {}),
                endpointId: endpoint.id,
                protocol: endpoint.protocol as "http" | "https",
                port: target.port,
              },
            ]
          : [];
      }),
  );
  const primary = previewEndpoint(context.plan, context.selected);
  return { routes, primary };
}

/** Whether the running preview still passes its functional probes. */
export async function localPreviewProbesPass(worktree: string) {
  try {
    const context = await localPreviewContext(worktree);
    const engine = localPreviewEngine(worktree);
    await runFunctionalProbes({
      plan: context.plan,
      serviceIds: selectedServiceIds(context),
      targets: await engine.targets(),
      exec: (serviceId, command) => engine.execInService(serviceId, command),
    });
    return true;
  } catch {
    return false;
  }
}

/** Whether every service of the selected run configuration can still run. */
export async function localPreviewHealthy(worktree: string) {
  const states = await selectedServiceStates(worktree);
  return (
    states.length > 0 &&
    states.every(({ running, health }) => running && health !== "unhealthy")
  );
}

/** Whether every service of the selected run configuration is running. */
export async function localPreviewServicesRunning(worktree: string) {
  const states = await selectedServiceStates(worktree);
  return states.length > 0 && states.every(({ running }) => running);
}

async function selectedServiceStates(worktree: string) {
  try {
    const context = await localPreviewContext(worktree);
    const selected = new Set(selectedServiceIds(context));
    return (await localPreviewEngine(worktree).inspect(context.plan)).filter(
      ({ id }) => selected.has(id),
    );
  } catch {
    return [];
  }
}

export async function localPreviewLogs(
  worktree: string,
  serviceId: string | undefined,
  options: { tail?: number; timeoutMs?: number } = {},
) {
  const engine = localPreviewEngine(worktree);
  if (!(await engine.prepared())) return undefined;
  return engine.logs(serviceId, options);
}

export async function followLocalPreviewLogs(
  worktree: string,
  serviceId: string | undefined,
  onOutput: (chunk: string) => void,
  signal: AbortSignal,
) {
  const engine = localPreviewEngine(worktree);
  if (!(await engine.prepared())) return undefined;
  return engine.logs(serviceId, { tail: 120, follow: true, onOutput, signal });
}

async function runningPorts(engine: ComposeEngine, plan: PreviewExecutionPlan) {
  const project = await engine.prepared();
  if (!project) return new Set<number>();
  const states = await engine.inspect(plan).catch(() => []);
  return new Set(
    Object.entries(project.targets)
      .filter(([key]) =>
        states.some(({ id, running }) => running && key.startsWith(`${id}:`)),
      )
      .map(([, { port }]) => port),
  );
}

async function selectedRunning(
  engine: ComposeEngine,
  plan: PreviewExecutionPlan,
  serviceIds: string[],
) {
  const states = await engine.inspect(plan).catch(() => []);
  return states.some(({ id, running }) => running && serviceIds.includes(id));
}

async function stopOtherServices(
  engine: ComposeEngine,
  plan: PreviewExecutionPlan,
  serviceIds: string[],
) {
  const active = new Set(serviceIds);
  const running = (await engine.inspect(plan))
    .filter(({ id, running }) => running && !active.has(id))
    .map(({ id }) => id);
  if (running.length)
    await engine.compose(["stop", "--timeout", "5", ...running]);
}

// The engine saw each service ready (Docker's verdict, or its HTTP endpoint
// answering); the endpoints must now also answer steadily from here, which
// is the only check for services whose image has no runtime to script one.
async function waitUntilReady(
  engine: ComposeEngine,
  plan: PreviewExecutionPlan,
  serviceIds: string[],
  targets: Parameters<typeof probeServices>[1],
  options: LocalPreviewRunOptions,
) {
  const selected = {
    services: plan.services.filter(({ id }) => serviceIds.includes(id)),
  };
  const results = await probeServices(selected, targets);
  const failed = results.find(({ healthy }) => healthy === false);
  if (!failed || !(await wanted(options))) return;
  throw new LocalPreviewError(
    "preview_response_timeout",
    await withLogExcerpt(
      engine,
      failed.id,
      `Preview service ${failed.id} did not become ready`,
    ),
  );
}

async function waitForAnswer(
  engine: ComposeEngine,
  plan: PreviewExecutionPlan,
  serviceIds: string[],
  url: string,
  options: LocalPreviewRunOptions,
) {
  const deadline = Date.now() + previewResponseTimeoutMs;
  while (Date.now() < deadline) {
    if (await answers(url)) return;
    if (!(await wanted(options))) return;
    const stopped = (await engine.inspect(plan)).find(
      ({ id, running, state }) =>
        serviceIds.includes(id) && !running && state && state !== "created",
    );
    if (stopped) {
      throw new LocalPreviewError(
        "preview_container_stopped",
        await withLogExcerpt(
          engine,
          stopped.id,
          `Preview container ${stopped.id} stopped (${stopped.state})`,
        ),
      );
    }
    await delay(previewPollIntervalMs);
  }
  throw new LocalPreviewError(
    "preview_response_timeout",
    `Preview did not respond within ${previewResponseTimeoutMs / 1_000} seconds`,
  );
}

async function answers(url: string) {
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(5_000),
    });
    await response.body?.cancel().catch(() => undefined);
    return response.status < 500;
  } catch {
    return false;
  }
}

function previewUrl(
  context: LocalPreviewContext,
  hostPorts: Record<string, number>,
) {
  return previewLandingUrl(context.plan, hostPorts, context.selected);
}

async function withLogExcerpt(
  engine: ComposeEngine,
  serviceId: string,
  message: string,
) {
  const logs = await engine
    .logs(serviceId, { tail: 120, timeoutMs: 15_000 })
    .catch(() => undefined);
  const excerpt = previewFailureLogExcerpt(
    `${logs?.stdout ?? ""}\n${logs?.stderr ?? ""}`,
  );
  return excerpt ? `${message}: ${excerpt}` : message;
}

/** The environment hash each running service's container started with. */
// What the run log says about the environment: env files read again from
// the project, and what may keep a service from reaching its database.
function logEnvironment(
  environment: LocalRender["environment"],
  options: LocalPreviewRunOptions,
) {
  if (environment.fromProject.length)
    options.log?.(
      `Using the project's current ${environment.fromProject.join(", ")}.\n`,
    );
  for (const warning of environment.warnings) options.log?.(`${warning}\n`);
}

export async function localPreviewEnvironmentLabels(
  worktree: string,
): Promise<Record<string, string>> {
  const project = await localPreviewEngine(worktree).prepared();
  if (!project) return {};
  const result = await dockerHost
    .run("sh", ["-c", environmentLabelsScript, "sh", project.projectName], {
      timeoutMs: 15_000,
    })
    .catch(() => undefined);
  if (result?.exitCode !== 0) return {};
  return Object.fromEntries(
    result.stdout
      .split("\n")
      .map((line) => line.split("\t"))
      .filter(([service]) => Boolean(service))
      .map(([service, label]) => [service!, label ?? ""]),
  );
}

const environmentLabelsScript = `
ids="$(docker ps --quiet --no-trunc --filter "label=com.docker.compose.project=$1")"
[ -z "$ids" ] || docker inspect --format '{{index .Config.Labels "com.docker.compose.service"}}\t{{index .Config.Labels "blame.environment"}}' $ids
`;

// Without a gateway, values that point at the developer's computer stay as
// they are: the start goes on and the service's own error says why.
export function currentHostGateway() {
  return localPreviewHostGateway((command, args) =>
    dockerHost.run(command, args, { timeoutMs: 15_000 }),
  ).catch(() => undefined);
}

// A stopped or removed preview no longer hibernates: forget it, and unpause
// its containers (Docker would too, after delivering the stop signal).
async function releaseHibernation(worktree: string) {
  const { releaseLocalPreviewHibernation } =
    await import("./local-preview-hibernation.ts");
  await releaseLocalPreviewHibernation(worktree);
}

function localTunedDependencies(worktree: string, plan: PreviewExecutionPlan) {
  return tunedDependencies(
    dockerHost,
    previewComposeProjectName(worktree),
    plan,
  );
}

async function wanted(options: LocalPreviewRunOptions) {
  return options.wanted ? options.wanted() : true;
}

function delay(milliseconds: number) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export { errorText };
