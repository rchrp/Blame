import { errorExcerpt } from "./command-output.js";
import { waitForDisplayWindows } from "./display-readiness.js";
import { createHash } from "node:crypto";
import { posix } from "node:path";
import type { PreviewExecutionPlan } from "../domain/execution-plan.js";
import { setupServiceId, type RenderedCompose } from "./compose-renderer.js";
import {
  ComposeEngineError,
  commandFailureDetail,
  type CommandResult,
  type DockerHost,
  type HostCommandOptions,
} from "./docker-host.js";
import { selectedSetupTasks, withDependencies } from "./service-selection.js";
import {
  setupServiceDigests,
  sharedSetupFor,
  type SharedSetupOptions,
} from "./shared-setup.js";
import { waitForServices, type StartWait } from "./start-readiness.js";

// Runs a rendered Compose project on a Docker host. The sandbox runner and
// the desktop drive previews through this engine, so setup caching, image
// preparation, start order and readiness behave the same in both.

export type EnginePhase =
  | "compose.prepare"
  | "compose.pull"
  | "compose.build"
  | "dependencies.install"
  | "services.start";

export type WorkspaceFingerprints = {
  /** Hash of the dependency lockfiles; a change reruns the setup tasks. */
  lockfiles(): Promise<string>;
  /**
   * Hash of a build context's files. Without it, buildable images are
   * rebuilt on every start and Docker's build cache makes that cheap.
   */
  buildContext?(context: string): Promise<string | undefined>;
  /**
   * Hash of what a dependency install reads beyond `lockfiles()`, or
   * undefined when it reads something no hash covers. A setup task fills a
   * volume shared with other stories only when this is known.
   */
  sharedInstall?(): Promise<string | undefined>;
};

export type ComposeEngineOptions = {
  host: DockerHost;
  /** Directory on the Docker host for the Compose file and the stamps. */
  stateDirectory: string;
  /** Progress lines and command output, for the preview run log. */
  log?: (message: string) => void;
  measure?: <T>(phase: EnginePhase, action: () => Promise<T>) => Promise<T>;
  setupTimeoutMs?: number;
  startTimeoutMs?: number;
  /**
   * Lets a story skip a setup task that another story already ran on the
   * same shared volumes (see shared-setup.ts). Unset: every story runs it.
   */
  sharedSetup?: SharedSetupOptions;
};

export type EngineOwner = { uid: number; gid: number };

export type ServiceState = {
  id: string;
  running: boolean;
  healthy?: boolean;
  /** Docker's health status: starting, healthy or unhealthy. */
  health?: string;
  /** Docker's container state, such as running, exited or created. */
  state?: string;
  exitCode?: number;
};

type PreparedProject = {
  fingerprint: string;
  projectName: string;
  targets: RenderedCompose["targets"];
  serviceVolumes: RenderedCompose["serviceVolumes"];
  /** Creation time of the volumes a setup task fills, by volume name. */
  volumeCreatedAt: Record<string, string>;
  /** The volumes other previews use too. */
  sharedVolumes?: string[];
  /** Digest of each setup container's environment, for shared setup. */
  setupDigests?: Record<string, string>;
  /** With rootless Docker, the host's user owns the shared volumes. */
  userOwnsVolumes?: boolean;
};

const ownershipImage = "busybox:1.37.0";
const defaultSetupTimeoutMs = 15 * 60_000;
const defaultStartTimeoutMs = 10 * 60_000;

export class ComposeEngine {
  private readonly options: ComposeEngineOptions;

  constructor(options: ComposeEngineOptions) {
    this.options = options;
  }

  get composeFile() {
    return posix.join(this.options.stateDirectory, "compose.yaml");
  }

