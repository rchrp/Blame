import type {
  PreviewManifest,
  PreviewManifestService,
  PreviewLifecycleState,
  ProjectRunConfiguration,
  ProjectRunConfigurationStatus,
} from "@blame/agent-runtime";

export type PreviewRuntimeSelectionState = {
  desiredStatus: "running" | "stopped";
  lifecycle?: PreviewLifecycleState;
  selectedConfigurationId?: string;
};

export type PreviewRuntimeContainerState = {
  exitCode?: number;
  health?: string;
  service: string;
  status?: string;
};

/**
 * The run configuration asked for, which is also meant to run, else the
 * project's default.
 */
export function initialPreviewRuntimeSelection(
  configurations: ProjectRunConfiguration[],
  requestedId: string | null | undefined,
): PreviewRuntimeSelectionState {
  const requested = configurations.find(({ id }) => id === requestedId);
  const selected =
    requested ??
    configurations.find(({ default: isDefault }) => isDefault) ??
    configurations[0];
  return {
    desiredStatus: requested ? "running" : "stopped",
    ...(selected ? { selectedConfigurationId: selected.id } : {}),
  };
}

/**
 * What a preview that is only prepared is left as: its run configuration is
 * selected, and nothing asks for it to run, which preview recovery would
 * take for a start. One that was started, stopped or put to sleep before
 * stays so (its lifecycle says it was); in use or asleep, on what it ran.
 * What failed may be what its new setup fixes: it waits for a start.
 */
export function preparedPreviewRuntimeSelection(
  configurations: ProjectRunConfiguration[],
  requestedId: string | null | undefined,
  before: PreviewRuntimeSelectionState,
): PreviewRuntimeSelectionState {
  const lifecycle =
    before.lifecycle?.status === "error"
      ? idlePreview(before.lifecycle.since)
      : before.lifecycle;
  const started = before.desiredStatus === "running" && Boolean(lifecycle);
  const kept =
    started || lifecycle?.phase === "suspended"
      ? configurations.find(({ id }) => id === before.selectedConfigurationId)
      : undefined;
  return {
    ...initialPreviewRuntimeSelection(configurations, requestedId),
    ...(kept ? { selectedConfigurationId: kept.id } : {}),
    ...(lifecycle ? { lifecycle } : {}),
    desiredStatus: started ? "running" : "stopped",
  };
}

/**
 * What a repair that starts nothing leaves the preview as: prepared again,
 * on the run configuration it has. One that was not prepared yet gets its
 * story's. While that is still to be chosen, none is selected: the default
 * would pass for a choice, which the next repair would start and keep.
 */
export function repairedPreviewRuntimeSelection(
  configurations: ProjectRunConfiguration[],
  requestedId: string | null | undefined,
  before: PreviewRuntimeSelectionState,
): PreviewRuntimeSelectionState {
  const repaired = preparedPreviewRuntimeSelection(
    configurations,
    before.selectedConfigurationId ?? requestedId,
    before,
  );
  const chosen =
    Boolean(before.selectedConfigurationId) ||
    configurations.length === 1 ||
    configurations.some(({ id }) => id === requestedId);
  if (!chosen) delete repaired.selectedConfigurationId;
  return repaired;
}

function idlePreview(since: string): PreviewLifecycleState {
  return { phase: "idle", since, status: "idle" };
}

export function selectedPreviewRunConfiguration(
  configurations: ProjectRunConfiguration[],
  state: PreviewRuntimeSelectionState,
) {
  return (
    configurations.find(({ id }) => id === state.selectedConfigurationId) ??
    configurations.find(({ default: isDefault }) => isDefault) ??
    configurations[0]
  );
}

export function shouldStartBrowserPreview(
  configurations: ProjectRunConfiguration[],
  state: PreviewRuntimeSelectionState,
  manifest: PreviewManifest | undefined,
) {
  if (state.desiredStatus !== "running") return false;
  const selected = selectedPreviewRunConfiguration(configurations, state);
  if (!manifest || !selected) return false;
  if (selected.category !== "web" && selected.category !== "mobile")
    return false;
  return manifest.services.some(
    (service) =>
      service.id === selected.previewService && browserPreviewService(service),
  );
}

