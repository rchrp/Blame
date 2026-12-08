import assert from "node:assert/strict";
import test from "node:test";
import { isBase64Audio, speechTranscriptionMaxEncodedChars } from "./limits.js";

test("checks the longest recording without running out of stack", () => {
  const data = "A".repeat(speechTranscriptionMaxEncodedChars);
  assert.equal(isBase64Audio(data), true);
  assert.equal(isBase64Audio(`${data.slice(0, -1)}!`), false);
});

test("accepts padded base64 only", () => {
  for (const data of ["UklG", "UklGRg==", "UklGRiQ="])
    assert.equal(isBase64Audio(data), true, data);
  for (const data of ["Ukl", "Uk=G", "U===", "UklG\n", "not audio!!!"])
    assert.equal(isBase64Audio(data), false, data);
});
