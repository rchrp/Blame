// The story service's calls and events (docs/engine-in-the-app.md,
// "Development stories"). Types only: the main process and the renderer
// import this file through `engine/protocol.ts`, and neither may load the
// engine host's code.

import type { CompactionMode, TurnOutcome } from "@blame/engine-client";
import type { AgentPersonalization } from "../personalization.js";
import type { ApproveAndMergeResult } from "../types.js";
import type { EngineModelChoice } from "./protocol.js";

/** A project opened on this computer: its id in the account and its folder. */
export type StoryProject = { id: string; path: string };

/** Where a story runs (`UserStory.runMode`). */
export type StoryRunMode =
  "local-container" | "vercel-compose" | "direct" | "host";

/** A model with what the picker knows of its context, when it does. */
export type StoryModel = EngineModelChoice & {
  /** The most input it takes, through any provider: a limit's ceiling. */
  maxInputTokens?: number;
  /** The input this provider takes: where a story compacts at the latest. */
  contextWindow?: number;
  /**
   * It costs nothing per token (served on this computer, or listed free):
   * smart compaction has nothing to save, so it compacts near its window.
   */
  free?: boolean;
};

/**
 * What only a window knows and a story's start needs: the person's settings
 * kept on this device, and the Blame Runtime as the window sees it. Each
 * window sends them when they change; the host keeps the latest.
 */
export type StoryPreferences = {
  /** The account's agent model, as the model picker resolves it. */
  agentModel?: StoryModel;
  personalization?: Partial<AgentPersonalization>;
  /** Where a story with no choice of its own runs. */
  runMode: StoryRunMode;
  /** Cloud Sandbox needs Premium. */
  premium: boolean;
  /** The context cap picked for a story, by story id. */
  contextLimits?: Record<string, number>;
  /** The Blame Runtime's phase (`RuntimePhase` in the app). */
  runtimePhase: string;
  /** Projects whose preview environment this window is preparing now. */
  initializingProjects?: string[];
};

/** A story's agent model asked for by its creator (`UserStory.requestedModel`). */
export type StoryRequestedModel = {
  providerId: string;
  modelId: string;
  credentialLabel?: string;
  reasoningEffort?: string;
};

/** A story another one starts after, as the board names it. */
export type StoryDependency = {
  id: string;
  /** Absent when the story no longer exists. */
  storyNumber?: number;
  title?: string;
  status?: string;
};

/** Why a queued story does not start now. */
export type StoryWaitReason =
  /** Stories it starts after are not done yet. */
  | { kind: "dependencies"; storyIds: string[]; stories: StoryDependency[] }
  /** A story it starts after was discarded or deleted: it never starts. */
  | {
      kind: "dependency-dropped";
      storyIds: string[];
      stories: StoryDependency[];
    }
  /**
   * The project's folder is not known on this computer, or the story's
   * server has no copy of the project and no app that has it open.
   */
  | { kind: "no-project" }
  | { kind: "no-model" }
  | { kind: "signed-out" }
  /** The project's preview environment is being prepared. */
  | { kind: "initialization" }
  /** The Blame Runtime is starting, checking or updating. */
  | { kind: "runtime"; phase: string }
  /** The Blame Runtime must be installed or repaired. */
  | { kind: "needs-runtime"; phase: string }
  | { kind: "cloud-without-premium" }
  /** Its cloud sandbox is being made or woken (said by the app, not a host). */
  | { kind: "cloud-sandbox" }
  | {
      kind: "host-dependencies";
      /** The desktop's `HostDependencyReport`. */
      report: unknown;
      runtimeProfile: "local-container" | "vercel-compose";
      workspaceMode: "local-container" | "cloud-mirror" | "direct" | "host";
    }
  /** Git has no name and email to commit with. */
  | { kind: "git-identity" }
  /** Another story works on this computer itself: one at a time. */
  | { kind: "host-busy" }
  /** The start failed; it is tried again. */
  | { kind: "error"; message: string }
  /**
   * Held by its epic (docs/orchestrator.md): the epic is paused or over,
   * its budget is spent, its conversation runs on another computer, its
   * story would run Direct (no working preview environment), or the epic
   * is not read yet.
   */
  | { kind: "epic"; epicId: string; hold: StoryEpicHold };

