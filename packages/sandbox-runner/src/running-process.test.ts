import assert from "node:assert/strict";
import test from "node:test";
import { isRunning } from "./running-process.js";

test("a PID kept from before a sandbox slept is not another process that has it now", async () => {
  const agent = (args: string[]) =>
    args.some((each) => each.startsWith("/opt/blame-server/"));
  const is = (...args: string[]) =>
    isRunning(
      451,
      agent,
      async () => args.join("\0") + (args.length ? "\0" : ""),
    );
  assert.equal(
    await is("/usr/local/bin/node", "/opt/blame-server/lib/blame-server.mjs"),
    true,
  );
  assert.equal(await is("/usr/local/bin/dockerd", "--host"), false);
  // A kernel thread, or a process that ended, has no arguments.
  assert.equal(await is(), false);
  assert.equal(
    await isRunning(451, agent, async () => {
      throw new Error("ENOENT");
    }),
    false,
  );
  for (const pid of [0, -1, Number.NaN])
    assert.equal(
      await isRunning(
        pid,
        () => true,
        async () => "x",
      ),
      false,
    );
});
