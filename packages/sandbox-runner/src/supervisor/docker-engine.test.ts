import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { socketAnswers } from "./docker-engine.js";

test("an engine answers on its socket; a socket left by one that stopped does not", async () => {
  const directory = await mkdtemp(join(tmpdir(), "blame-docker-"));
  const path = join(directory, "docker.sock");
  const engine = createServer((socket) => socket.end());
  try {
    assert.equal(await socketAnswers(path), false);
    await new Promise<void>((resolve) => engine.listen(path, resolve));
    assert.equal(await socketAnswers(path), true);
    await new Promise((resolve) => engine.close(resolve));
    // What a sandbox woken from its snapshot keeps: a file, and no engine.
    await writeFile(path, "");
    assert.equal(await socketAnswers(path), false);
  } finally {
    engine.close();
    await rm(directory, { recursive: true, force: true });
  }
});