export type StoryEpicHold =
  | "paused"
  | "budget"
  | "elsewhere"
  | "direct"
  /** The epic's branch is gone after stories were merged into it. */
  | "branch"
  | "unknown";

export type StoryWaiting = {
  storyId: string;
  projectId: string;
  title: string;
  reason: StoryWaitReason;
};

/**
 * What a story's start is doing, the same wherever it runs: getting its
 * machine ready (a cloud sandbox made or woken, a server reached, the Blame
 * Runtime started), its workspace (its worktree made, or its project sent
 * there), then its agent, until its first model request.
 */
export type StoryStartStep = "machine" | "workspace" | "agent";

/** What the queue does now, for the board. */
export type StoryQueueState = {
  waiting: StoryWaiting[];
  /** Stories being started now. */
  starting: string[];
  /** What each start does now, by story id; an older host does not say. */
  steps?: Record<string, StoryStartStep>;
  /** Local Container stories whose agent works (the runtime waits for them to update). */
  localRunning: number;
};

/** A message to a story's agent, as the composer has it. */
export type StoryMessageInput = {
  text: string;
  codeSelectionAttachments?: unknown[] | null;
  fileAttachments?: unknown[] | null;
};

/** What the person picked for a turn they start (a message, a resume). */
export type StoryTurnChoice = {
  /** The composer's model for this story; else its last model, else the account's. */
  model?: StoryModel;
  maxContextTokens?: number;
  compaction?: CompactionMode;
  personalization?: Partial<AgentPersonalization>;
  /** Ultra mode is on for the message. */
  ultra?: boolean;
};

/** What Approve & Merge leaves for the window to do and say. */
export type StoryMergeOutcome = {
  /** The story as the API keeps it now. */
  story: unknown;
  merge: ApproveAndMergeResult;
  repositoryRoot: string;
  /** The merged story's own repair of the preview environment, if it made one. */
  previewRepairCandidate?: unknown;
};

export type EngineStoryMethods = {
  /** The projects on this computer and the person's settings (`StoryPreferences`). */
  storySync: {
    input: {
      /** The window that says so: what every window knows counts. */
      window: string;
      projects: StoryProject[];
      preferences: StoryPreferences;
    };
    result: null;
  };
  /** A window closed (main's call): its projects stop starting stories unless another lists them. */
  storyWindowClosed: { input: { window: string }; result: null };
  /** Reads a project's stories again (one the window changed), then looks at the queue. */
  storyRefresh: { input: { projectId?: string }; result: null };
  /** Looks at a waiting story again now (a dependency was installed, Git got a name). */
  storyRetry: { input: { storyId?: string }; result: null };
  storyQueueState: { input: undefined; result: StoryQueueState };
  /** Send to Dev Agent: the story joins the queue. */
  storyEnqueue: { input: { storyId: string }; result: unknown };
  /** A message to the story's agent; a paused or reviewed story resumes. */
  storySend: {
    input: {
      storyId: string;
      message: StoryMessageInput;
      /** While the agent works: into the running turn now. */
      steer?: boolean;
      turn?: StoryTurnChoice;
      /** Who wrote it, when not the person (an epic's orchestrator on another computer). */
      origin?: "orchestrator" | "blame";
    };
    result: unknown;
  };
  /**
   * A Git command that only reads, in the worktree of a story this computer
   * runs: an orchestrator on another computer reads its work so.
   */
  storyGit: { input: { storyId: string; args: string[] }; result: string };
  /** Stops the running turn; the story waits, paused, where it was. */
  storyPause: { input: { storyId: string }; result: unknown };
  /** A paused agent picks its conversation back up. */
  storyResume: {
    input: { storyId: string; turn?: StoryTurnChoice };
    result: unknown;
  };
  /** Undoes a message to the agent and what followed, with its files. */
  storyRewind: {
    input: { storyId: string; to: number; restoreWorkspace: boolean };
    result: { finished: number };
  };
  /** Approve & Merge: the story's work into its target branch, then its cleanup. */
  storyApprove: {
    input: { storyId: string; push?: boolean; model: EngineModelChoice };
    result: StoryMergeOutcome;
  };
  /**
   * Done without a merge here: committed in the project folder, merged on
   * GitHub, or nothing to merge. Its agent, runtime and worktree go.
   */
  storyComplete: {
    input: {
      storyId: string;
      baseCommit?: string | null;
      mergeCommit?: string | null;
      mergedAt?: string | null;
    };
    result: unknown;
  };
  /** Back to the backlog: its agent stopped, its runtime and worktree gone. */
  storyToBacklog: { input: { storyId: string }; result: unknown };
  /** Discarded: its agent stopped; its runtime and worktree go meanwhile. */
  storyDiscard: { input: { storyId: string; reason: string }; result: unknown };
  /** Deleted for good, with its agent, runtime and worktree. */
  storyDelete: { input: { storyId: string }; result: null };
  /** What a git flow of a window (Open PR, a Direct commit) says went wrong; null clears it. */
  storyError: {
    input: { storyId: string; error: string | null };
    result: unknown;
  };
};

