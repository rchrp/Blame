// Where an epic's stories run, and what the person must allow first: a
// story on their own computer or one of their servers always, and the rest
// when the epic asks before launching (docs/orchestrator.md, "Approvals").

import { arch, cpus, platform, totalmem } from "node:os";
import type { Epic, OrchestratorNewStory, StoryRunMode } from "../protocol.js";
import { storyApi } from "../stories/api.js";
import { initializationDecision } from "../stories/queue.js";
import type { HostStory } from "../stories/story.js";
import type { StoryServerSummary } from "../story-protocol.js";
import type { EpicDesk } from "./actions.js";
import { machineWords, serverNamed, serverOf } from "./server-stories.js";

/**
 * The engine's approval request for `create_stories`, `update_story` or
 * `approve_story`: allowed at once, or the person's (`undefined`).
 */
export function launchApproval(
  tool: string,
  input: Record<string, unknown>,
  askBeforeLaunch: boolean,
): "approved" | undefined {
  // A story on the person's computer or server is always theirs to allow.
  if (tool === "create_stories" && placesOnHost(input)) return undefined;
  if (!askBeforeLaunch) return "approved";
  if (tool === "create_stories") {
    const stories = Array.isArray(input.stories) ? input.stories : [];
    if (
      stories.length &&
      stories.every((story) => (story as { hold?: unknown })?.hold === true)
    )
      return "approved";
  }
  if (tool === "update_story" && input.queue !== true) return "approved";
  return undefined;
}

function placesOnHost(input: Record<string, unknown>) {
  const stories = Array.isArray(input.stories) ? input.stories : [];
  return stories.some((story) => {
    const placement = (story as { placement?: unknown })?.placement;
    return placement === "host" || placement === "server";
  });
}

/** Where a story can run, as `epic_board` tells the orchestrator. */
export function storyEnvironments(servers: readonly StoryServerSummary[] = []) {
  const os = { darwin: "macOS", win32: "Windows", linux: "Linux" }[
    platform() as "darwin" | "win32" | "linux"
  ];
  const cpu = cpus()[0]?.model.trim();
  const memory = Math.round(totalmem() / 2 ** 30);
  const gpu =
    platform() === "darwin" && arch() === "arm64"
      ? "Apple Silicon GPU (Metal)"
      : "its own GPU, if it has one";
  return {
    isolated:
      "a worktree in Blame Runtime's Linux VM: no GPU, software rendering only, no system packages; the default",
    host: `a worktree on the person's computer itself: ${os ?? platform()} ${arch()}${cpu ? `, ${cpu}` : ""}, ${memory} GB, ${gpu}; only with placement host, a reason and their approval, one story at a time, no managed preview`,
    servers: servers.length
      ? servers.map((server) => ({
          name: server.name,
          state: server.state,
          machine: machineWords(server),
          ...(server.reason ? { reason: server.reason } : {}),
        }))
      : "none: the person can add one of their machines over SSH (a story's run mode, Add a server…)",
    ...(servers.length
      ? {
          server:
            "placement server with server: <name>: the story's worktree, agent and checks run on that machine itself (its own GPU, OS and memory), on the epic's branch; only with a reason and the person's approval, and only while it is connected",
        }
      : {}),
  };
}

/** Where `epic_board` says a story runs, when not in the VM. */
export function placementOf(
  story: HostStory,
  servers: readonly StoryServerSummary[],
  runner: string | null | undefined,
) {
  if (story.runMode === "host") return { placement: "host" };
  const server = serverOf(story, runner);
  if (!server) return {};
  const known = servers.find((each) => each.runnerId === server);
  return { placement: "server", server: known?.name ?? server };
}

/**
 * The server each story of a call that names one runs on, by key: one the
 * person added and connected now, else the call is refused.
 */
export function serverPlacements(
  batch: readonly OrchestratorNewStory[],
  servers: readonly StoryServerSummary[],
) {
  const placed = new Map<string, string>();
  for (const story of batch) {
    if (story.placement !== "server") continue;
    const server = serverNamed(servers, story.server);
    if (!server)
      throw refused(
        `Story ${story.key} names no server of the person's${story.server ? ` (${story.server})` : ""}.`,
        servers.length
          ? `Use a name epic_board lists in environments.servers: ${servers.map((each) => each.name).join(", ")}.`
          : "They have added none: ask them to add one (a story's run mode, Add a server…), or place it elsewhere.",
      );
    if (server.state !== "connected")
      throw refused(
        `${server.name} is not connected now${server.reason ? ` (${server.reason})` : ""}, so story ${story.key} would not start there.`,
        "Ask the person to bring it back, or place the story elsewhere.",
      );
    placed.set(story.key, server.runnerId);
  }
  return placed;
}

/**
 * How the epic's stories run: in a worktree of the epic's branch, never
 * Direct (in the project folder, on its current branch). A project whose
 * stories would run Direct (no working preview environment, or Direct as
 * the person's default) is refused: its stories would not land on the
 * epic's branch. A story on a server runs Local Container on its Docker,
 * whatever the person's run mode.
 */
export async function isolatedRunMode(
  desk: EpicDesk,
  epic: Epic,
  onServer = false,
): Promise<StoryRunMode> {
  const preferences = desk.stories.preferences();
  const mode: StoryRunMode =
    !onServer && preferences?.runMode && preferences.runMode !== "direct"
      ? preferences.runMode
      : "local-container";
  // A Cloud Sandbox story is its own sandbox's to run, and the server there
  // has no conversation of the epic: it holds the story as run elsewhere,
  // for ever, and nothing tells the orchestrator.
  if (mode === "vercel-compose")
    throw refused(
      "The person's run mode is Cloud Sandbox, and an epic's stories cannot run there yet: they would never start.",
      "Ask the person to choose Local Container on any story (new stories take the last run mode chosen), or place them on one of their servers.",
    );
  const { connection } = desk.stories.context();
  const snapshot = await storyApi(connection).initialization(epic.projectId);
  const decision = initializationDecision(
    snapshot.initialization,
    mode,
    Date.now(),
    preferences?.initializingProjects?.includes(epic.projectId) ?? false,
  );
  if (decision === "run-direct")
    throw refused(
      "This project has no working preview environment, so its stories would run in the person's project folder on its own branch, not on the epic's branch.",
      "Ask the person to set up the preview environment first.",
    );
  return mode;
}

function refused(what: string, then: string) {
  return new Error(`${what} ${then}`);
}