  /** Writes the Compose file and creates the engine volumes for `owner`. */
  async prepare(rendered: RenderedCompose, owner: EngineOwner) {
    return this.measure("compose.prepare", async () => {
      const fingerprint = sha256(
        rendered.yaml,
        JSON.stringify(rendered.targets),
      );
      const previous = await this.prepared();
      if (previous?.fingerprint !== fingerprint) {
        await this.options.host.writeFile(this.composeFile, rendered.yaml);
      }
      const createdAt = await this.ensureVolumes(rendered, owner);
      const volumeCreatedAt = Object.fromEntries(
        rendered.volumes
          .filter(({ tracksSetup }) => tracksSetup)
          .map(({ name }) => [name, createdAt[name] ?? ""]),
      );
      const project: PreparedProject = {
        fingerprint,
        projectName: rendered.projectName,
        targets: rendered.targets,
        serviceVolumes: rendered.serviceVolumes,
        volumeCreatedAt,
        sharedVolumes: rendered.volumes
          .filter(({ shared }) => shared)
          .map(({ name }) => name),
        ...(this.options.sharedSetup
          ? { setupDigests: setupServiceDigests(rendered.yaml) }
          : {}),
        // The containers' root, who owns them, is the host's user.
        ...(rendered.remapsUsers && owner.uid === 0
          ? { userOwnsVolumes: true }
          : {}),
      };
      await this.writeJson("project.json", project);
      return { changed: previous?.fingerprint !== fingerprint };
    });
  }

  /** Runs the setup the services need, then starts them once ready. */
  async start(
    plan: PreviewExecutionPlan,
    serviceIds: string[],
    fingerprints: WorkspaceFingerprints,
  ) {
    if (!serviceIds.length) return;
    await this.runSetup(plan, serviceIds, fingerprints);
    await this.prepareImages(plan, serviceIds, fingerprints);
    await this.measure("services.start", async () => {
      // No `--wait`: Compose still starts each service once the
      // dependencies it needs are healthy, but it would only return on
      // Docker's health timer. The wait below sees the services ready as
      // soon as they answer.
      const result = await this.compose(
        ["up", "--detach", "--remove-orphans", "--no-build", ...serviceIds],
        { timeoutMs: this.startTimeoutMs + 30_000 },
        true,
      );
      if (result.exitCode !== 0) throw await this.startFailure(plan, result);
      await this.waitUntilStarted(plan, serviceIds);
    });
    await waitForDisplayWindows(
      plan,
      serviceIds,
      (id, args) => this.execInService(id, args, { timeoutMs: 15000 }),
      {
        log: (message) => this.options.log?.(message),
        stopped: (id) => this.stoppedReason(plan, id),
      },
    );
  }

  private async waitUntilStarted(
    plan: PreviewExecutionPlan,
    serviceIds: string[],
  ) {
    const project = await this.requiredPrepared();
    const wait = await waitForServices({
      plan,
      serviceIds,
      targets: project.targets,
      inspect: () => this.inspect(plan, { project }),
      timeoutMs: this.startTimeoutMs,
    });
    if (wait.outcome !== "ready") throw await this.waitFailure(wait);
  }

  /** Why the services stopped or never became ready, with their own last lines. */
  private async waitFailure(wait: Exclude<StartWait, { outcome: "ready" }>) {
    const what =
      wait.outcome === "timeout"
        ? `did not become ready within ${Math.ceil(this.startTimeoutMs / 1_000)} s`
        : undefined;
    const causes = await Promise.all(
      wait.services
        .slice(0, 2)
        .map((service) => this.serviceFailure(service, what)),
    );
    return new ComposeEngineError("SERVICE_FAILED", causes.join("\n"));
  }

  /**
   * Why `up` failed. Compose only says a container "is unhealthy" or
   * "exited"; the service's own last lines say why, such as a missing
   * setting or a database it cannot reach.
   */
  private async startFailure(
    plan: PreviewExecutionPlan,
    result: CommandResult,
  ) {
    const compose = `Compose up failed (exit code ${result.exitCode}): ${commandFailureDetail(result.stderr, result.stdout)}`;
    const states = await this.inspect(plan).catch(() => []);
    const failed = states
      .filter(
        ({ health, state, exitCode }) =>
          health === "unhealthy" ||
          state === "dead" ||
          (state === "exited" && exitCode !== 0),
      )
      .slice(0, 2);
    const causes = await Promise.all(
      failed.map((service) => this.serviceFailure(service)),
    );
    if (!causes.length)
      return new ComposeEngineError("COMPOSE_COMMAND_FAILED", compose);
    return new ComposeEngineError(
      "SERVICE_FAILED",
      `${causes.join("\n")}\n(${compose.slice(0, 300)})`,
    );
  }

