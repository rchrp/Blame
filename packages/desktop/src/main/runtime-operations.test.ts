import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  RuntimeOperationCancelledError,
  RuntimeOperations,
  type RuntimeOperationEvent,
  type RuntimeOperationKind,
} from "./runtime-operations.ts";

type Report = { status: string };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, reject, resolve };
}

async function setup(input: { journal?: string; pid?: number } = {}) {
  const root = await mkdtemp(join(tmpdir(), "blame-runtime-operations-"));
  const journalPath = join(root, "runtime-operation.json");
  if (input.journal) await writeFile(journalPath, input.journal);
  const events: RuntimeOperationEvent[] = [];
  const calls: RuntimeOperationKind[] = [];
  let pending = deferred<Report>();
  let lastSignal: AbortSignal | undefined;
  const operations = new RuntimeOperations<Report>({
    journalPath,
    pid: input.pid ?? 200,
    notify: (event) => events.push(event),
    run: (operation, onProgress, signal) => {
      calls.push(operation);
      lastSignal = signal;
      onProgress({ phase: "downloading", percent: 10 });
      signal.addEventListener("abort", () =>
        pending.reject(new Error("killed")),
      );
      return pending.promise;
    },
    succeeded: (report) => report.status === "ready",
    failure: (report) => `still ${report.status}`,
  });
  return {
    calls,
    events,
    journal: () => readFile(journalPath, "utf8").then(JSON.parse, () => undefined),
    finish: (report: Report) => pending.resolve(report),
    fail: (error: Error) => pending.reject(error),
    next: () => (pending = deferred<Report>()),
    operations,
    root,
    signal: () => lastSignal,
  };
}

test("a second request while an install runs joins it: one install, never two", async () => {
  const t = await setup();
  try {
    const first = t.operations.run("install");
    const second = t.operations.run("repair");
    assert.deepEqual(t.calls, ["install"]);
    assert.deepEqual(t.operations.state().running?.operation, "install");
    t.finish({ status: "ready" });
    assert.deepEqual(await Promise.all([first, second]), [
      { status: "ready" },
      { status: "ready" },
    ]);
    assert.equal(t.operations.state().running, undefined);
    assert.equal(await t.journal(), undefined);
    assert.deepEqual(t.events.at(-1), { operation: "install", state: "succeeded" });
  } finally {
    await rm(t.root, { recursive: true, force: true });
  }
});

test("while it runs the journal says so; a failure is journaled and reported, not retried", async () => {
  const t = await setup();
  try {
    const run = t.operations.run("install");
    assert.deepEqual(await t.journal(), { operation: "install", pid: 200, state: "running" });
    t.finish({ status: "missing" });
    await run;
    assert.deepEqual(await t.journal(), {
      error: "still missing",
      operation: "install",
      pid: 200,
      state: "failed",
    });
    assert.deepEqual(t.operations.state().last, {
      error: "still missing",
      operation: "install",
      outcome: "failed",
    });
    assert.deepEqual(t.events.at(-1), {
      error: "still missing",
      operation: "install",
      state: "failed",
    });
    assert.deepEqual(t.calls, ["install"]);
  } finally {
    await rm(t.root, { recursive: true, force: true });
  }
});

test("a thrown failure keeps its message", async () => {
  const t = await setup();
  try {
    const run = t.operations.run("repair");
    t.fail(new Error("No space left on device"));
    await assert.rejects(run, /No space left/);
    assert.equal(t.operations.state().last?.error, "No space left on device");
  } finally {
    await rm(t.root, { recursive: true, force: true });
  }
});

test("the next launch finds an install the app quit under as interrupted", async () => {
  const t = await setup();
  try {
    const run = t.operations.run("install");
    t.operations.interrupt();
    await assert.rejects(run);
    assert.equal(t.signal()?.aborted, true);
    // Quitting leaves the journal: it is how the next launch knows.
    assert.equal((await t.journal())?.state, "running");
    const next = new RuntimeOperations<Report>({
      journalPath: join(t.root, "runtime-operation.json"),
      pid: 300,
      notify: () => undefined,
      run: async () => ({ status: "ready" }),
      succeeded: () => true,
      failure: () => "",
    });
    assert.deepEqual(next.state().last, { operation: "install", outcome: "interrupted" });
    // A check that finds it ready after all closes the matter.
    next.settled();
    assert.equal(next.state().last, undefined);
    assert.equal(await t.journal(), undefined);
  } finally {
    await rm(t.root, { recursive: true, force: true });
  }
});

test("a journal this process wrote is not an interruption", async () => {
  const t = await setup({
    journal: JSON.stringify({ operation: "install", pid: 200, state: "running" }),
  });
  try {
    assert.equal(t.operations.state().last, undefined);
  } finally {
    await rm(t.root, { recursive: true, force: true });
  }
});

test("a failure from the last launch is remembered, so no window retries it alone", async () => {
  const t = await setup({
    journal: JSON.stringify({ error: "offline", operation: "install", pid: 1, state: "failed" }),
  });
  try {
    assert.deepEqual(t.operations.state().last, {
      error: "offline",
      operation: "install",
      outcome: "failed",
    });
  } finally {
    await rm(t.root, { recursive: true, force: true });
  }
});

test("a broken journal is ignored", async () => {
  const t = await setup({ journal: "{not json" });
  try {
    assert.deepEqual(t.operations.state(), {});
  } finally {
    await rm(t.root, { recursive: true, force: true });
  }
});

test("only a first install can be cancelled; a repair runs to its end", async () => {
  const t = await setup();
  try {
    const repair = t.operations.run("repair");
    assert.equal(t.operations.cancel(), false);
    assert.equal(t.signal()?.aborted, false);
    t.finish({ status: "ready" });
    await repair;
    t.next();
    const install = t.operations.run("install");
    assert.equal(t.operations.cancel(), true);
    await assert.rejects(install, RuntimeOperationCancelledError);
    assert.equal(t.signal()?.aborted, true);
    assert.equal(await t.journal(), undefined);
    assert.equal(t.operations.state().last, undefined);
    assert.deepEqual(t.events.at(-1), { operation: "install", state: "cancelled" });
  } finally {
    await rm(t.root, { recursive: true, force: true });
  }
});

test("a start is never journaled: there is nothing to resume", async () => {
  const t = await setup();
  try {
    const start = t.operations.run("start");
    assert.equal(await t.journal(), undefined);
    t.fail(new Error("vz failed"));
    await assert.rejects(start);
    assert.equal(await t.journal(), undefined);
  } finally {
    await rm(t.root, { recursive: true, force: true });
  }
});
