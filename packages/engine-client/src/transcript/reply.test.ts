import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { turnReplyImageBlobs, turnReplyImages } from "./reply.js";

const shot = (letter: string) => letter.repeat(64);
const blob = (letter: string) => ({
  sha256: shot(letter),
  media_type: "image/png",
  bytes: 1,
});
const turn = { turn: "t1", outcome: { status: "completed" } } as never;
const toolCall = (name: string, input: unknown, result?: unknown[]) =>
  ({
    kind: "tool_call",
    turn: "t1",
    name,
    input,
    state: "completed",
    result,
  }) as never;

describe("a reply's images", () => {
  it("reads them from the orchestrator's end of turn as from a finish", () => {
    const images = [{ ref: `screenshot:${shot("a")}`, caption: "Frame" }];
    for (const name of ["finish_task", "end_turn"])
      assert.deepEqual(turnReplyImages(turn, [toolCall(name, { images })]), [
        { caption: "Frame", id: shot("a") },
      ]);
    assert.deepEqual(
      turnReplyImages(turn, [toolCall("story_report", { images })]),
      [],
    );
  });

  it("finds the blob of each among the session's tool results, and drops one it has not", () => {
    const items = [
      toolCall("browser_screenshot", {}, [{ type: "image", blob: blob("a") }]),
      toolCall("finish_task", {
        images: [
          { ref: `screenshot:${shot("a")}`, caption: "Seen" },
          { ref: `screenshot:${shot("b")}`, caption: "Never seen" },
        ],
      }),
    ];
    assert.deepEqual(turnReplyImageBlobs(turn, items), [
      { caption: "Seen", id: shot("a"), blob: blob("a") },
    ]);
  });
});
