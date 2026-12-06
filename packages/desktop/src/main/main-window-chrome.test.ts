import assert from "node:assert/strict";
import test from "node:test";

import { mainWindowChrome } from "./main-window-chrome.ts";

const chrome = (platform: NodeJS.Platform) =>
  mainWindowChrome({ linuxIcon: "icon.png", platform, role: "workspace" });

test("macOS keeps its own window buttons and reports their room", () => {
  const options = chrome("darwin");
  assert.equal(options.frame, undefined);
  assert.equal(options.titleBarStyle, "hidden");
  assert.equal(options.titleBarOverlay, true);
  assert.deepEqual(options.trafficLightPosition, { x: 18, y: 19 });
});

test("Windows and Linux windows have no frame of their own", () => {
  assert.equal(chrome("win32").frame, false);
  assert.equal(chrome("win32").transparent, undefined);
  assert.equal(chrome("linux").frame, false);
  assert.equal(chrome("linux").transparent, true);
});