  private async serviceFailure(service: ServiceState, reason?: string) {
    const what =
      reason ??
      (service.health === "unhealthy"
        ? "failed its healthcheck"
        : `stopped (${service.exitCode === undefined ? service.state : `exit code ${service.exitCode}`})`);
    const logs = await this.logs(service.id, { tail: 80, timeoutMs: 15_000 })
      .then(({ stdout, stderr }) => `${stdout}\n${stderr}`)
      .catch(() => "");
    const probe =
      service.health === "unhealthy" && !errorExcerpt(logs)
        ? await this.healthcheckOutput(service.id)
        : "";
    const excerpt = errorExcerpt(logs) || probe;
    return excerpt
      ? `Service ${service.id} ${what}. Its last lines: ${excerpt}`
      : `Service ${service.id} ${what} and printed nothing.`;
  }

  /** What the last healthcheck runs printed, when the service printed nothing. */
  private async healthcheckOutput(serviceId: string) {
    const project = await this.prepared();
    if (!project) return "";
    const result = await this.options.host
      .run("sh", ["-c", healthLogScript, "sh", project.projectName, serviceId])
      .catch(() => undefined);
    return result?.exitCode === 0 ? errorExcerpt(result.stdout, 2) : "";
  }

  /** Why a service container stopped, from its exit code and last errors. */
  private async stoppedReason(plan: PreviewExecutionPlan, serviceId: string) {
    const state = (await this.inspect(plan).catch(() => [])).find(
      ({ id }) => id === serviceId,
    );
    if (state?.state !== "exited" && state?.state !== "dead") return undefined;
    const logs = await this.logs(serviceId, { tail: 80, timeoutMs: 15_000 })
      .then(({ stdout, stderr }) => `${stdout}\n${stderr}`)
      .catch(() => "");
    const excerpt = errorExcerpt(logs);
    const code =
      state.exitCode === undefined
        ? state.state
        : `exit code ${state.exitCode}`;
    return excerpt ? `${code}: ${excerpt}` : code;
  }

  /** Runs every setup task and prepares every image, as a warm baseline. */
  async warm(plan: PreviewExecutionPlan, fingerprints: WorkspaceFingerprints) {
    const serviceIds = plan.services.map(({ id }) => id);
    await this.runSetup(plan, serviceIds, fingerprints);
    await this.prepareImages(
      plan,
      [...plan.setup.map(({ id }) => setupServiceId(id)), ...serviceIds],
      fingerprints,
    );
  }

  /**
   * Prepares a later start of these services without running anything that
   * stays up: pulls or builds the images it uses and runs the setup tasks
   * that need no service, such as dependency installs. Tasks that need a
   * service, such as migrations, wait for the real start, which waits for
   * this: an image it has no use for would only hold it back.
   */
  async prefetch(
    plan: PreviewExecutionPlan,
    serviceIds: string[],
    fingerprints: WorkspaceFingerprints,
  ) {
    if (!serviceIds.length) return;
    await this.prepareImages(
      plan,
      [
        ...selectedSetupTasks(plan, serviceIds).map(({ id }) =>
          setupServiceId(id),
        ),
        ...withDependencies(plan, serviceIds),
      ],
      fingerprints,
    );
    // With no service selected, only the tasks that need none qualify.
    await this.runSetupTasks(plan, selectedSetupTasks(plan, []), fingerprints);
  }

