// An epic's orchestrator runs in this computer's engine host; the stories
// it places on one of the person's Blame servers run there
// (docs/orchestrator.md, "A story on a server"). What it asks of those
// stories comes here (`storyServers`, `storyServerCall`) and goes to the
// server, except Approve & Merge, merged here as a window's is. When such
// a story moves on the server, this computer's engine host reads it again
// and looks at its epic: the orchestrator wakes then, not a minute later.

import type {
  EngineHostEvent,
  EngineHostMethod,
  StoryServerSummary,
} from "@blame/agent-runtime/engine-protocol";
import type { StoryServer } from "./story-server.ts";
import {
  approveHere,
  type ApproveInput,
  type GitHere,
  type GitServer,
} from "./story-server-git.ts";

/** What an orchestrator may ask of a story on a server. */
const orchestratorMethods = new Set<string>([
  "status",
  "storySend",
  "storyPause",
  "storyDiscard",
  "storyEnqueue",
  "storyRefresh",
  "storyGit",
  "storyApprove",
]);

export function serverSummaries(
  servers: readonly StoryServer[],
): StoryServerSummary[] {
  return servers.flatMap((server) => {
    const view = server.view();
    // A Cloud Sandbox is one story's, never a place for another.
    if (server.entry.cloud || !view.runnerId) return [];
    return [
      {
        runnerId: view.runnerId,
        name: view.name,
        state: view.state,
        ...(view.reason ? { reason: view.reason } : {}),
        ...(server.info?.machine ? { machine: server.info.machine } : {}),
      },
    ];
  });
}

export async function orchestratorServerCall(
  server: StoryServer | undefined,
  git: (server: StoryServer) => GitServer,
  here: GitHere,
  call: { runnerId: string; method: string; input: unknown },
) {
  if (!orchestratorMethods.has(call.method))
    throw new Error(
      `An orchestrator does not call ${call.method} on a server.`,
    );
  if (!server || server.entry.cloud)
    throw new Error(
      `The Blame server ${call.runnerId} is not one of this computer's.`,
    );
  if (server.state !== "connected")
    throw new Error(
      `${server.view().name} is not connected now${server.reason ? ` (${server.reason})` : ""}.`,
    );
  if (call.method === "storyApprove")
    return approveHere(git(server), here, call.input as ApproveInput);
  try {
    return await server.call(call.method as EngineHostMethod, call.input);
  } catch (error) {
    // A server of before has no `storyGit`: it is updated from Settings.
    if (
      call.method === "storyGit" &&
      /Unknown engine call/u.test(String(error))
    )
      throw new Error(
        `${server.view().name} runs a Blame server too old to show a story's work: update it (Settings, Servers).`,
        { cause: error },
      );
    throw error;
  }
}

/**
 * A story of an epic moved on a server (its turn ended, it was merged…):
 * this computer's engine host reads its project again and looks at the
 * epic, once for a burst of changes.
 */
export class EpicServerWakes {
  private readonly seen = new Map<string, string>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly localCall: (
    method: EngineHostMethod,
    input: unknown,
  ) => Promise<unknown>;
  private readonly delayMs: number;

  constructor(
    localCall: (method: EngineHostMethod, input: unknown) => Promise<unknown>,
    delayMs = 1_500,
  ) {
    this.localCall = localCall;
    this.delayMs = delayMs;
  }

  heard(event: EngineHostEvent) {
    if (event.type !== "story") return;
    const story = event.story as {
      epicId?: string | null;
      status?: string;
      agentStatus?: string | null;
    } | null;
    const epicId = story?.epicId;
    if (!epicId) return;
    // Only a change of where it stands: not each of a turn's steps.
    const now = `${story.status}\n${story.agentStatus ?? ""}`;
    if (this.seen.get(event.storyId) === now) return;
    this.seen.set(event.storyId, now);
    const key = `${event.projectId}\n${epicId}`;
    clearTimeout(this.timers.get(key));
    const timer = setTimeout(() => {
      this.timers.delete(key);
      void this.wake(event.projectId, epicId);
    }, this.delayMs);
    timer.unref?.();
    this.timers.set(key, timer);
  }

  close() {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  private async wake(projectId: string, epicId: string) {
    try {
      await this.localCall("storyRefresh", { projectId });
      await this.localCall("epicChanged", { epicId });
    } catch {
      // The minute's look finds it then.
    }
  }
}
