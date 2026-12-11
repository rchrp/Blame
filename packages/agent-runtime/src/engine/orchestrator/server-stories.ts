// An epic's stories placed on one of the person's Blame servers
// (docs/orchestrator.md, "A story on a server"): the orchestrator stays on
// this computer, the story's worktree, agent and checks are on the server.
// What the orchestrator asks of such a story goes to the server's engine
// host through the app (`storyServerCall`), never to this computer's
// engine: reading a session on the wrong host would end its turn there.
// Its approval is merged here, as a window's is: the story's branch comes
// back, then merges into the epic's branch in the project folder.

import type { EngineSessionStatus } from "../protocol.js";
import type { DesktopServices } from "../desktop-services.js";
import { hasRuntime } from "../stories/endings.js";
import type { StoryService } from "../stories/service.js";
import {
  parseStory,
  storyResumeMessage,
  storyRunner,
  type HostStory,
} from "../stories/story.js";
import type {
  StoryMergeOutcome,
  StoryServerSummary,
} from "../story-protocol.js";
import type { GitRun } from "./branch.js";

/** The server that runs a story another machine runs; none when this one does. */
export function serverOf(
  story: Pick<HostStory, "id" | "runMode" | "runnerId">,
  runner: string | null | undefined,
) {
  const of = storyRunner(story);
  return of?.startsWith("server:") && of !== (runner ?? null) ? of : undefined;
}

/** The Blame server this host is, if it is one (signed out: none). */
export function runnerOf(service: StoryService) {
  try {
    return service.context().runner ?? null;
  } catch {
    return null;
  }
}

/**
 * The story service as the orchestrator uses it: a story on a server is
 * read and acted on there, every other one here.
 */
export function serverAwareStories(service: StoryService): StoryService {
  const runner = () => runnerOf(service);
  const desktop = () => service.context().desktop;
  const known = (storyId: string) => {
    const payload = service.payload(storyId);
    return payload === undefined ? undefined : parseStory(payload);
  };
  const where = async (storyId: string) => {
    const story = known(storyId) ?? (await service.read(storyId));
    return { story, server: serverOf(story, runner()) };
  };
  const call = (server: string, method: string, input: unknown) =>
    callServer(desktop(), server, method, input);
  const overrides: Partial<StoryService> = {
    async storyStatus(storyId) {
      const story = known(storyId);
      const server = story && serverOf(story, runner());
      if (!story || !server) return service.storyStatus(storyId);
      if (!story.engineSessionId || !hasRuntime(story.status)) return undefined;
      // A server is Linux: its stories' sessions are on its own engine.
      const [status] = (await call(server, "status", {
        sessions: [story.engineSessionId],
        location: "host",
      })) as EngineSessionStatus[];
      return status;
    },
    async send(storyId, input) {
      const { story, server } = await where(storyId);
      if (!server) return service.send(storyId, input);
      if (input.unless?.(story)) return story;
      // What crosses to the server: never the local test (`unless`).
      const { message, steer, turn, origin } = input;
      return parseStory(
        await call(server, "storySend", {
          storyId,
          message,
          ...(steer === undefined ? {} : { steer }),
          ...(turn === undefined ? {} : { turn }),
          ...(origin ? { origin } : {}),
        }),
      );
    },
    async resume(storyId, turn, still = () => true) {
      const { server } = await where(storyId);
      if (!server) return service.resume(storyId, turn, still);
      return overrides.send!(storyId, {
        message: { text: storyResumeMessage },
        origin: "blame",
        turn,
        unless: (story) => story.agentStatus === "Running" || !still(),
      });
    },
    async pause(storyId) {
      const { server } = await where(storyId);
      if (!server) return service.pause(storyId);
      return parseStory(await call(server, "storyPause", { storyId }));
    },
    async approve(storyId, input) {
      const { server } = await where(storyId);
      if (!server) return service.approve(storyId, input);
      const outcome = (await call(server, "storyApprove", {
        storyId,
        ...input,
      })) as StoryMergeOutcome;
      void service.refresh().catch(() => undefined);
      return outcome;
    },
    async discard(storyId, reason) {
      const { server } = await where(storyId);
      if (!server) return service.discard(storyId, reason);
      return parseStory(
        await call(server, "storyDiscard", { storyId, reason }),
      );
    },
    async enqueue(storyId) {
      const { server } = await where(storyId);
      if (!server) return service.enqueue(storyId);
      return parseStory(await call(server, "storyEnqueue", { storyId }));
    },
    async create(input) {
      const story = await service.create(input);
      const server = serverOf(story, runner());
      // Its server starts it now, not at its next read of the project.
      if (server)
        await call(server, "storyRefresh", {
          projectId: story.projectId,
        }).catch(() => undefined);
      return story;
    },
  };
  return new Proxy(service, {
    get(target, key, receiver) {
      if (Object.hasOwn(overrides, key))
        return overrides[key as keyof typeof overrides];
      const value: unknown = Reflect.get(target, key, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** How the orchestrator reads a story's work with Git: on its server, for one there. */
export function storyGit(
  story: Pick<HostStory, "id" | "runMode" | "runnerId" | "worktree">,
  local: GitRun | undefined,
  desktop: DesktopServices | undefined,
  runner: string | null | undefined,
): GitRun | undefined {
  const server = serverOf(story, runner);
  // A merged story's work is read here, where it was merged.
  if (!server || !story.worktree) return local;
  return async (_cwd, args) =>
    (await callServer(desktop, server, "storyGit", {
      storyId: story.id,
      args,
    })) as string;
}

/** The person's servers, as the app knows them now; none without the app. */
export async function personServers(
  desktop: DesktopServices | undefined,
): Promise<StoryServerSummary[]> {
  if (!desktop?.storyServers) return [];
  return desktop.storyServers({}).catch(() => []);
}

/** The server a story is placed on, by the name `epic_board` shows or its runner id. */
export function serverNamed(
  servers: readonly StoryServerSummary[],
  name: string | undefined,
) {
  const wanted = name?.trim().toLowerCase();
  if (!wanted) return undefined;
  return (
    servers.find((server) => server.runnerId.toLowerCase() === wanted) ??
    servers.find((server) => server.name.toLowerCase() === wanted)
  );
}

/** A server's machine in a few words, for `epic_board`. */
export function machineWords(server: StoryServerSummary) {
  const machine = server.machine;
  if (!machine)
    return "its hardware is not known (a server of before: update it in Settings, Servers)";
  const gpus = machine.gpus.length
    ? machine.gpus
        .map(
          (gpu) =>
            `${gpu.name}${gpu.memoryMb ? ` (${Math.round(gpu.memoryMb / 1024)} GB)` : ""}`,
        )
        .join(", ")
    : "no NVIDIA GPU";
  return [
    `${machine.os} ${machine.arch}`,
    machine.cpu,
    machine.memoryGb ? `${machine.memoryGb} GB` : undefined,
    gpus,
  ]
    .filter(Boolean)
    .join(", ");
}

async function callServer(
  desktop: DesktopServices | undefined,
  runnerId: string,
  method: string,
  input: unknown,
) {
  if (!desktop?.storyServerCall)
    throw new Error(
      "This story runs on a Blame server, which only the Blame app reaches.",
    );
  return desktop.storyServerCall({ runnerId, method, input });
}
