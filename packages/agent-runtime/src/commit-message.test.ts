import assert from "node:assert/strict";
import test from "node:test";

import {
  fallbackCommitMessageFromStatus,
  fallbackCommitSubject,
} from "./commit-message.js";

test("uses the backlog title for fallback commit subjects", () => {
  assert.equal(
    fallbackCommitSubject("Ajouter une authentification GitHub !", [
      "src/auth/github.ts",
    ]),
    "ajouter une authentification GitHub",
  );
});

test("keeps title fallback more specific than file category fallbacks", () => {
  assert.equal(
    fallbackCommitSubject("Cover checkout discounts", [
      "src/checkout/discounts.test.ts",
    ]),
    "cover checkout discounts",
  );
});

test("uses file category fallbacks only without a backlog title", () => {
  assert.equal(
    fallbackCommitSubject("", ["src/checkout/discounts.test.ts"]),
    "cover backlog item",
  );
});

test("keeps the first file name intact when git status output was trimmed", () => {
  assert.equal(
    fallbackCommitMessageFromStatus({ title: "Change it" }, "M web/a.ts", ""),
    "fix(web): change it",
  );
});

test("keeps the whole name of a root file in its scope", () => {
  assert.equal(
    fallbackCommitMessageFromStatus({ title: "Change it" }, "M index.html", ""),
    "fix(index): change it",
  );
});
