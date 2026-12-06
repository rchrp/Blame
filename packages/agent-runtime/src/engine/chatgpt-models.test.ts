import assert from "node:assert/strict";
import { it } from "node:test";
import { planWindows, readPlanWindows } from "./chatgpt-models.js";

it("takes each model's usual window and its ceiling, as Codex counts input", () => {
  assert.deepEqual(
    planWindows({
      models: [
        {
          slug: "gpt-6.2-sol",
          context_window: 500_000,
          max_context_window: 872_000,
        },
        {
          slug: "gpt-6-luna",
          context_window: 272_000,
          max_context_window: 272_000,
          effective_context_window_percent: 90,
        },
        { slug: "only-ceiling", max_context_window: 400_000 },
        { slug: "unknown" },
        "not a model",
      ],
    }),
    {
      "gpt-6.2-sol": { maxInputTokens: 475_000, ceiling: 828_400 },
      "gpt-6-luna": { maxInputTokens: 244_800 },
      "only-ceiling": { maxInputTokens: 380_000 },
    },
  );
  assert.deepEqual(planWindows({ error: "nope" }), {});
});

it("asks the plan with its token and account", async () => {
  let asked: { url: string; headers: Record<string, string> } | undefined;
  const fetchStub = (async (url: string, init: RequestInit) => {
    asked = { url, headers: init.headers as Record<string, string> };
    return new Response(
      JSON.stringify({ models: [{ slug: "m", context_window: 100_000 }] }),
    );
  }) as unknown as typeof fetch;
  const windows = await readPlanWindows(
    { access: "token", refresh: "r", expires: 0, accountId: "acct" },
    fetchStub,
  );
  assert.deepEqual(windows, { m: { maxInputTokens: 95_000 } });
  assert.match(asked!.url, /backend-api\/codex\/models\?client_version=/);
  assert.equal(asked!.headers.Authorization, "Bearer token");
  assert.equal(asked!.headers["ChatGPT-Account-Id"], "acct");
});