  /** Stops the services. `remove` also deletes their containers. */
  async stop(options: { remove?: boolean } = {}) {
    if (!(await this.prepared())) return;
    await this.compose(
      options.remove
        ? ["down", "--remove-orphans", "--timeout", "5"]
        : ["stop", "--timeout", "5"],
      { timeoutMs: 120_000 },
    );
  }

  /** Removes the project, with its own volumes; shared caches stay. */
  async remove() {
    if (!(await this.prepared())) return;
    await this.compose(
      ["down", "--remove-orphans", "--volumes", "--timeout", "5"],
      { timeoutMs: 120_000 },
    );
  }

  /**
   * Reads the state of each service's container from the Docker Engine.
   * Previews are polled every few seconds, and `docker compose ps` costs
   * about fifteen times more CPU than asking the engine directly. A caller
   * that read the prepared project already passes it.
   */
  async inspect(
    plan: Pick<PreviewExecutionPlan, "services">,
    known?: { project: PreparedProject | undefined },
  ) {
    const project = known ? known.project : await this.prepared();
    const result = project
      ? await this.options.host.run("sh", [
          "-c",
          inspectScript,
          "sh",
          project.projectName,
        ])
      : undefined;
    const rows = parseContainerRows(
      result?.exitCode === 0 ? result.stdout : "",
    );
    return plan.services.map(({ id }): ServiceState => {
      const matching = rows.filter(({ service }) => service === id);
      const row = matching.find(({ state }) => live(state)) ?? matching[0];
      return {
        id,
        // A paused container is a hibernated preview: its processes and
        // ports stay, and it answers again once unpaused.
        running: live(row?.state),
        healthy: row?.health ? row.health === "healthy" : undefined,
        health: row?.health,
        state: row?.state,
        exitCode: row?.exitCode,
      };
    });
  }

  async targets() {
    return (await this.requiredPrepared()).targets;
  }

  async execInService(
    serviceId: string,
    args: string[],
    options: HostCommandOptions = {},
  ) {
    return this.compose(["exec", "-T", serviceId, ...args], options, true);
  }

  async logs(
    serviceId: string | undefined,
    options: HostCommandOptions & { tail?: number; follow?: boolean } = {},
  ) {
    return this.compose(
      [
        "logs",
        "--no-color",
        "--tail",
        String(options.tail ?? 500),
        ...(options.follow ? ["--follow"] : []),
        ...(serviceId ? [serviceId] : []),
      ],
      options,
      true,
    );
  }

  /** Runs a Compose command on the prepared project. */
  async compose(
    args: string[],
    options: HostCommandOptions = {},
    allowFailure = false,
  ): Promise<CommandResult> {
    const project = await this.requiredPrepared();
    const result = await this.options.host.run(
      "docker",
      [
        "compose",
        "--ansi",
        "never",
        "--progress",
        "plain",
        "--project-name",
        project.projectName,
        "--file",
        this.composeFile,
        ...args,
      ],
      options,
    );
    if (!allowFailure && result.exitCode !== 0) {
      throw new ComposeEngineError(
        "COMPOSE_COMMAND_FAILED",
        `Compose ${args[0]} failed (exit code ${result.exitCode}): ${commandFailureDetail(result.stderr, result.stdout)}`,
      );
    }
    return result;
  }

  private async runSetup(
    plan: PreviewExecutionPlan,
    serviceIds: string[],
    fingerprints: WorkspaceFingerprints,
  ) {
    await this.runSetupTasks(
      plan,
      selectedSetupTasks(plan, serviceIds),
      fingerprints,
    );
  }

