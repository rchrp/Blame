// The start of a queued story: where it runs, what it needs first, its
// worktree, its session and its first message. It says why the story waits
// when it cannot start now; it throws when the start failed, after putting
// the story back in the queue. Whatever it leaves when it is cut short (a
// quit, a write that failed twice) the service's reconcile settles.

import { inCloudSandbox } from "./cloud-commits.js";
import { randomUUID } from "node:crypto";
import {
  startsAfterBriefing,
  type StartsAfterReport,
} from "../../development-prompt-parts.js";
import type { ApiConnection } from "../../types.js";
import type { DesktopServices } from "../desktop-services.js";
import type {
  EngineHostInput,
  EngineHostMethod,
  EngineHostResult,
} from "../protocol.js";
import type {
  StoryHostEvent,
  StoryPreferences,
  StoryStartStep,
  StoryWaitReason,
} from "../story-protocol.js";
import type { StoryApi } from "./api.js";
import { firstRunConfiguration } from "./first-configuration.js";
import { initializationDecision, runtimeWait } from "./queue.js";
import {
  storyPersonalization,
  storySessionSettings,
  storyTurnModel,
} from "./settings.js";
import {
  storyDisplayId,
  storyLocation,
  storyMessage,
  withAgentModel,
  type HostStory,
  type StoryUpdate,
} from "./story.js";

export type StoryEventExtra = Omit<
  Extract<StoryHostEvent, { type: "story" }>,
  "type" | "projectId" | "storyId" | "story"
>;

/** What the service gives a start, a turn or an ending. */
export type StoryContext = {
  /** The machine the host is: a Blame server's `server:<id>`, else none. */
  runner?: string | null;
  api: StoryApi;
  connection: ApiConnection;
  preferences: StoryPreferences | undefined;
  desktop: DesktopServices;
  call<M extends EngineHostMethod>(
    method: M,
    input: EngineHostInput<M>,
  ): Promise<EngineHostResult<M>>;
  /** The story as the API keeps it now (the service's cache learns it too). */
  read(storyId: string): Promise<HostStory>;
  /** Writes the story and tells the windows; resolves with the story as the API keeps it. */
  patch(
    story: HostStory,
    update: StoryUpdate,
    extra?: StoryEventExtra,
  ): Promise<HostStory>;
  /** The same, tried again a few times: for the writes a story must not miss. */
  patchDurably(story: HostStory, update: StoryUpdate): Promise<HostStory>;
  /** This computer runs the story (from its start on): only it settles the story. */
  own(story: HostStory, path: string, session?: string): Promise<void>;
  /** The story no longer runs here. */
  release(storyId: string): Promise<void>;
  /** A session the service made for a story: each turn it ends will be told. */
  sessionMade(session: string): Promise<void>;
  /** A session the service deleted. */
  sessionDropped(session: string): Promise<void>;
  /** What a story's start does now. */
  step(storyId: string, step: StoryStartStep): void;
};

/** What a start did: started, or why the story waits. */
export type StartResult =
  { started: true } | { notReady: true } | { wait: StoryWaitReason };