/** What the host tells the windows about stories. */
export type StoryHostEvent =
  /** The API now keeps this story so (its payload, as the API sends it). */
  | {
      type: "story";
      projectId: string;
      storyId: string;
      story: unknown;
      /** It started: its preview gets ready (`environment`: the saved preview environment). */
      started?: { environment: unknown };
      /** It runs Direct: the project has no working preview environment. */
      directFallback?: boolean;
    }
  | { type: "story-removed"; projectId: string; storyId: string }
  /** What a story ran (its worktree, previews) is being removed; `error` when that failed. */
  | {
      type: "story-cleanup";
      projectId: string;
      storyId: string;
      /** Where the story ran (a Cloud Preview's window state goes too). */
      workspaceMode?:
        "direct" | "local-container" | "cloud-mirror" | "host" | null;
      cleaning: boolean;
      error?: string;
    }
  | { type: "story-queue"; queue: StoryQueueState };

/** What a Blame server says of its machine, for an orchestrator placing work. */
export type StoryServerMachine = {
  os: string;
  arch: string;
  cpu?: string;
  memoryGb?: number;
  /** Its NVIDIA GPUs (`nvidia-smi`); empty when it has none or no driver. */
  gpus: Array<{ name: string; memoryMb?: number }>;
};

/** One of the person's Blame servers, as the app knows it now. */
export type StoryServerSummary = {
  /** `server:<id>`: what a story placed there names. */
  runnerId: string;
  name: string;
  state: "connecting" | "connected" | "unreachable";
  reason?: string;
  /** Absent from a server of before that does not say. */
  machine?: StoryServerMachine;
};

/** One turn of a story's agent ended (for the host's own listeners). */
export type StoryTurnEnded = {
  storyId: string;
  projectId: string;
  session: string;
  /** The turn's id in the session: each ended turn is told once. */
  turn: string;
  /** The story as the API keeps it once the turn's outcome is applied. */
  story: unknown;
  outcome?: TurnOutcome;
  /** What the agent reported: its finish_task summary, or its last text. */
  lastReply?: string;
  /** Whether the turn changed the files, when the engine compared them. */
  filesChanged?: boolean;
  /** What the story's session spent up to then (micro-USD), and its unpriced requests. */
  spentMicroUsd?: number;
  unpricedRequests?: number;
};
