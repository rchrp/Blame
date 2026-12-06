// The engine's catalog (models.dev, `catalog/list`) as the model pickers
// show it: one provider per engine provider, with the person's credentials
// and the API's recommendations. Pure: the host fetches, this shapes.

import type {
  ModelCatalog,
  ModelInfo,
  ProviderInfo,
  ReasoningEffort,
} from "@blame/engine-client";
import type {
  BlameModel,
  BlameProvider,
  ModelRecommendations,
  ProviderCredentialSummary,
  ProviderListResponse,
  ReasoningSelection,
} from "../types.js";

import type { PlanWindows } from "./chatgpt-models.js";
import type { CompatibleModel } from "./local-servers.js";

export const openAICompatibleProviderId = "openai-compatible";

/** Models a server lists on its own `/models`, by credential label. */
export type CompatibleModels = Record<string, CompatibleModel[]>;

export function emptyRecommendations(): ModelRecommendations {
  return {
    generatedAt: new Date(0).toISOString(),
    benchmarkBoundary: 0,
    all: [],
    byProvider: {},
    profile: {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      sampleCount: 0,
    },
  };
}

export function providerList(input: {
  catalog: ModelCatalog;
  credentials: ProviderCredentialSummary[];
  compatibleModels?: CompatibleModels;
  /** The ChatGPT plan's windows, when it could be asked. */
  planWindows?: PlanWindows;
  recommendations?: ModelRecommendations;
}): ProviderListResponse {
  const recommendations = input.recommendations ?? emptyRecommendations();
  // A server's own models join the ones saved with its credential: the
  // picker lists a credential's models.
  const credentials = input.credentials.map((credential) => {
    const listed = input.compatibleModels?.[credential.label];
    if (credential.providerId !== openAICompatibleProviderId || !listed)
      return credential;
    return {
      ...credential,
      modelIds: [
        ...new Set([
          ...(credential.modelIds ?? []),
          ...listed.map((model) => model.id),
        ]),
      ],
    };
  });
  const all = input.catalog.providers.map((provider) =>
    blameProvider(
      provider,
      credentials,
      input.compatibleModels ?? {},
      input.planWindows ?? {},
    ),
  );
  const connected = [
    ...new Set(credentials.map((credential) => credential.providerId)),
  ];
  return {
    all,
    connected,
    default: Object.fromEntries(
      all.flatMap((provider) => {
        const recommended =
          recommendations.byProvider[provider.id]?.[0]?.modelId;
        const first = Object.keys(provider.models)[0];
        const chosen = recommended ?? first;
        return chosen ? [[provider.id, chosen]] : [];
      }),
    ),
    credentials,
    recommendations,
  };
}

function blameProvider(
  provider: ProviderInfo,
  credentials: ProviderCredentialSummary[],
  compatibleModels: CompatibleModels,
  planWindows: PlanWindows,
): BlameProvider {
  const models =
    provider.id === openAICompatibleProviderId
      ? compatibleProviderModels(credentials, compatibleModels)
      : provider.models.map(blameModel);
  if (provider.id === "chatgpt")
    for (const model of models)
      Object.assign(model, planWindow(planWindows[model.id]));
  return {
    id: provider.id,
    name: provider.name,
    // The ChatGPT plan signs in in the browser; the connect dialog reads
    // this to offer it.
    capabilities: provider.id === "chatgpt" ? ["oauth"] : [],
    models: Object.fromEntries(models.map((model) => [model.id, model])),
  };
}

/**
 * An OpenAI-compatible server's models: the ids saved with each credential,
 * and what the server's `/models` lists, with the context it runs each one
 * with when the server says so. Nothing else is known about them.
 */
function compatibleProviderModels(
  credentials: ProviderCredentialSummary[],
  compatibleModels: CompatibleModels,
): BlameModel[] {
  const contexts = new Map<string, number | undefined>();
  const local = new Set<string>();
  for (const credential of credentials) {
    if (credential.providerId !== openAICompatibleProviderId) continue;
    const here = onThisComputer(credential.baseUrl);
    for (const id of credential.modelIds ?? []) {
      if (!contexts.has(id)) contexts.set(id, undefined);
      if (here) local.add(id);
    }
    for (const model of compatibleModels[credential.label] ?? []) {
      contexts.set(model.id, model.contextWindow ?? contexts.get(model.id));
      if (here) local.add(model.id);
    }
  }
  return [...contexts].map(([id, contextWindow]) => ({
    id,
    name: id,
    ...(contextWindow ? { contextWindow } : {}),
    ...(local.has(id) ? { local: true } : {}),
    capabilities: ["tools"],
    cost: { input: null, output: null },
    variants: {},
  }));
}

/**
 * A ChatGPT plan's model takes the plan's windows over the API's: its usual
 * window is its budget, the larger one a ceiling past it.
 */
function planWindow(window: PlanWindows[string] | undefined) {
  if (!window) return {};
  return {
    maxInputTokens: window.maxInputTokens,
    ...(window.ceiling ? { inputCeiling: window.ceiling } : {}),
  };
}

/** Whether a server's address is on this computer. */
function onThisComputer(baseUrl: string | null) {
  if (!baseUrl) return false;
  try {
    const host = new URL(baseUrl.trim()).hostname;
    return (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "[::1]" ||
      host.endsWith(".localhost")
    );
  } catch {
    return false;
  }
}

export function blameModel(model: ModelInfo): BlameModel {
  const perMillion = (micro: number | undefined) =>
    micro === undefined ? null : micro / 1_000_000;
  return {
    id: model.id,
    name: model.name,
    ...(model.status ? { status: model.status } : {}),
    ...(model.context_window ? { contextWindow: model.context_window } : {}),
    ...(model.max_input_tokens
      ? { maxInputTokens: model.max_input_tokens }
      : {}),
    ...(model.max_output_tokens ? { maxTokens: model.max_output_tokens } : {}),
    ...(model.release_date ? { releaseDate: model.release_date } : {}),
    capabilities: [
      "tools",
      ...(model.images ? ["images"] : []),
      ...(model.pdf ? ["files"] : []),
      ...(model.reasoning.supported ? ["reasoning"] : []),
    ],
    cost: {
      input: perMillion(model.price?.input),
      output: perMillion(model.price?.output),
      cacheRead: perMillion(model.price?.cache_read),
      cacheWrite: perMillion(model.price?.cache_write),
    },
    variants: Object.fromEntries(
      reasoningChoices(model).map((choice) => [choice, {}]),
    ),
  };
}

/**
 * The reasoning choices the picker offers for a model, in the app's words:
 * the levels the model takes, and `none` only when it can stop reasoning.
 * A model that reasons without saying how gets the common three, which the
 * engine sends as asked.
 */
export function reasoningChoices(model: ModelInfo): ReasoningSelection[] {
  const reasoning = model.reasoning;
  if (!reasoning.supported) return [];
  const levels: ReasoningEffort[] = reasoning.efforts.length
    ? reasoning.efforts
    : ["low", "medium", "high"];
  return [
    ...(reasoning.can_disable ? (["none"] as const) : []),
    ...levels.filter((level) => level !== "off"),
  ];
}
