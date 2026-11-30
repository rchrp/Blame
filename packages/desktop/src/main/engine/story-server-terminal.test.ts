import assert from "node:assert/strict";
import test from "node:test";
import { mergeQueues, ServerTerminalHub } from "./story-server-terminal.ts";

test("a Cloud Sandbox terminal reads as a pseudo-terminal: its first output kept, its input sent, its end told", async () => {
  const hub = new ServerTerminalHub();
  const calls: Array<[string, unknown]> = [];
  const server = {
    request: async <Result>(method: string, input: unknown) => {
      calls.push([method, input]);
      return (method === "terminal.start" ? { id: "t1" } : true) as Result;
    },
  };
  const pty = await hub.open(server, "/var/lib/blame-agent/stories/s1");
  hub.event({ id: "t1", kind: "stdout", data: "$ " });
  const seen: string[] = [];
  pty.onData((data) => seen.push(data));
  hub.event({ id: "t1", kind: "stdout", data: "hi\n" });
  hub.event({ id: "other", kind: "stdout", data: "not mine" });
  assert.deepEqual(seen, ["$ ", "hi\n"]);
  pty.write("ls\r");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, [
    [
      "terminal.start",
      { cwd: "/var/lib/blame-agent/stories/s1", cols: 120, rows: 32 },
    ],
    ["terminal.write", { id: "t1", data: "ls\r" }],
  ]);
  const ends: number[] = [];
  pty.onExit(({ exitCode }) => ends.push(exitCode));
  hub.event({ id: "t1", kind: "exit", data: "2" });
  assert.deepEqual(ends, [2]);
});

test("the windows' queue is this computer's first, then each server's", () => {
  const queues = new Map();
  const queue = (name: string) => ({
    waiting: [{ storyId: name }],
    starting: [],
    localRunning: name === "local" ? 1 : 0,
  });
  mergeQueues(queues, "server:a", queue("a") as never);
  const merged = mergeQueues(queues, "local", queue("local") as never);
  assert.deepEqual(
    merged.waiting.map((item: { storyId: string }) => item.storyId),
    ["local", "a"],
  );
  assert.equal(merged.localRunning, 1);
  // No host says its starts' steps.
  assert.equal("steps" in merged, false);
});

test("the windows' queue has every host's steps, with one of an older version among them", () => {
  const queues = new Map();
  const queue = (storyId: string, step?: string) =>
    ({
      waiting: [],
      starting: [storyId],
      ...(step ? { steps: { [storyId]: step } } : {}),
      localRunning: 0,
    }) as never;
  mergeQueues(queues, "server:old", queue("old"));
  mergeQueues(queues, "cloud:story", queue("story", "machine"));
  const merged = mergeQueues(queues, "local", queue("here", "agent"));
  assert.deepEqual(merged.starting, ["here", "old", "story"]);
  assert.deepEqual(merged.steps, { here: "agent", story: "machine" });
  // A start that is over goes with its host's next queue.
  const next = mergeQueues(queues, "cloud:story", {
    waiting: [],
    starting: [],
    steps: {},
    localRunning: 0,
  });
  assert.deepEqual(next.steps, { here: "agent" });
});
