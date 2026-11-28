import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ClientState } from "./client-state.ts";
import { fileSecretStorage } from "./file-secret-storage.ts";

const sync = (window: string, project: string) =>
  ({
    window,
    projects: [{ id: project, path: `/p/${project}` }],
    preferences: {},
  }) as never;

test("a restarted server is told the account and every window's projects, the token sealed", async () => {
  const directory = await mkdtemp(join(tmpdir(), "blame-client-state-"));
  const file = join(directory, "client-state.json");
  try {
    const state = new ClientState(file, fileSecretStorage(directory));
    const none = new Set<string>();
    state.remember(
      "app-1",
      "connect",
      { api: { url: "https://api.blame.so", token: "secret-token" } },
      none,
    );
    assert.deepEqual(
      state.remember(
        "app-1",
        "storySync",
        sync("w1", "shop"),
        new Set(["app-1"]),
      ),
      [],
    );
    state.remember(
      "app-1",
      "storySync",
      sync("w2", "blog"),
      new Set(["app-1"]),
    );
    state.remember(
      "app-1",
      "storyWindowClosed",
      { window: "w2" },
      new Set(["app-1"]),
    );
    state.remember("app-1", "send", { session: "x" }, new Set(["app-1"]));
    await state.flush();
    assert.ok(!(await readFile(file, "utf8")).includes("secret-token"));

    const restarted = new ClientState(file, fileSecretStorage(directory));
    const told = await restarted.load();
    assert.deepEqual(told.connect, {
      api: { url: "https://api.blame.so", token: "secret-token" },
    });
    assert.deepEqual(
      told.syncs.map((item) => (item as { window: string }).window),
      ["w1"],
    );

    // The app came back with a new window: the old one, of an app gone, is let go.
    assert.deepEqual(
      restarted.remember(
        "app-2",
        "storySync",
        sync("w3", "shop"),
        new Set(["app-2"]),
      ),
      ["w1"],
    );
    // A second app still attached keeps its windows.
    restarted.remember(
      "app-3",
      "storySync",
      sync("w4", "blog"),
      new Set(["app-2", "app-3"]),
    );
    assert.deepEqual(
      restarted.remember(
        "app-2",
        "storySync",
        sync("w3", "shop"),
        new Set(["app-2", "app-3"]),
      ),
      [],
    );
    // Signed out: the windows' projects are not told again.
    restarted.remember("app-2", "connect", { api: null }, new Set(["app-2"]));
    await restarted.flush();
    assert.deepEqual(
      (await new ClientState(file, fileSecretStorage(directory)).load()).syncs,
      [],
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
