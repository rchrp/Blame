import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type {
  RuntimeOperationEvent,
  RuntimeOperationKind,
  RuntimeOperationState,
  RuntimeProgress,
} from "@blame/app";

// The install, repair or reset of the Blame Runtime under way on this
// computer: one at a time, whichever window (or the server's client) asked.
// A second request while one runs joins it instead of starting another, so
// two windows can never install or repair at once.
//
// A small journal file says an operation is running. If the app quits (or
// crashes) before it ends, the next launch finds the journal and tells the
// windows the operation was interrupted, so they can resume it. A failure
// is journaled too, so no window retries it on its own: retrying is the
// person's call. See docs/runtime-lifecycle.md.

export type { RuntimeOperationEvent, RuntimeOperationKind, RuntimeOperationState };

type Journal = {
  error?: string;
  operation: RuntimeOperationKind;
  pid: number;
  state: "running" | "failed";
};

type Running<T> = {
  controller: AbortController;
  operation: RuntimeOperationKind;
  progress?: RuntimeProgress;
  listeners: Set<(progress: RuntimeProgress) => void>;
  promise: Promise<T>;
  // Set when the person cancelled it, or the app quits under it.
  stoppedBy?: "cancel" | "quit";
};

export class RuntimeOperationCancelledError extends Error {
  constructor() {
    super("The Blame Runtime install was cancelled.");
    this.name = "RuntimeOperationCancelledError";
  }
}

export type RuntimeOperationsInput<T> = {
  // Where the journal lives; without one (a Blame server), nothing survives
  // a restart.
  journalPath?: string;
  notify(event: RuntimeOperationEvent): void;
  pid?: number;
  run(
    operation: RuntimeOperationKind,
    onProgress: (progress: RuntimeProgress) => void,
    signal: AbortSignal,
  ): Promise<T>;
  // Whether a finished operation left the runtime ready.
  succeeded(result: T): boolean;
  failure(result: T): string;
};

export class RuntimeOperations<T> {
  private running?: Running<T>;
  private last?: RuntimeOperationState["last"];
  private readonly input: RuntimeOperationsInput<T>;
  private readonly pid: number;

  constructor(input: RuntimeOperationsInput<T>) {
    this.input = input;
    this.pid = input.pid ?? process.pid;
    const journal = this.readJournal();
    if (journal?.state === "running" && journal.pid !== this.pid)
      this.last = { operation: journal.operation, outcome: "interrupted" };
    else if (journal?.state === "failed")
      this.last = {
        error: journal.error,
        operation: journal.operation,
        outcome: "failed",
      };
  }

  /** What runs now, and how the last operation ended if it did not succeed. */
  state(): RuntimeOperationState {
    return {
      ...(this.running
        ? {
            running: {
              operation: this.running.operation,
              ...(this.running.progress
                ? { progress: this.running.progress }
                : {}),
            },
          }
        : {}),
      ...(this.last ? { last: this.last } : {}),
    };
  }

  /** Runs the operation, or joins the one already running (whatever it is). */
  run(
    operation: RuntimeOperationKind,
    onProgress?: (progress: RuntimeProgress) => void,
  ): Promise<T> {
    const current = this.running;
    if (current) {
      if (onProgress) current.listeners.add(onProgress);
      return current.promise.finally(() => {
        if (onProgress) current.listeners.delete(onProgress);
      });
    }
    const controller = new AbortController();
    const listeners = new Set<(progress: RuntimeProgress) => void>();
    if (onProgress) listeners.add(onProgress);
    const running: Running<T> = {
      controller,
      listeners,
      operation,
      promise: Promise.resolve() as unknown as Promise<T>,
    };
    this.running = running;
    this.last = undefined;
    // A start has nothing to resume: only work that changes the runtime is
    // journaled.
    if (operation !== "start")
      this.writeJournal({ operation, pid: this.pid, state: "running" });
    this.input.notify({ operation, state: "running" });
    running.promise = this.execute(running);
    return running.promise;
  }

  /**
   * Stops a first install the person no longer wants. Only an install can
   * be cancelled: stopping a repair or a reset half way would break a
   * runtime that holds the person's work.
   */
  cancel() {
    const running = this.running;
    if (!running || running.operation !== "install") return false;
    running.stoppedBy = "cancel";
    running.controller.abort();
    return true;
  }

  /** The app quits: stop what runs and leave the journal, so the next launch resumes it. */
  interrupt() {
    const running = this.running;
    if (!running) return;
    running.stoppedBy = "quit";
    running.controller.abort();
  }

  /** A check found the runtime ready: an earlier interruption or failure no longer matters. */
  settled() {
    if (this.running || !this.last) return;
    this.last = undefined;
    this.removeJournal();
  }

  private async execute(running: Running<T>): Promise<T> {
    const { operation } = running;
    const report = (progress: RuntimeProgress) => {
      running.progress = progress;
      for (const listener of running.listeners) listener(progress);
      this.input.notify({ operation, progress, state: "running" });
    };
    try {
      const result = await this.input.run(
        operation,
        report,
        running.controller.signal,
      );
      if (running.stoppedBy) throw new RuntimeOperationCancelledError();
      if (this.input.succeeded(result)) {
        this.removeJournal();
        this.input.notify({ operation, state: "succeeded" });
      } else {
        this.fail(operation, this.input.failure(result));
      }
      return result;
    } catch (error) {
      if (running.stoppedBy === "cancel") {
        this.removeJournal();
        this.input.notify({ operation, state: "cancelled" });
        throw new RuntimeOperationCancelledError();
      }
      if (running.stoppedBy === "quit") throw error;
      this.fail(operation, errorMessage(error));
      throw error;
    } finally {
      if (this.running === running) this.running = undefined;
    }
  }

  private fail(operation: RuntimeOperationKind, error: string) {
    this.last = { error, operation, outcome: "failed" };
    if (operation === "start") this.removeJournal();
    else this.writeJournal({ error, operation, pid: this.pid, state: "failed" });
    this.input.notify({ error, operation, state: "failed" });
  }

  private readJournal(): Journal | undefined {
    if (!this.input.journalPath) return undefined;
    try {
      const value = JSON.parse(
        readFileSync(this.input.journalPath, "utf8"),
      ) as Partial<Journal>;
      if (
        (value.state === "running" || value.state === "failed") &&
        isOperation(value.operation) &&
        typeof value.pid === "number"
      )
        return {
          operation: value.operation,
          pid: value.pid,
          state: value.state,
          ...(typeof value.error === "string" ? { error: value.error } : {}),
        };
    } catch {
      return undefined;
    }
    return undefined;
  }

  private writeJournal(journal: Journal) {
    const path = this.input.journalPath;
    if (!path) return;
    try {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, `${JSON.stringify(journal)}\n`);
    } catch {
      // Without it an interrupted install is found by its status instead.
    }
  }

  private removeJournal() {
    if (!this.input.journalPath) return;
    try {
      rmSync(this.input.journalPath, { force: true });
    } catch {
      // A stale journal only makes the next launch look once more.
    }
  }
}

function isOperation(value: unknown): value is RuntimeOperationKind {
  return (
    value === "install" ||
    value === "start" ||
    value === "update" ||
    value === "repair" ||
    value === "reset"
  );
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