  private async runSetupTasks(
    plan: PreviewExecutionPlan,
    tasks: PreviewExecutionPlan["setup"],
    fingerprints: WorkspaceFingerprints,
  ) {
    if (!tasks.length) return;
    const project = await this.requiredPrepared();
    const stamps = await this.readJson<Record<string, string>>(
      "setup-fingerprints.json",
      {},
    );
    const lockfiles = await fingerprints.lockfiles();
    const inputs = this.options.sharedSetup
      ? await fingerprints.sharedInstall?.()
      : undefined;
    for (const task of tasks) {
      const serviceId = setupServiceId(task.id);
      const dependencies = task.dependsOn.filter((id) =>
        plan.services.some((service) => service.id === id),
      );
      await this.prepareImages(
        plan,
        [serviceId, ...dependencies],
        fingerprints,
      );
      // Setup runs again when what it filled is gone: a recreated
      // dependency, such as a fresh database, or a recreated node_modules
      // volume. Container identities and volume creation times are part of
      // the fingerprint.
      const containers = dependencies.length
        ? await this.startDependencies(dependencies)
        : "";
      const volumes = (project.serviceVolumes[serviceId] ?? [])
        .filter((name) => name in project.volumeCreatedAt)
        .map((name) => `${name}@${project.volumeCreatedAt[name]}`)
        .join(",");
      const fingerprint = sha256(
        JSON.stringify(task),
        lockfiles,
        containers,
        volumes,
      );
      if (stamps[task.id] === fingerprint) {
        this.options.log?.(`Setup ${task.id} is up to date.\n`);
        continue;
      }
      const shared = sharedSetupFor({
        host: this.options.host,
        options: this.options.sharedSetup,
        task,
        serviceId,
        project,
        fingerprint,
        inputs,
        marker: posix.join(
          this.options.stateDirectory,
          `setup-${task.id.replace(/[^a-zA-Z0-9_.-]/g, "-")}.marker`,
        ),
      });
      const upToDate = () =>
        this.options.log?.(
          `Setup ${task.id} is up to date (another story ran it).\n`,
        );
      if (await shared?.done()) {
        upToDate();
      } else {
        this.options.log?.(`Running setup ${task.id}.\n`);
        await this.measure("dependencies.install", async () => {
          // A story that waited for its turn behind an identical install
          // finds the volume filled now.
          const claim = await shared?.claim();
          if (claim === "done") return upToDate();
          await this.compose(["run", "--rm", "--no-deps", serviceId], {
            timeoutMs: this.options.setupTimeoutMs ?? defaultSetupTimeoutMs,
            onOutput: this.options.log,
          });
          if (claim === "run") await shared?.finish(this.options.log);
        });
      }
      stamps[task.id] = fingerprint;
      await this.writeJson("setup-fingerprints.json", stamps);
    }
  }

  private async startDependencies(serviceIds: string[]) {
    await this.compose(
      [
        "up",
        "--detach",
        "--wait",
        "--wait-timeout",
        String(Math.ceil(this.startTimeoutMs / 1_000)),
        "--no-build",
        ...serviceIds,
      ],
      { timeoutMs: this.startTimeoutMs + 30_000, onOutput: this.options.log },
    );
    const result = await this.compose(["ps", "--quiet", ...serviceIds]);
    return result.stdout.split("\n").filter(Boolean).sort().join(",");
  }

  private async prepareImages(
    plan: PreviewExecutionPlan,
    serviceIds: string[],
    fingerprints: WorkspaceFingerprints,
  ) {
    const stamps = await this.readJson<Record<string, string>>(
      "image-fingerprints.json",
      {},
    );
    const current = new Map<string, string | undefined>();
    for (const id of serviceIds) {
      current.set(id, await imageFingerprint(plan, id, fingerprints));
    }
    const pending = serviceIds.filter(
      (id) => !current.get(id) || stamps[id] !== current.get(id),
    );
    if (!pending.length) return;
    await this.measure("compose.pull", async () => {
      // A new story mostly needs images another one already pulled.
      if (await this.hasImages(pending.flatMap((id) => itemImage(plan, id))))
        return;
      await this.compose(
        ["pull", "--policy", "missing", "--ignore-buildable", ...pending],
        { onOutput: this.options.log },
      );
    });
    const buildable = pending.filter(
      (id) => imageItem(plan, id)?.container.build,
    );
    if (buildable.length) {
      await this.measure("compose.build", () =>
        this.compose(["build", ...buildable], {
          timeoutMs: this.options.setupTimeoutMs ?? defaultSetupTimeoutMs,
          onOutput: this.options.log,
        }),
      );
    }
    for (const id of pending) {
      const fingerprint = current.get(id);
      if (fingerprint) stamps[id] = fingerprint;
    }
    await this.writeJson("image-fingerprints.json", stamps);
  }

