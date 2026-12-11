import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import type { EngineHostEvent } from "@blame/agent-runtime/engine-protocol";
import { parseNvidiaGpus } from "../../server/server-machine.ts";
import {
  EpicServerWakes,
  orchestratorServerCall,
  serverSummaries,
} from "./story-server-epics.ts";
import type { StoryServer } from "./story-server.ts";

// A server as the app keeps it, without its SSH link: what it answers to
// the engine calls made of it.
function server(
  fields: {
    runnerId?: string;
    name?: string;
    state?: "connecting" | "connected" | "unreachable";
    reason?: string;
    cloud?: boolean;
    machine?: unknown;
  },
  answer: (method: string, input: unknown) => unknown = () => null,
) {
  const calls: Array<{ method: string; input: unknown }> = [];
  const state = fields.state ?? "connected";
  return {
    calls,
    server: {
      entry: fields.cloud ? { cloud: { storyId: "c" } } : {},
      state,
      reason: fields.reason,
      info: fields.machine ? { machine: fields.machine } : undefined,
      view: () => ({
        runnerId: fields.runnerId ?? null,
        host: "box",
        name: fields.name ?? "box",
        state,
        ...(fields.reason ? { reason: fields.reason } : {}),
      }),
      call: async (method: string, input: unknown) => {
        calls.push({ method, input });
        return answer(method, input);
      },
    } as unknown as StoryServer,
  };
}

const here = {
  projectPath: () => undefined,
  localCall: async () => null,
  api: () => undefined,
  log: () => undefined,
} as never;
const git = () => ({}) as never;

test("an orchestrator sees the person's servers with their machine, never a Cloud Sandbox", () => {
  const machine = {
    os: "Ubuntu 24.04",
    arch: "x64",
    gpus: [{ name: "NVIDIA GeForce RTX 5070 Ti", memoryMb: 16303 }],
  };
  assert.deepEqual(
    serverSummaries([
      server({ runnerId: "server:rtx", name: "rtx-box", machine }).server,
      server({
        runnerId: "server:away",
        name: "old",
        state: "unreachable",
        reason: "SSH timed out",
      }).server,
      server({ runnerId: "cloud:c", cloud: true }).server,
      server({}).server,
    ]),
    [
      { runnerId: "server:rtx", name: "rtx-box", state: "connected", machine },
      {
        runnerId: "server:away",
        name: "old",
        state: "unreachable",
        reason: "SSH timed out",
      },
    ],
  );
});

test("an orchestrator's call reaches a connected server's story, and only what it may ask", async () => {
  const rtx = server(
    { runnerId: "server:rtx", name: "rtx-box" },
    () => "M\tsrc/a.ts\n",
  );
  const call = (method: string, target = rtx.server) =>
    orchestratorServerCall(target, git, here, {
      runnerId: "server:rtx",
      method,
      input: { storyId: "s1", args: ["diff", "--name-status", "base"] },
    });
  assert.equal(await call("storyGit"), "M\tsrc/a.ts\n");
  assert.deepEqual(rtx.calls, [
    {
      method: "storyGit",
      input: { storyId: "s1", args: ["diff", "--name-status", "base"] },
    },
  ]);
  await assert.rejects(call("storyDelete"), /does not call storyDelete/);
  await assert.rejects(
    orchestratorServerCall(undefined, git, here, {
      runnerId: "server:gone",
      method: "status",
      input: {},
    }),
    /server:gone is not one of this computer's/,
  );
  const away = server({
    runnerId: "server:rtx",
    name: "rtx-box",
    state: "unreachable",
    reason: "SSH timed out",
  });
  await assert.rejects(
    call("status", away.server),
    /rtx-box is not connected now \(SSH timed out\)/,
  );
  assert.equal(away.calls.length, 0);
  // A server of before knows no storyGit: the person is told to update it.
  const old = server({ runnerId: "server:rtx", name: "rtx-box" }, () => {
    throw new Error("Unknown engine call storyGit");
  });
  await assert.rejects(
    call("storyGit", old.server),
    /too old to show a story's work: update it/,
  );
});

test("a server's epic story that moves has this computer read it and look at its epic, once for a burst", async () => {
  const local: Array<{ method: string; input: unknown }> = [];
  const wakes = new EpicServerWakes(async (method, input) => {
    local.push({ method, input });
    return null;
  }, 10);
  const story = (storyId: string, fields: Record<string, unknown>) =>
    ({
      type: "story",
      projectId: "p",
      storyId,
      story: {
        epicId: "e1",
        status: "in-progress",
        agentStatus: "Running",
        ...fields,
      },
    }) as unknown as EngineHostEvent;
  try {
    wakes.heard(story("s1", {}));
    // The same place again (a step of its turn): nothing more.
    wakes.heard(story("s1", {}));
    wakes.heard(story("s2", { status: "in-review", agentStatus: null }));
    // Not an epic's story: never.
    wakes.heard(story("s3", { epicId: null }));
    await delay(60);
    assert.deepEqual(local, [
      { method: "storyRefresh", input: { projectId: "p" } },
      { method: "epicChanged", input: { epicId: "e1" } },
    ]);
    // Its turn ended: a new look.
    wakes.heard(story("s1", { status: "in-review", agentStatus: null }));
    await delay(60);
    assert.equal(local.length, 4);
  } finally {
    wakes.close();
  }
});

test("a server's NVIDIA GPUs are read from nvidia-smi's lines", () => {
  assert.deepEqual(
    parseNvidiaGpus("NVIDIA GeForce RTX 5070 Ti, 16303\nTesla T4, [N/A]\n\n"),
    [
      { name: "NVIDIA GeForce RTX 5070 Ti", memoryMb: 16303 },
      { name: "Tesla T4" },
    ],
  );
});
