// The context a ChatGPT plan gives each model, from the list the Codex CLI
// reads. A plan serves a model up to its usual window at the plan's usual
// rate, and up to a larger ceiling when asked (Codex's
// `model_context_window`), where requests count for more of the plan. The
// public catalog lists only the API's limits, larger than both.

import { codexAccountId } from "../subscription-usage.js";
import type { OAuthCredentials } from "../types.js";

/** One model's windows on a ChatGPT plan, in tokens of input. */
export type PlanWindow = {
  /** What the plan serves at its usual rate. */
  maxInputTokens: number;
  /** The most the plan serves when asked for more. */
  ceiling?: number;
};

export type PlanWindows = Record<string, PlanWindow>;

// The list leaves out models newer than the client asking; Blame takes
// every model the plan serves.
const modelsUrl =
  "https://chatgpt.com/backend-api/codex/models?client_version=999.0.0";

// Codex keeps this share of a window for input (the rest for its own
// prompt, tools and the reply) when the list does not say.
const defaultUsablePercent = 95;

export async function readPlanWindows(
  credentials: OAuthCredentials,
  fetchImpl: typeof fetch = fetch,
): Promise<PlanWindows> {
  const accountId = credentials.accountId ?? codexAccountId(credentials.access);
  const response = await fetchImpl(modelsUrl, {
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${credentials.access}`,
      originator: "blame",
      ...(accountId ? { "ChatGPT-Account-Id": accountId } : {}),
    },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok)
    throw new Error(`ChatGPT models request failed (${response.status}).`);
  return planWindows(await response.json());
}

export function planWindows(body: unknown): PlanWindows {
  const models =
    isRecord(body) && Array.isArray(body.models) ? body.models : [];
  return Object.fromEntries(
    models.flatMap((model: unknown) => {
      if (!isRecord(model) || typeof model.slug !== "string") return [];
      const percent = positive(model.effective_context_window_percent)
        ? Math.min(100, model.effective_context_window_percent)
        : defaultUsablePercent;
      const usable = (tokens: number) => Math.floor((tokens * percent) / 100);
      const window = positive(model.context_window)
        ? model.context_window
        : undefined;
      const ceiling = positive(model.max_context_window)
        ? model.max_context_window
        : undefined;
      const usual = window ?? ceiling;
      if (!usual) return [];
      return [
        [
          model.slug,
          {
            maxInputTokens: usable(usual),
            ...(ceiling && ceiling > usual ? { ceiling: usable(ceiling) } : {}),
          },
        ],
      ];
    }),
  );
}

function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
