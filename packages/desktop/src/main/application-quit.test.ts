import assert from "node:assert/strict";
import test from "node:test";

import { quitAfterCleanup } from "./application-quit.ts";

function harness(options: {
  cleanup?: () => Promise<void>;
  fullScreen?: boolean;
  platform?: NodeJS.Platform;
}) {
  const events: string[] = [];
  const quit = quitAfterCleanup({
    cleanup: options.cleanup ?? (async () => void events.push("cleanup")),
    onError: (error) => void events.push(`error: ${(error as Error).message}`),
    platform: options.platform ?? "win32",
    quit: () => void events.push("quit"),
    windows: [
      {
        hide: () => void events.push("hide"),
        isFullScreen: () => options.fullScreen ?? false,
      },
    ],
  });
  return { events, quit };
}

test("hides the windows before the cleanup, then quits", async () => {
  const { events, quit } = harness({});
  await quit;
  assert.deepEqual(events, ["hide", "cleanup", "quit"]);
});

test("quits when a cleanup step fails", async () => {
  const { events, quit } = harness({
    cleanup: async () => {
      throw new Error("engine host gone");
    },
  });
  await quit;
  assert.deepEqual(events, ["hide", "error: engine host gone", "quit"]);
});

test("leaves a full-screen macOS window in place", async () => {
  const { events, quit } = harness({ fullScreen: true, platform: "darwin" });
  await quit;
  assert.deepEqual(events, ["cleanup", "quit"]);
});
