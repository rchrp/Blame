import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ServerTerminals, type TerminalEvent } from "./server-terminals.ts";

test("a cloud sandbox's terminal runs in the story's folder, its output sent, its input written", async () => {
  const root = await mkdtemp(join(tmpdir(), "blame-terminals-"));
  const events: TerminalEvent[] = [];
  const terminals = new ServerTerminals({
    root,
    emit: (event) => events.push(event),
    // No pseudo-terminal in a test: a plain shell reads the same input.
    spawnShell: ({ cwd }) =>
      spawn("/bin/sh", [], { cwd, stdio: ["pipe", "pipe", "pipe"] }),
  });
  try {
    const { id, cwd } = terminals.start({ cwd: root });
    assert.equal(cwd, root);
    assert.ok(terminals.write({ id, data: "pwd; echo hi; exit 3\n" }));
    await new Promise<void>((resolve) => {
      const check = setInterval(() => {
        if (events.some((event) => event.kind === "exit")) {
          clearInterval(check);
          resolve();
        }
      }, 20);
    });
    const output = events
      .filter((event) => event.kind === "stdout")
      .map((event) => event.data)
      .join("");
    assert.match(output, /hi/);
    assert.match(output, new RegExp(root.split("/").at(-1)!));
    assert.deepEqual(events.at(-1), { id, kind: "exit", data: "3" });
    assert.equal(terminals.write({ id, data: "x" }), false);
    assert.throws(
      () => terminals.start({ cwd: "/etc" }),
      /story's folder only/,
    );
    assert.throws(
      () => terminals.start({ cwd: join(root, "..", "elsewhere") }),
      /story's folder only/,
    );
  } finally {
    terminals.stopAll();
    await rm(root, { recursive: true, force: true });
  }
});
