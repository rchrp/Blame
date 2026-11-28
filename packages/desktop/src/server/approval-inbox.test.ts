import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ApprovalInbox, type ApprovalEntry } from "./approval-inbox.ts";

test("a call waiting for Allow is listed, told, settled, and expires with the server", async () => {
  const directory = await mkdtemp(join(tmpdir(), "blame-approvals-"));
  const file = join(directory, "approvals.json");
  try {
    const told: ApprovalEntry[] = [];
    const inbox = new ApprovalInbox(file, (entry) => told.push({ ...entry }));
    inbox.change({
      session: "s1",
      call: "c1",
      at: "2026-11-28T10:00:00Z",
      state: "pending",
      tool: "run_task",
    });
    inbox.change({
      session: "s2",
      call: "c2",
      at: "2026-11-28T10:01:00Z",
      state: "pending",
      tool: "blame_configure",
    });
    inbox.change({
      session: "s1",
      call: "c1",
      at: "2026-11-28T10:02:00Z",
      state: "approved",
    });
    // A settlement of a call never asked is nothing.
    inbox.change({
      session: "s9",
      call: "c9",
      at: "2026-11-28T10:03:00Z",
      state: "denied",
    });
    assert.deepEqual(
      told.map((entry) => `${entry.call}:${entry.state}`),
      ["c1:pending", "c2:pending", "c1:approved"],
    );
    assert.deepEqual(
      inbox.list().map((entry) => `${entry.call}:${entry.state}`),
      ["c2:pending", "c1:approved"],
    );
    assert.equal((await stat(file)).mode & 0o777, 0o600);

    // The server stopped: the turn that waited ended with it.
    const next = new ApprovalInbox(file, () => undefined);
    const [expired, approved] = next.list();
    assert.equal(expired.call, "c2");
    assert.equal(expired.state, "expired");
    assert.ok(expired.settledAt);
    assert.equal(approved.state, "approved");
    assert.equal(JSON.parse(await readFile(file, "utf8")).entries.length, 2);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("only the latest settled calls are kept", async () => {
  const directory = await mkdtemp(join(tmpdir(), "blame-approvals-"));
  try {
    const inbox = new ApprovalInbox(
      join(directory, "approvals.json"),
      () => undefined,
    );
    for (let index = 0; index < 60; index += 1) {
      inbox.change({
        session: "s",
        call: `c${index}`,
        at: "t",
        state: "pending",
        tool: "run_task",
      });
      inbox.change({
        session: "s",
        call: `c${index}`,
        at: "t",
        state: "denied",
      });
    }
    const list = inbox.list();
    assert.equal(list.length, 50);
    assert.equal(list[0].call, "c59");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