export async function startStory(
  context: StoryContext,
  queued: HostStory,
  projectPath: string,
): Promise<StartResult> {
  const { api, desktop, preferences } = context;
  // Read with the story, which it does not depend on.
  const initialization = ahead(api.initialization(queued.projectId));
  // The details (attachments, excerpts) and the status as the API has it now.
  const story = await context.read(queued.id);
  if (story.status !== "ready") return { notReady: true };
  const turn = storyTurnModel(story, preferences, undefined, true);
  if (!preferences || !turn) return { wait: { kind: "no-model" } };
  const snapshot = await initialization;
  let mode = story.runMode ?? preferences.runMode;
  // A server has no folder of the person's to work in, and no cloud of
  // theirs: its story always gets a worktree of its own there, with its
  // preview in the server's Docker, or none until the project has one.
  const onServer = Boolean(context.runner);
  // In its own Cloud Sandbox, a story works in the sandbox's folder of it
  // (its project, cloned on the story's branch), next to its preview.
  const inSandbox = inCloudSandbox(context.runner);
  if (onServer) mode = inSandbox ? "direct" : "local-container";
  // On the person's computer, in a worktree of its own: no preview
  // environment, no runtime VM (the orchestrator placed it there for the
  // host's hardware or system, with the person's approval).
  const onHost = mode === "host" && !onServer;
  const gate = initializationDecision(
    snapshot.initialization,
    mode,
    Date.now(),
    preferences.initializingProjects?.includes(story.projectId) ?? false,
  );
  if (gate === "wait") return { wait: { kind: "initialization" } };
  // An epic's story never runs Direct (in the person's folder, on its
  // branch): it waits for the preview environment to be fixed.
  if (story.epicId && !onServer && (gate === "run-direct" || mode === "direct"))
    return { wait: { kind: "epic", epicId: story.epicId, hold: "direct" } };
  // No usable preview environment: run Direct rather than wait for one.
  if (gate === "run-direct" && !onServer) {
    await context.patch(story, { runMode: "direct" }, { directFallback: true });
    mode = "direct";
  }
  if (mode === "vercel-compose" && !preferences.premium)
    return { wait: { kind: "cloud-without-premium" } };
  const direct = mode === "direct";
  const runtimeProfile =
    mode === "vercel-compose" ? "vercel-compose" : "local-container";
  const workspaceMode = direct
    ? "direct"
    : onHost
      ? "host"
      : mode === "local-container"
        ? "local-container"
        : "cloud-mirror";
  // Local Container stories wait for the Blame Runtime (or ask for it).
  const runtime =
    direct || onHost ? undefined : runtimeWait(mode, preferences.runtimePhase);
  if (runtime) return { wait: runtime };
  const report = await required(desktop.checkHostDependencies)({
    // A runtime the window cannot report on is checked here instead.
    includeRuntime:
      direct || onHost || preferences.runtimePhase !== "unavailable"
        ? false
        : undefined,
    runtimeProfile,
    workspaceMode,
  });
  if (!report.ok)
    return {
      wait: {
        kind: "host-dependencies",
        report,
        runtimeProfile,
        workspaceMode,
      },
    };
  context.step(story.id, "workspace");
  // The person's server gets the branch the story starts from first, never
  // before it may start, and says which it is. A sync that fails fails the
  // start, tried again as any other, rather than start from what it had.
  let targetBranch = story.targetBranch;
  if (onServer && !inSandbox) {
    const sent = await required(desktop.syncProject)({
      root: projectPath,
      targetBranch: story.targetBranch ?? null,
    });
    if (!sent) return { wait: { kind: "no-project" } };
    targetBranch = sent.targetBranch;
  }
  // Git won't commit the story's work without a name and an email, which the
  // project sent to a server brings.
  const identity = await desktop
    .gitIdentity?.({ root: projectPath })
    .catch(() => undefined);
  if (identity?.available && !identity.configured)
    return { wait: { kind: "git-identity" } };

  const worktree = await required(desktop.createStoryWorktree)({
    branch: story.branch,
    // Direct runs in the project folder: no new worktree or branch.
    direct,
    // A host story's worktree is on this computer, never in the VM.
    ...(onHost ? { host: true } : {}),
    repositoryRoot: projectPath,
    runtimeProfile,
    storyId: story.id,
    storyReference: storyDisplayId(story),
    targetBranch,
    // It only names the first try's branch and worktree.
    title: story.title,
    worktree: story.worktree,
  });
  const baseCommit = await desktop
    .git?.({ cwd: worktree.worktree, args: ["rev-parse", "HEAD"] })
    .then((hash) => hash.trim() || null)
    .catch(() => null);
  // Taken only while still queued: another machine of the account that
  // started it first keeps it, and this one leaves it alone.
  const working = await context
    .patch(
      story,
      {
        baseCommit: baseCommit ?? null,
        branch: worktree.branch,
        // Kept from the first run on: the story merges back where it started.
        // Direct works on the project folder's branch, whatever was chosen.
        // A Cloud Sandbox's folder is on the story's own branch, never its
        // target, which the API recorded when the project came there.
        targetBranch: inSandbox
          ? (story.targetBranch ?? null)
          : direct
            ? worktree.targetBranch
            : (story.targetBranch ?? worktree.targetBranch),
        status: "in-progress",
        // Its preview is the sandbox's: the windows show it as a cloud one.
        workspaceMode: inSandbox ? "cloud-mirror" : worktree.workspaceMode,
        worktree: worktree.worktree,
        ifStatus: "ready",
      },
      // Its preview waits for the environment to be checked; its agent starts.
      direct || onHost
        ? {}
        : { started: { environment: snapshot.initialization } },
    )
    .catch((error: unknown) => {
      if ((error as { status?: unknown }).status === 409) return undefined;
      throw error;
    });
  if (!working) return { notReady: true };
  // This computer runs it from now: a quit from here on is settled here.
  await context.own(story, projectPath);
  context.step(story.id, "agent");
  let session: string | undefined;
  try {
    // What its first message needs, read while its session is made: its
    // files, and what the stories it starts after delivered.
    const message = ahead(
      storyMessage(
        story.summary,
        story.codeSelectionAttachments,
        story.fileAttachments,
        (file) => api.attachment(file.id, file.name),
      ),
    );
    const reports = ahead(
      startsAfterReports(
        context,
        story,
        worktree.worktree,
        storyLocation(worktree.workspaceMode),
      ),
    );
    const started = { ...story, ...working };
    const settings = storySessionSettings({
      story: {
        ...started,
        runConfigurationId: firstRunConfiguration(
          started,
          snapshot.initialization?.runConfigurations ?? [],
        ),
      },
      projectPath,
      snapshot,
      model: turn.model,
      maxContextTokens: turn.maxContextTokens,
      compaction: turn.compaction,
      personalization: storyPersonalization(story, preferences),
    });
    // A story keeps one conversation: a requeued story continues it. A
    // session that never got its first message goes, so that the new one
    // starts with the story's brief.
    session = await reusableSession(
      context,
      story,
      storyLocation(worktree.workspaceMode),
    );
    const created = !session;
    session ??= randomUUID();
    await desktop.prepareStoryTurn?.({
      session,
      projectId: story.projectId,
      root: worktree.worktree,
      workspaceMode: worktree.workspaceMode,
      created,
      apiConnection: context.connection,
    });
    if (created) {
      await context.call("createSession", { session, ...settings });
      await context.sessionMade(session);
    }
    await context.own(story, projectPath, session);
    const { model } = settings.settings;
    // Said before the turn starts, so that the end of the turn settles it.
    await context.patchDurably(working, {
      agentLastError: null,
      agentModels: withAgentModel(story.agentModels, {
        modelId: model.modelId,
        providerId: model.providerId,
        reasoningEffort: model.reasoning ?? null,
      }),
      agentStatus: "Running",
      engineSessionId: session,
    });
    const request = await message;
    const earlier = startsAfterBriefing(await reports);
    await context.call("send", {
      session,
      message: earlier
        ? { ...request, text: [request.text, earlier].join("\n\n") }
        : request,
      delivery: "turn",
      settings,
    });
  } catch (error) {
    // Back to the queue: its worktree is reused on the next attempt, and
    // its session too once it has its first message (else it is dropped
    // then). A write that fails here is the service's reconcile's to redo.
    const restored = await context
      .patchDurably(working, {
        agentLastError: errorMessage(error),
        agentStatus: null,
        engineSessionId: session ?? story.engineSessionId ?? null,
        status: "ready",
      })
      .then(
        () => true,
        () => false,
      );
    if (restored) await context.release(story.id).catch(() => undefined);
    throw error;
  }
  return { started: true };
}

