import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { reportOutput } from "./images.js";
import { dropEpicCheckouts, syncPreview } from "./preview.js";
import { OrchestratorState } from "./state.js";

async function state(withSettings = true) {
  const kept = new OrchestratorState();
  await kept.register("e1", {
    projectId: "p",
    session: "s",
    apiUrl: "http://api.localhost",
    branch: "epic/site",
  });
  if (withSettings)
    await kept.change("e1", (entry) => {
      entry.settings = { workspace: { root: "/projects/site" } } as never;
    });
  return kept;
}

describe("the epic's preview", () => {
  it("is made when the window asks, then follows each merge", async () => {
    const kept = await state();
    const asked: unknown[] = [];
    const desktop = {
      syncEpicPreview: async (input: { create: boolean }) => {
        asked.push(input);
        return { worktree: "/vm/site/epic-site", commit: "c1" };
      },
    };
    // Never opened: a merge makes nothing.
    assert.equal(await syncPreview(desktop, kept, "e1", false), undefined);
    assert.deepEqual(asked, []);
    assert.deepEqual(await syncPreview(desktop, kept, "e1", true), {
      worktree: "/vm/site/epic-site",
      commit: "c1",
    });
    assert.equal((await kept.get("e1"))!.preview, "/vm/site/epic-site");
    await syncPreview(desktop, kept, "e1", false);
    assert.deepEqual(asked, [
      { repositoryRoot: "/projects/site", branch: "epic/site", create: true },
      { repositoryRoot: "/projects/site", branch: "epic/site", create: false },
    ]);
  });

  it("is refused for an epic whose conversation is on another computer", async () => {
    await assert.rejects(
      syncPreview({}, await state(false), "e1", true),
      /runs on another computer/,
    );
  });

  it("goes with the reading checkout once the epic is merged", async () => {
    const kept = await state();
    await kept.change("e1", (entry) => {
      entry.preview = "/vm/site/epic-site";
    });
    const removed: unknown[] = [];
    const gitCalls: string[][] = [];
    await dropEpicCheckouts(
      {
        removeEpicPreview: async (input) => {
          removed.push(input);
          return true;
        },
      },
      async (_cwd, args) => {
        gitCalls.push(args);
        return "";
      },
      kept,
      "e1",
    );
    assert.deepEqual(removed, [
      { repositoryRoot: "/projects/site", branch: "epic/site" },
    ]);
    assert.equal((await kept.get("e1"))!.preview, undefined);
    assert.deepEqual(gitCalls, [
      [
        "worktree",
        "remove",
        "--force",
        "/projects/.blame-worktrees/site/.epic/epic-site",
      ],
    ]);
  });
});

describe("a story report's screenshots", () => {
  const id = "a".repeat(64);
  const blob = { sha256: id, media_type: "image/png", bytes: 3 };
  const status = {
    lastReplyImages: [{ id, caption: "Frame", blob }],
  } as never;

  it("go as their blob from this engine, as their bytes from another, and not at all when unreadable", async () => {
    const here = (await reportOutput({ id: "s" }, status)) as {
      content: unknown[];
    };
    assert.deepEqual(here.content[1], { type: "image", blob });
    const read = (await reportOutput({ id: "s" }, status, async () => ({
      type: "image",
      data: "AAA=",
      mediaType: "image/png",
    }))) as { content: unknown[] };
    assert.deepEqual(read.content[1], {
      type: "image",
      data: "AAA=",
      mediaType: "image/png",
    });
    // None readable: a plain report, no ref the reply could not show.
    const unread = await reportOutput(
      { id: "s" },
      status,
      async () => undefined,
    );
    assert.deepEqual(unread, { json: { id: "s" } });
  });
});