  /**
   * Whether Compose would find every image here and pull none. Asking
   * Docker takes a fraction of `compose pull`, which starts Compose to find
   * that nothing is missing. Anything else is for Compose to pull.
   */
  private async hasImages(images: string[]) {
    const names = [...new Set(images)];
    if (!names.length) return true;
    if (!names.every(fixedImage)) return false;
    const result = await this.options.host
      .run("docker", ["image", "inspect", "--format", "{{.Id}}", ...names], {
        timeoutMs: 15_000,
      })
      .catch(() => undefined);
    return (
      result?.exitCode === 0 &&
      result.stdout.split("\n").filter(Boolean).length === names.length
    );
  }

  // One host command creates the missing volumes, gives each to its owner
  // and reports when every volume was created. The owner is a container
  // user and applies at creation only: an image such as Postgres then takes
  // over its own data directory. Without root on the Docker host, a
  // throwaway container changes the owner; the containers' root, the
  // project user of rootless Docker, owns a new volume already.
  //
  // A shared cache that rootless Docker's project user does not own was
  // filled by a Blame that ran project code as another user: it is given
  // back once. Package managers run as root keep the owner of the files
  // they copy from it, which would reach the worktree.
  private async ensureVolumes(rendered: RenderedCompose, owner: EngineOwner) {
    if (!rendered.volumes.length) return {} as Record<string, string>;
    const script = rendered.volumes
      .map(({ name, owner: kind, shared, user, reclaimed }) => {
        const labels = `--label blame.preview=true${shared ? " --label blame.shared=true" : ""}`;
        const volume = shellQuote(name);
        const identity = user ?? `${owner.uid}:${owner.gid}`;
        const chown =
          kind === "project" && identity !== "0:0"
            ? `if [ "$(id -u)" = 0 ]; then chown ${identity} "$(docker volume inspect --format '{{.Mountpoint}}' ${volume})"; else docker run --rm --network none --user 0:0 -v ${volume}:/v ${ownershipImage} chown ${identity} /v; fi`
            : ":";
        return [
          `if ! docker volume inspect ${volume} >/dev/null 2>&1; then`,
          `  docker volume create ${labels} ${volume} >/dev/null`,
          `  ${chown}`,
          ...(reclaimed && identity === "0:0"
            ? [
                `elif [ "$(id -u)" != 0 ]; then`,
                // On the host, the containers' root is the user of this
                // command. One whose owner cannot be read stays as it is.
                `  owner="$(stat -c %u "$(docker volume inspect --format '{{.Mountpoint}}' ${volume})" 2>/dev/null || true)"`,
                `  if [ -n "$owner" ] && [ "$owner" != "$(id -u)" ]; then`,
                `    docker run --rm --network none --user 0:0 -v ${volume}:/v ${ownershipImage} chown -R 0:0 /v >/dev/null 2>&1 || true`,
                `  fi`,
              ]
            : []),
          `fi`,
          `printf '%s\\t%s\\n' ${volume} "$(docker volume inspect --format '{{.CreatedAt}}' ${volume})"`,
        ].join("\n");
      })
      .join("\n");
    const result = await this.options.host.run("sh", [
      "-c",
      `set -e\n${script}`,
    ]);
    if (result.exitCode !== 0) {
      throw new ComposeEngineError(
        "INVALID_CACHE_VOLUME",
        `Preview volumes could not be prepared: ${commandFailureDetail(result.stderr, result.stdout)}`,
      );
    }
    return Object.fromEntries(
      result.stdout
        .split("\n")
        .filter(Boolean)
        .map((line) => line.split("\t") as [string, string]),
    );
  }

  async prepared() {
    const value = await this.readJson<PreparedProject | undefined>(
      "project.json",
      undefined,
    );
    return value?.projectName ? value : undefined;
  }

