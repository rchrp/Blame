import assert from "node:assert/strict";
import test from "node:test";

import { buttonPlace } from "./window-button-place.ts";

const base = { x: 18, y: 19 };

test("the buttons sit at their place without an offset", () => {
  assert.deepEqual(buttonPlace(base, 0, 0), base);
  assert.deepEqual(buttonPlace(base, undefined, undefined), base);
});

test("they follow the sidebar left and down", () => {
  assert.deepEqual(buttonPlace(base, -120.4, 8), { x: -102, y: 27 });
});

test("they are never asked to go right, up or very far", () => {
  assert.deepEqual(buttonPlace(base, 50, -10), base);
  assert.deepEqual(buttonPlace(base, -9999, 9999), { x: -382, y: 59 });
  assert.deepEqual(buttonPlace(base, Number.NaN, "8"), base);
});
