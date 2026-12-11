// The orchestrator's contract with the windows (docs/orchestrator.md): the
// settings a window sends with each message, the epic as the host reads it,
// the state and spend the screen shows, each tool's input, and the host's
// wake message. Types and pure helpers only: the main process and the
// renderer import this file through `engine/protocol.ts`.

import type {
  CompactionMode,
  TurnOutcome,
  UserBlock,
} from "@blame/engine-client";
import type { AgentPersonalization } from "../personalization.js";
import type { ModelIntent, ModelKey, ModelRange } from "./model-intent.js";
import type { EngineModelChoice, EngineWorkspace } from "./protocol.js";

export type { ModelIntent } from "./model-intent.js";

export type EpicStatus = "active" | "paused" | "completed" | "discarded";

/** The epic's settings, as the screen writes them (`epic.settings`). */
export type EpicSettings = {
  /** The model the orchestrator runs on; the account's agent model without it. */
  orchestratorModel?: EngineModelChoice;
  /** The slice of the smart ranking stories may use, 0 (cheapest) to 1. */
  modelRange?: ModelRange;
  /** The providers stories may use; empty or absent: every connected one. */
  providers?: string[];
  /** The models the person hid in the model selector. */
  hiddenModels?: ModelKey[];
  /** What the epic may spend, stories and orchestrator together. */
  budgetMicroUsd?: number;
  /** Starting stories and approving a merge wait for the person's Allow. */
  askBeforeLaunch?: boolean;
  /** The pull request the person opened for the epic's branch (written by the host). */
  pullRequestUrl?: string;
};

/** An epic as the API keeps it (`/projects/epics`). */
export type Epic = {
  id: string;
  projectId: string;
  title: string;
  goal: string | null;
  status: EpicStatus;
  branch: string | null;
  targetBranch: string | null;
  engineSessionId: string | null;
  settings: EpicSettings;
  mergedAt: string | null;
  mergeCommit: string | null;
};

/**
 * The person's review of a finished epic (docs/orchestrator.md, "The
 * review"): `merge` merges the epic's branch into its target, `pull-request`
 * pushes the branch and opens (or finds) its GitHub pull request.
 */
export type EpicReviewInput = {
  epicId: string;
  action: "merge" | "pull-request";
  /** Only true also pushes the target branch after a merge. */
  push?: boolean;
};

export type EpicReviewResult =
  | {
      action: "merge";
      epic: Epic;
      targetBranch: string;
      mergeCommit: string;
      push: { status: "pushed" | "no-upstream" | "skipped" };
    }
  | { action: "pull-request"; epic: Epic; url: string; created: boolean };

/**
 * What a window sends with each message to an epic's conversation (purpose
 * `orchestrator`). The host reads the epic and its settings itself.
 */
export type OrchestratorSettings = {
  /** The project folder, read only. */
  workspace: EngineWorkspace;
  projectId: string;
  epicId: string;
  /**
   * The orchestrator's model as the window shows it: the epic's
   * `orchestratorModel`, else the account's agent model. The epic's own
   * setting wins when it has one.
   */
  model: EngineModelChoice;
  maxContextTokens?: number;
  compaction?: CompactionMode;
  personalization?: Partial<AgentPersonalization>;
};

/**
 * Where the epic's conversation stands, from its records:
 * - `idle`: no turn yet;
 * - `working`: a turn runs (or a message waits behind one);
 * - `waiting`: it ended with `end_turn` `wait` and sleeps until woken;
 * - `replied`: it ended with `reply`: its message is the answer, the turn is
 *   the person's;
 * - `asking`: it ended with `ask` and waits for the person's answer to its card;
 * - `finished`: it ended with `finish`, the epic waits for the person's review;
 * - `stopped`: the person stopped its turn;
 * - `failed`: its turn failed, hit a limit or never ended through `end_turn`.
 */
export type OrchestratorConversationState =
  | "idle"
  | "working"
  | "waiting"
  | "replied"
  | "asking"
  | "finished"
  | "stopped"
  | "failed";

/** One story's spend, from its session's records (micro-USD). */
export type EpicStorySpend = {
  storyId: string;
  microUsd: number;
  /** Requests the catalog had no price for: the amount is a floor. */
  unpricedRequests: number;
};

/** What the epic spent: its stories and its orchestrator, from their records. */
export type EpicSpend = {
  orchestratorMicroUsd: number;
  storiesMicroUsd: number;
  totalMicroUsd: number;
  /** Absent without a budget. */
  budgetMicroUsd?: number;
  remainingMicroUsd?: number;
  /** The budget is spent: no story starts and no message goes to one. */
  spent: boolean;
  unpricedRequests: number;
  stories: EpicStorySpend[];
};