/** Asked before it is needed: what it throws is only seen once awaited. */
function ahead<Value>(asked: Promise<Value>) {
  asked.catch(() => undefined);
  return asked;
}

/**
 * What each story this one starts after delivered, for its brief: what its
 * agent last reported and the files its merge changed. Whatever cannot be
 * read is left out: the story starts without it.
 */
async function startsAfterReports(
  context: StoryContext,
  story: HostStory,
  worktree: string,
  location: ReturnType<typeof storyLocation>,
): Promise<StartsAfterReport[]> {
  const ids = [...new Set(story.startsAfter ?? [])].filter(
    (id) => id !== story.id,
  );
  const reports = await Promise.all(
    ids.map((id) => startsAfterReport(context, id, worktree, location)),
  );
  return reports.flatMap((report) => (report ? [report] : []));
}

async function startsAfterReport(
  context: StoryContext,
  id: string,
  worktree: string,
  location: ReturnType<typeof storyLocation>,
): Promise<StartsAfterReport | undefined> {
  try {
    const { story, payload } = await context.api.get(id);
    const fields = payload as { baseCommit?: unknown; mergeCommit?: unknown };
    const baseCommit = text(fields.baseCommit);
    const mergeCommit = text(fields.mergeCommit);
    const [reply, files] = await Promise.all([
      lastReply(context, story, location),
      mergeCommit
        ? changedFiles(context, worktree, baseCommit, mergeCommit)
        : undefined,
    ]);
    return {
      storyNumber: story.storyNumber,
      title: story.title,
      ...(reply ? { reply } : {}),
      ...(files?.length ? { files } : {}),
    };
  } catch {
    return undefined;
  }
}

