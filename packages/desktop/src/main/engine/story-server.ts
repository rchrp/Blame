// One Blame server a story can run on, as the app reaches it: the person's
// own by SSH, or a Cloud Sandbox story's by WebSocket; its link, its engine
// host's events and what it said of itself.

import type {
  EngineHostMethod,
  StoryServerMachine,
  StoryStartStep,
} from "@blame/agent-runtime/engine-protocol";
import { BlameServerClient } from "../../server/server-client.ts";
import {
  sshDial,
  SshForwards,
  type ServerDial,
  type SshTarget,
} from "../../server/server-dial.ts";
import { EngineHostRouter } from "./engine-host-router.ts";
import type { StoryServerEntry } from "./story-server-entries.ts";

export type StoryServerState = "connecting" | "connected" | "unreachable";

/** A server, as the windows show it. */
export type StoryServerView = {
  /** `server:<id>`, what a story placed there names; null before it first answered. */
  runnerId: string | null;
  host: string;
  name: string;
  state: StoryServerState;
  reason?: string;
  version?: string;
};

export type ServerInfo = {
  id: string;
  projectsDirectory: string;
  version: string;
  /** A Cloud Sandbox's: the path its story's agent works in. */
  workspace?: string;
  /** Its system and hardware; a server of before does not say. */
  machine?: StoryServerMachine;
};

export class StoryServer {
  readonly entry: StoryServerEntry;
  readonly target: SshTarget;
  readonly forwards: SshForwards;
  readonly router = new EngineHostRouter();
  readonly client: BlameServerClient;
  info: ServerInfo | undefined;
  state: StoryServerState = "connecting";
  reason: string | undefined;
  /**
   * A Cloud Sandbox's: what its start does, why its last try to wake failed
   * and what that try was made with, and what its card was told.
   */
  step: StoryStartStep | undefined;
  failure: string | undefined;
  triedWith = "";
  told = "";
  /** Its own host told its queue since it connected: what it says stands. */
  heard = false;

  constructor(
    entry: StoryServerEntry,
    options: {
      clientVersion: string;
      onEvent(channel: string, payload: unknown): void;
      onRequest(method: string, input: unknown, signal: AbortSignal): unknown;
      onState(connected: boolean, why: string | undefined): void;
      onFailed(error: Error): void;
      dial?: ServerDial;
    },
  ) {
    this.entry = entry;
    this.target = {
      host: entry.host,
      controlPath: "/tmp/bssh-%C",
      configFile: entry.sshConfig,
      command: entry.command,
    };
    this.forwards = new SshForwards(this.target);
    this.client = new BlameServerClient({
      dial: options.dial ?? sshDial(this.target),
      client: { name: "Blame desktop", version: options.clientVersion },
      onEvent: options.onEvent,
      onRequest: (method, input, signal) =>
        options.onRequest(method, input, signal) as never,
      onFailed: options.onFailed,
      // A call to a sleeping cloud sandbox waits for it to wake.
      ...(entry.cloud ? { callWaitMs: 180_000 } : {}),
      onState: (state) => {
        if (state === "connecting") return;
        // A new master connection: forwards are opened again on demand.
        this.forwards.reset();
        options.onState(state === "connected", undefined);
      },
    });
  }

  get runnerId() {
    if (this.entry.cloud) return `cloud:${this.entry.cloud.storyId}`;
    const id = this.info?.id ?? this.entry.id;
    return id ? `server:${id}` : undefined;
  }

  view(): StoryServerView {
    return {
      runnerId: this.runnerId ?? null,
      host: this.entry.host,
      name: this.entry.name || this.entry.host,
      state: this.state,
      ...(this.reason ? { reason: this.reason } : {}),
      ...(this.info?.version ? { version: this.info.version } : {}),
    };
  }

  /** Its link: opened on first use for a Cloud Sandbox, at once otherwise. */
  started = false;
  start() {
    if (this.started) return;
    this.started = true;
    this.client.start();
  }

  call(method: EngineHostMethod, input: unknown) {
    this.start();
    return this.client.request<unknown>("engine.call", { method, input });
  }

  request<Result>(method: string, input: unknown, signal?: AbortSignal) {
    this.start();
    return this.client.request<Result>(method, input, signal);
  }
}
