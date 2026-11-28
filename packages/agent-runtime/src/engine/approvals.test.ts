// A call waits for the person's Allow or Deny; a decision that came first
// settles it at once; an abandoned turn and a stopping host settle the rest.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ApprovalWaits, type EngineApprovalChange } from "./approvals.js";

const request = (call: string) =>
  ({
    session: "s1",
    turn: "t1",
    call,
    tool: { name: "run_task", description: "", input_schema: {} },
    input: {},
  }) as never;

describe("ApprovalWaits", () => {
  it("waits for the person and tells each step", async () => {
    const told: EngineApprovalChange[] = [];
    const waits = new ApprovalWaits((change) => told.push(change));
    const waiting = waits.wait(request("c1"), new AbortController().signal);
    waits.resolve("s1", "c1", "approved");
    assert.deepEqual(await waiting, { decision: "approved" });
    assert.deepEqual(
      told.map((change) => [change.call, change.state]),
      [
        ["c1", "pending"],
        ["c1", "approved"],
      ],
    );
    assert.equal((told[0] as { tool: string }).tool, "run_task");
  });

  it("a decision that reached the host first settles the call at once", async () => {
    const told: EngineApprovalChange[] = [];
    const waits = new ApprovalWaits((change) => told.push(change));
    waits.resolve("s1", "c2", "denied");
    assert.deepEqual(
      await waits.wait(request("c2"), new AbortController().signal),
      { decision: "denied" },
    );
    assert.deepEqual(told, []);
  });

  it("an abandoned turn and a stopping host settle what waits", async () => {
    const told: EngineApprovalChange[] = [];
    const waits = new ApprovalWaits((change) => told.push(change));
    const turn = new AbortController();
    void waits.wait(request("c3"), turn.signal);
    turn.abort();
    const stopping = waits.wait(request("c4"), new AbortController().signal);
    waits.denyAll();
    assert.deepEqual(await stopping, { decision: "denied" });
    assert.deepEqual(
      told.map((change) => [change.call, change.state]),
      [
        ["c3", "pending"],
        ["c3", "abandoned"],
        ["c4", "pending"],
        ["c4", "denied"],
      ],
    );
  });
});