// What the agent said its last turn did, as its session's records say (the
// account keeps them once the merge deleted the engine's copy). A story
// that is done no longer says where it ran: the host's engine first, then
// the one where this story runs.
async function lastReply(
  context: StoryContext,
  story: HostStory,
  location: ReturnType<typeof storyLocation>,
) {
  const session = story.engineSessionId;
  if (!session) return undefined;
  for (const where of new Set(["host", location] as const)) {
    const [status] = await context
      .call("status", { sessions: [session], location: where })
      .catch(() => []);
    if (status?.lastReply?.trim()) return status.lastReply;
  }
  return undefined;
}

// `git diff --name-status` of the merge, in the new worktree (which starts
// from a branch that has it).
async function changedFiles(
  context: StoryContext,
  worktree: string,
  baseCommit: string | undefined,
  mergeCommit: string,
) {
  const range = baseCommit
    ? `${baseCommit}..${mergeCommit}`
    : `${mergeCommit}^..${mergeCommit}`;
  const output = await context.desktop
    .git?.({
      cwd: worktree,
      args: ["diff", "--name-status", "--no-renames", range],
    })
    .catch(() => undefined);
  return output
    ?.split("\n")
    .map((line) => line.trim().replace(/\s+/u, " "))
    .filter(Boolean);
}

function text(value: unknown) {
  return typeof value === "string" && value ? value : undefined;
}

// The story's session when it can go on: one the engine where the story now
// runs has, with turns.
async function reusableSession(
  context: StoryContext,
  story: HostStory,
  location: ReturnType<typeof storyLocation>,
) {
  const existing = story.engineSessionId;
  if (!existing) return undefined;
  const [status] = await context.call("status", {
    sessions: [existing],
    location,
  });
  if (status?.exists && status.turns > 0) return existing;
  if (status?.exists) {
    await context
      .call("deleteSession", { session: existing, location })
      .catch(() => undefined);
    await context.sessionDropped(existing);
  }
  return undefined;
}

function required<Input, Output>(
  service: ((input: Input) => Promise<Output>) | undefined,
) {
  if (!service)
    throw new Error("The desktop cannot run development stories here.");
  return service;
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