/** What the screen shows of an epic besides its stories (`epicState`, `epic` events). */
export type EpicState = {
  epicId: string;
  /** The epic's conversation; absent before it is created. */
  session?: string;
  conversation: OrchestratorConversationState;
  /**
   * While `working`: calls of its turn that wait for the person to allow
   * or deny them (a host story, a launch the epic asks before). Nothing in
   * the conversation moves until they decide.
   */
  approvals?: number;
  /**
   * One sentence, the first of `problems` (kept for the screens that read
   * it): why the kept file cannot be read, else why it is `failed`, else
   * why a wake could not be sent, else that the epic's branch is gone.
   */
  error?: string;
  /** Every problem of the epic's own the person must act on, in that order. */
  problems?: EpicProblem[];
  /** The question of an `ask`, with its options. */
  question?: { text: string; options: string[] };
  /** The summary of a `finish`. */
  summary?: string;
  /** Story turns that ended and that the orchestrator has not heard of yet. */
  unreported: number;
  /** Queued stories only the person can start, and why (the epic needs them). */
  blocked?: EpicBlockedStory[];
  /**
   * While the epic is `paused` in the API: whether the host has stopped
   * everything the pause meant to stop (`paused`), or not yet
   * (`pausing`, with `error` when it could not, or could not look).
   */
  pause?: { phase: "pausing" | "paused"; error?: string };
  spend: EpicSpend;
};

/** A problem of the epic's own, for the person: what kind, and its sentence. */
export type EpicProblem = {
  /**
   * `kept-file`: what this computer keeps of the epic cannot be read;
   * `turn`: the conversation's last turn failed; `wake`: a wake could not
   * be sent; `branch`: the epic's branch is gone after stories were merged
   * into it.
   */
  kind: "kept-file" | "turn" | "wake" | "branch";
  message: string;
};

/** A queued story of the epic that will not start by itself. */
export type EpicBlockedStory = {
  storyId: string;
  /** `US-004`. */
  number: string;
  title: string;
  /** Why, in words (a start that keeps failing gives its error). */
  reason: string;
};

/** The intent a story's model was chosen by. */
export type StoryIntent = ModelIntent;

/** A story `create_stories` creates. */
export type OrchestratorNewStory = {
  /** The orchestrator's own name for it, for `startsAfter` within one call. */
  key: string;
  title: string;
  /** What the agent reads first: the goal, what exists, done, out of scope, when to ask. */
  brief: string;
  /** Keys of this call or ids of the epic's stories it starts after. */
  startsAfter?: string[];
  intent: StoryIntent;
  /** Created in the backlog instead of the queue; `update_story` queues it. */
  hold?: boolean;
  /**
   * Where its agent works: `isolated` (the default), a worktree in Blame
   * Runtime's VM; `host`, a worktree on the person's computer itself, for
   * work that needs its hardware or system (a GPU, macOS or Windows APIs, a
   * device). A host story needs `placementReason` and the person's approval,
   * runs one at a time, and has no managed preview. `server`: all of it on
   * one of the person's Blame servers (`server`, as `epic_board` names it),
   * with the same reason and approval.
   */
  placement?: "isolated" | "host" | "server";
  placementReason?: string;
  /** With `server` placement: the server's name or runner id in `epic_board`. */
  server?: string;
};

/** Each tool's input, as the model sends it and the transcript keeps it. */
export type OrchestratorToolInputs = {
  epic_board: Record<string, never>;
  create_stories: { reason: string; stories: OrchestratorNewStory[] };
  update_story: {
    reason: string;
    storyId: string;
    title?: string;
    brief?: string;
    startsAfter?: string[];
    intent?: StoryIntent;
    /** Queues a story that was held. */
    queue?: boolean;
  };
  story_report: { storyId: string };
  /** The story's changes as a diff; `path` narrows it to a file or folder. */
  story_diff: { storyId: string; path?: string };
  message_story: {
    reason: string;
    storyId: string;
    kind: "answer" | "changes";
    message: string;
    /** Runs this turn on the next model up. */
    escalate?: boolean;
    /** Runs this turn on the next model down (a mechanical follow-up). */
    cheaper?: boolean;
    /**
     * Keeps the message for when the agent's running turn ends, instead of
     * joining that turn now (the default while it works).
     */
    afterTurn?: boolean;
  };
  approve_story: { reason: string; storyId: string };
  reject_story: { reason: string; storyId: string };
  end_turn: {
    action: "wait" | "reply" | "ask" | "finish";
    reason: string;
    /** `ask`: the card's question for the person. */
    question?: string;
    /** `ask`: the answers the card offers. */
    options?: string[];
    /** `finish`: the epic's summary for the person's review. */
    summary?: string;
    /**
     * Screenshots the epic's stories showed with their last reply
     * (`story_report`), shown under the orchestrator's message.
     */
    images?: Array<{ ref: string; caption?: string }>;
  };
};

