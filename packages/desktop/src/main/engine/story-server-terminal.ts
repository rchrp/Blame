// What the story servers keep beside their routing: a Cloud Sandbox
// story's terminals, which the app's terminal panel uses as it uses a local
// pseudo-terminal (its input, output and end go through the sandbox's
// server, server-terminals.ts), the queue the windows see, and a status
// split across machines.

import type { IPty } from "node-pty";
import type { EngineHostEvent } from "@blame/agent-runtime/engine-protocol";

type QueueState = Extract<EngineHostEvent, { type: "story-queue" }>["queue"];

type TerminalServer = {
  request<Result>(method: string, input: unknown): Promise<Result>;
};

type Listeners = {
  data: Set<(data: string) => void>;
  exit: Set<(event: { exitCode: number; signal?: number }) => void>;
  // What came before the panel listened (the shell's first prompt).
  early: string[];
  ended?: number;
};

export class ServerTerminalHub {
  private readonly terminals = new Map<string, Listeners>();

  /** A `terminal` event of a server: to its terminal's listeners. */
  event(payload: unknown) {
    const { id, kind, data } = (payload ?? {}) as {
      id?: unknown;
      kind?: unknown;
      data?: unknown;
    };
    const terminal = this.terminals.get(String(id));
    if (!terminal) return;
    if (kind === "stdout" && typeof data === "string") {
      if (!terminal.data.size) terminal.early.push(data);
      for (const listener of terminal.data) listener(data);
    }
    if (kind === "exit") {
      const exitCode = Number(data) || 0;
      terminal.ended = exitCode;
      for (const listener of terminal.exit) listener({ exitCode });
      this.terminals.delete(String(id));
    }
  }

  /** A shell in the story's folder there, as the panel's pseudo-terminal. */
  async open(server: TerminalServer, cwd: string): Promise<IPty> {
    const { id } = await server.request<{ id: string }>("terminal.start", {
      cwd,
      cols: 120,
      rows: 32,
    });
    const terminal: Listeners = { data: new Set(), exit: new Set(), early: [] };
    this.terminals.set(id, terminal);
    const call = (method: string, input: unknown) =>
      void server.request(method, input).catch(() => undefined);
    const pty = {
      pid: 0,
      cols: 120,
      rows: 32,
      process: "cloud sandbox",
      handleFlowControl: false,
      write: (data: string) => call("terminal.write", { id, data }),
      // The sandbox's shell keeps the size it started with.
      resize: () => undefined,
      clear: () => undefined,
      pause: () => undefined,
      resume: () => undefined,
      kill: () => {
        call("terminal.stop", { id });
        this.terminals.delete(id);
      },
      onData: (listener: (data: string) => void) => {
        for (const data of terminal.early.splice(0)) listener(data);
        terminal.data.add(listener);
        return { dispose: () => terminal.data.delete(listener) };
      },
      onExit: (
        listener: (event: { exitCode: number; signal?: number }) => void,
      ) => {
        if (terminal.ended !== undefined)
          listener({ exitCode: terminal.ended });
        terminal.exit.add(listener);
        return { dispose: () => terminal.exit.delete(listener) };
      },
    };
    return pty as unknown as IPty;
  }
}

/** The queue the windows see: this computer's first, then each server's. */
export function mergeQueues(
  queues: Map<string, QueueState>,
  source: string,
  queue: QueueState,
): QueueState {
  queues.set(source, queue);
  const local = queues.get("local");
  const all = [
    ...(local ? [local] : []),
    ...[...queues].flatMap(([key, state]) => (key === "local" ? [] : [state])),
  ];
  // A host of an older version does not say its starts' steps.
  const steps = all.flatMap((state) => (state.steps ? [state.steps] : []));
  return {
    waiting: all.flatMap((state) => state.waiting),
    starting: all.flatMap((state) => state.starting),
    ...(steps.length ? { steps: Object.assign({}, ...steps) } : {}),
    localRunning: local?.localRunning ?? queue.localRunning,
  };
}

/**
 * A status of several sessions: each machine answers for its own, in the
 * order asked.
 */
export async function splitStatus<Owner>(
  input: { sessions: string[] },
  ownerOf: (session: string) => Owner | undefined,
  ask: (
    owner: Owner | undefined,
    part: { sessions: string[] },
  ) => Promise<unknown>,
) {
  const groups = new Map<Owner | undefined, string[]>();
  for (const session of input.sessions) {
    const owner = ownerOf(session);
    groups.set(owner, [...(groups.get(owner) ?? []), session]);
  }
  const answers = new Map<string, unknown>();
  await Promise.all(
    [...groups].map(async ([owner, sessions]) => {
      const statuses = (await ask(owner, { ...input, sessions })) as
        Array<{ session: string }> | undefined;
      for (const status of statuses ?? []) answers.set(status.session, status);
    }),
  );
  return input.sessions.flatMap((session) =>
    answers.has(session) ? [answers.get(session)] : [],
  );
}