export function selectedPreviewRuntimeServiceIds(
  configurations: ProjectRunConfiguration[],
  state: PreviewRuntimeSelectionState,
  runtimeServiceIds: string[],
  manifest?: PreviewManifest,
) {
  const selected = selectedPreviewRunConfiguration(configurations, state);
  if (!selected) return [];
  const runtimeServices = new Set(runtimeServiceIds);
  if (selected && hostOnlyRunConfiguration(selected)) return [];
  const selectedServices = manifest
    ? previewRunConfigurationServiceIds(selected, manifest)
    : selected.services;
  return selectedServices.filter((service) => runtimeServices.has(service));
}

export function previewRunConfigurationStatus(
  configuration: ProjectRunConfiguration,
  containers: PreviewRuntimeContainerState[],
  runtimeState: PreviewRuntimeSelectionState,
): ProjectRunConfigurationStatus {
  const services = configuration.services;
  if (configuration.previewTarget && !services.length)
    return runtimeState.desiredStatus === "running" ? "running" : "stopped";
  if (hostOnlyRunConfiguration(configuration)) return "stopped";
  const matching = containers.filter(({ service }) =>
    services.includes(service),
  );
  const selected =
    runtimeState.desiredStatus === "running" &&
    runtimeState.selectedConfigurationId === configuration.id;
  // A stop is expected unless this configuration should be running and no
  // start, restart or stop is under way.
  const stopExpected =
    !selected || runtimeState.lifecycle?.status === "pending";
  if (
    matching.some((container) =>
      runtimeContainerFailed(container, stopExpected),
    )
  )
    return "error";
  if (!stopExpected && matching.some(({ status }) => status === "exited")) {
    return "error";
  }
  if (
    services.length > 0 &&
    services.every((service) => serviceRunning(service, matching))
  ) {
    return "running";
  }
  if (selected) return "starting";
  return "stopped";
}

function hostOnlyRunConfiguration(configuration: ProjectRunConfiguration) {
  if (configuration.previewTarget || configuration.services.length)
    return false;
  return (
    configuration.category === "desktop" ||
    configuration.category === "mobile" ||
    configuration.category === "terminal" ||
    configuration.category === "other"
  );
}

export function previewRunConfigurationServiceIds(
  configuration: ProjectRunConfiguration,
  manifest: PreviewManifest,
) {
  const runtimeServices = new Set(manifest.services.map(({ id }) => id));
  const target = manifest.devices?.find(
    (d) => d.id === configuration.previewTarget,
  );
  const active = new Set([
    ...configuration.services,
    ...(target?.dependsOn ?? []),
    ...(target?.bindings ?? []).map((b) => b.source.service),
  ]);
  const pending = Array.from(active);
  while (pending.length) {
    const serviceId = pending.shift();
    const service = manifest.services.find(({ id }) => id === serviceId);
    if (!service) continue;
    for (const dependency of previewServiceDependencies(service)) {
      if (!runtimeServices.has(dependency) || active.has(dependency)) continue;
      active.add(dependency);
      pending.push(dependency);
    }
  }
  return Array.from(active);
}

function previewServiceDependencies(service: PreviewManifestService) {
  return Array.from(
    new Set([
      ...(service.dependsOn ?? []),
      ...(service.bindings ?? []).map(({ source }) => source.service),
    ]),
  );
}

function browserPreviewService(service: PreviewManifestService) {
  return (
    service.kind === "preview" &&
    service.endpoints.some(({ protocol }) => protocol !== "tcp")
  );
}

function serviceRunning(
  service: string,
  containers: PreviewRuntimeContainerState[],
) {
  return containers.some(
    (container) =>
      container.service === service &&
      // Paused: hibernated, and woken by its next use.
      (container.status === "running" || container.status === "paused"),
  );
}

// Exit codes of a container stopped by a signal: Docker stops containers
// with SIGTERM, then SIGKILL after the grace period.
const stoppedExitCodes = new Set([0, 130, 137, 143]);

function runtimeContainerFailed(
  container: PreviewRuntimeContainerState,
  stopExpected: boolean,
) {
  if (container.health === "unhealthy" || container.status === "dead")
    return true;
  if (container.status === "removing") return !stopExpected;
  if (container.status !== "exited") return false;
  return !(stopExpected && stoppedExitCodes.has(container.exitCode ?? -1));
}