export type OrchestratorTool = keyof OrchestratorToolInputs;

export const orchestratorToolNames = [
  "epic_board",
  "create_stories",
  "update_story",
  "story_report",
  "story_diff",
  "message_story",
  "approve_story",
  "reject_story",
  "end_turn",
] as const satisfies readonly OrchestratorTool[];

/** The board's counts, by what the person or the orchestrator owes. */
export type EpicBoardCounts = {
  working: number;
  queued: number;
  held: number;
  inReview: number;
  paused: number;
  merged: number;
  rejected: number;
};

/** One story's ended turn, as the wake tells it. */
export type OrchestratorWakeStory = {
  storyId: string;
  /** `US-004`. */
  number: string;
  title: string;
  /** The story's session and the turn in it: each is told once. */
  session: string;
  turn: string;
  outcome: TurnOutcome["status"];
  /**
   * Its finish_task was accepted and a check passed on the final work: the
   * harness verified it.
   */
  verified: boolean;
  /** The checks that still failed when it stopped. */
  failingChecks?: string[];
  /**
   * The turn changed no file: `verified` then only says no check failed,
   * not that any work was done. Absent when it changed files, or when the
   * engine could not compare them.
   */
  unchanged?: true;
  /**
   * Its finish_task was accepted unverified: no check passed on its work
   * (they could not run, or never ran). Why, in the harness's words.
   */
  unverified?: string;
  error?: string;
  /** The story's status once the turn's end was applied. */
  status: string;
  /** The first lines of the agent's reply. */
  reply?: string;
};

/**
 * The host's message to the orchestrator: never the person's. It is one
 * `context` block (no `text` block) whose text is `<orchestrator_wake>`, a
 * JSON line, `</orchestrator_wake>`: `parseOrchestratorWake` reads it back.
 * - `stories`: story turns ended (no story of the epic works any more, or
 *   one ended that another starts after);
 * - `resumed`: Blame stopped while the orchestrator worked (a quit, a
 *   crash): it goes on from the board;
 * - `idle`: it waits, and no story of the epic works or can start any more
 *   with no ended turn to tell (a story deleted from the board).
 */
export type OrchestratorWake = {
  reason: "stories" | "resumed" | "idle";
  /**
   * With `resumed`: what cut its turn. `pause`: the epic's pause, now
   * resumed; `quit`: Blame stopped while it worked (a quit, a crash, the
   * engine stopping); `limit`: the model's plan ran out, and has reset.
   * Absent in a wake written before this was told.
   */
  cut?: "pause" | "quit" | "limit";
  stories: OrchestratorWakeStory[];
  board: EpicBoardCounts;
  /** Queued stories only the person can start, and why. */
  blocked?: EpicBlockedStory[];
  budget?: { spent: boolean; remainingMicroUsd?: number };
};

export const orchestratorWakeTag = "orchestrator_wake";

const wakeOpen = `<${orchestratorWakeTag}>`;
const wakeClose = `</${orchestratorWakeTag}>`;

/** The text of the host's wake message (its one context block). */
export function orchestratorWakeText(wake: OrchestratorWake): string {
  const note =
    wake.reason === "resumed"
      ? wake.cut === "pause"
        ? "The person paused the epic while you were working, and resumed it. Read the board and go on."
        : wake.cut === "limit"
          ? "Your model's plan ran out while you were working, and has reset. Read the board and go on."
          : "Blame stopped while you were working (it quit, or its engine stopped). Read the board and go on."
      : wake.reason === "idle"
        ? "No story of the epic works or will start by itself. Read the board; ask the person for what only they can fix."
        : "Stories you started ended a turn. Call story_report for one's full report.";
  return `${wakeOpen}\n${note}\n${JSON.stringify(wake)}\n${wakeClose}`;
}

/**
 * The wake a user message carries, when it is the host's: exactly one
 * `context` block holding the wake. A message the person wrote always has
 * a text block, so it is never read as one.
 */
export function parseOrchestratorWake(
  blocks: readonly UserBlock[],
): OrchestratorWake | undefined {
  if (blocks.length !== 1) return undefined;
  const [block] = blocks;
  if (block?.type !== "context") return undefined;
  const text = block.text.trim();
  if (!text.startsWith(wakeOpen) || !text.endsWith(wakeClose)) return undefined;
  const line = text
    .slice(wakeOpen.length, -wakeClose.length)
    .trim()
    .split("\n")
    .at(-1);
  try {
    const wake = JSON.parse(line ?? "") as OrchestratorWake;
    return wake && Array.isArray(wake.stories) ? wake : undefined;
  } catch {
    return undefined;
  }
}
