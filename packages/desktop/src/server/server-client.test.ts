import assert from "node:assert/strict";
import { PassThrough, Duplex } from "node:stream";
import test from "node:test";
import { BlameServerClient } from "./server-client.ts";
import type { ServerDial } from "./server-dial.ts";

// A link that opens, or does not, once `opened` settles; nobody answers it.
function dialOf(opened: () => Promise<void>, dials: number[] = []): ServerDial {
  return () => {
    dials.push(Date.now());
    const stream = Duplex.from({
      readable: new PassThrough(),
      writable: new PassThrough(),
    });
    return {
      stream,
      opened: opened(),
      why: () => "closed",
      gone: Promise.resolve(),
    };
  };
}

test("a link that takes long to open (a cloud sandbox being made) is not dialed twice meanwhile", async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const dials: number[] = [];
  const client = new BlameServerClient({
    dial: dialOf(() => new Promise(() => undefined), dials),
    client: { name: "test", version: "0" },
  }).start();
  try {
    for (let second = 0; second < 60; second += 1) {
      context.mock.timers.tick(1_000);
      await Promise.resolve();
    }
    assert.equal(dials.length, 1);
  } finally {
    client.close();
  }
});

test("a call says why the link did not open, and a client closed at that failure is not dialed again", async () => {
  const dials: number[] = [];
  const failures: string[] = [];
  const client = new BlameServerClient({
    dial: dialOf(
      () => Promise.reject(new Error("The sandbox is failed.")),
      dials,
    ),
    client: { name: "test", version: "0" },
    onFailed: (error) => {
      failures.push(error.message);
      client.close();
    },
  });
  await assert.rejects(
    client.request("server.status", undefined),
    /The sandbox is failed/,
  );
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.deepEqual(failures, ["The sandbox is failed."]);
  assert.equal(dials.length, 1);
});