  private async requiredPrepared() {
    const project = await this.prepared();
    if (!project) {
      throw new ComposeEngineError(
        "ENGINE_NOT_PREPARED",
        "Preview engine is not prepared.",
      );
    }
    return project;
  }

  private async readJson<T>(name: string, fallback: T): Promise<T> {
    const value = await this.options.host.readFile(
      posix.join(this.options.stateDirectory, name),
    );
    if (!value) return fallback;
    try {
      return JSON.parse(value) as T;
    } catch {
      return fallback;
    }
  }

  private writeJson(name: string, value: unknown) {
    return this.options.host.writeFile(
      posix.join(this.options.stateDirectory, name),
      JSON.stringify(value),
    );
  }

  private get startTimeoutMs() {
    return this.options.startTimeoutMs ?? defaultStartTimeoutMs;
  }

  private measure<T>(phase: EnginePhase, action: () => Promise<T>) {
    return this.options.measure
      ? this.options.measure(phase, action)
      : action();
  }
}

async function imageFingerprint(
  plan: PreviewExecutionPlan,
  id: string,
  fingerprints: WorkspaceFingerprints,
) {
  const item = imageItem(plan, id);
  if (!item) return undefined;
  const context = item.container.build?.context;
  const contextHash = context ? await fingerprints.buildContext?.(context) : "";
  if (contextHash === undefined) return undefined;
  return sha256(JSON.stringify(item.container), contextHash);
}

/**
 * An image Compose keeps once it is here. It pulls `latest`, named or
 * implied, at each start, as it may have changed.
 */
function fixedImage(image: string) {
  if (image.includes("@")) return true;
  const tag = /:([^/:]+)$/.exec(image)?.[1];
  return tag !== undefined && tag !== "latest";
}

/** The image an item runs, unless it is built from the worktree. */
function itemImage(plan: PreviewExecutionPlan, id: string) {
  const container = imageItem(plan, id)?.container;
  return container?.image ? [container.image] : [];
}

function imageItem(plan: PreviewExecutionPlan, id: string) {
  return id.startsWith("setup-")
    ? plan.setup.find((task) => setupServiceId(task.id) === id)
    : plan.services.find((service) => service.id === id);
}

// One line per container of the project, its one-off `run` containers
// left out: service, state, exit code and health status.
const inspectScript = `
ids="$(docker ps --all --quiet --no-trunc --filter "label=com.docker.compose.project=$1")"
[ -z "$ids" ] || docker inspect --format '{{index .Config.Labels "com.docker.compose.service"}}\t{{index .Config.Labels "com.docker.compose.oneoff"}}\t{{.State.Status}}\t{{.State.ExitCode}}\t{{if .State.Health}}{{.State.Health.Status}}{{end}}' $ids
`;

const healthLogScript = `
ids="$(docker ps --all --quiet --no-trunc --filter "label=com.docker.compose.project=$1" --filter "label=com.docker.compose.service=$2")"
[ -z "$ids" ] || docker inspect --format '{{if .State.Health}}{{range .State.Health.Log}}{{.Output}}{{end}}{{end}}' $ids
`;

function live(state: string | undefined) {
  return state === "running" || state === "paused";
}

function parseContainerRows(value: string) {
  return value.split("\n").flatMap((line) => {
    const [service, oneoff, state, exitCode, health] = line.split("\t");
    if (!service || !state || oneoff === "True") return [];
    return [
      {
        service,
        state,
        exitCode: /^\d+$/.test(exitCode ?? "") ? Number(exitCode) : undefined,
        // A stopped container keeps its last health status, often
        // unhealthy from the stop itself; like Compose, report health only
        // while the container runs.
        health: (state === "running" && health) || undefined,
      },
    ];
  });
}

function sha256(...parts: string[]) {
  const hash = createHash("sha256");
  for (const part of parts) hash.update(part).update("\0");
  return hash.digest("hex");
}

function shellQuote(value: string) {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}
