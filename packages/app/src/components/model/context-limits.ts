// How much context an agent may use: the provider's own input budget by
// default, or a cap the person picks, up to what the model itself takes
// through any provider (beyond the provider's budget it is experimental).

type ContextModel = {
  contextWindow?: number
  cost?: { input: number | null; output: number | null }
  id: string
  // The most this provider takes past its own budget, counted dearer.
  inputCeiling?: number
  local?: boolean
  maxInputTokens?: number
}

// The share of a window kept for input when only the window is known.
const windowInputRatio = 0.9

export function providerInputLimit(model: ContextModel | undefined) {
  if (!model) return undefined
  if (model.maxInputTokens && model.maxInputTokens > 0)
    return model.maxInputTokens
  if (model.contextWindow && model.contextWindow > 0)
    return Math.floor(model.contextWindow * windowInputRatio)
  return undefined
}

// The same model can take more through another provider (an API key rather
// than a ChatGPT plan, say): that is as far as a cap may go, unless this
// provider says how far it goes itself (a ChatGPT plan's larger window).
export function modelInputLimit(
  model: ContextModel | undefined,
  providers: { models: Record<string, ContextModel> }[]
) {
  const own = providerInputLimit(model)
  if (!model) return own
  if (model.inputCeiling && model.inputCeiling > 0)
    return Math.max(own ?? 0, model.inputCeiling)
  const others = providers
    .map((provider) => providerInputLimit(provider.models[model.id]))
    .filter((limit): limit is number => limit !== undefined)
  return Math.max(own ?? 0, ...others) || undefined
}

const steps = [
  32_000, 64_000, 128_000, 200_000, 256_000, 400_000, 600_000, 800_000,
  1_000_000,
]

export type ContextLimitOption = {
  experimental: boolean
  // Undefined: the provider's own limit.
  value: number | undefined
  tokens: number
}

export function contextLimitOptions(
  providerLimit: number | undefined,
  modelLimit: number | undefined
): ContextLimitOption[] {
  if (!providerLimit) return []
  const top = Math.max(providerLimit, modelLimit ?? 0)
  const below = steps.filter((step) => step < providerLimit * 0.95)
  const above = steps.filter(
    (step) => step > providerLimit * 1.05 && step < top * 0.95
  )
  return [
    ...below.map((tokens) => ({ experimental: false, tokens, value: tokens })),
    { experimental: false, tokens: providerLimit, value: undefined },
    ...above.map((tokens) => ({ experimental: true, tokens, value: tokens })),
    ...(top > providerLimit
      ? [{ experimental: true, tokens: top, value: top }]
      : []),
  ]
}

// The cap sent to the agent: none by default, never above the model's limit.
export function effectiveContextLimit(
  choice: number | undefined,
  modelLimit: number | undefined
) {
  if (!choice) return undefined
  return modelLimit ? Math.min(choice, modelLimit) : choice
}

// With a limit, the engine compacts once the context reaches this share of
// it (`CompactionOptions::trigger_ratio`). Without one, it compacts when a
// summary costs less than reading the history again.
export const compactionTriggerRatio = 0.8

export function compactionPoint(limit: number) {
  return Math.round(limit * compactionTriggerRatio)
}

// Served on this computer, or listed free: nothing is paid per token, so
// smart compaction has nothing to save. Such a model compacts near its
// window by default.
export function costsNothing(model: ContextModel | undefined) {
  if (!model) return false
  return Boolean(
    model.local || (model.cost?.input === 0 && model.cost.output === 0)
  )
}

export type CompactionMode = "smart" | "threshold"

// What a conversation's engine session gets: a threshold at the limit the
// person picked (never above the model), else smart compaction, at the
// latest near the provider's window, or that window as the threshold when
// the model costs nothing.
export function compactionSettings(
  choice: number | undefined,
  model: ContextModel | undefined,
  providers: { models: Record<string, ContextModel> }[]
): { compaction: CompactionMode; maxContextTokens?: number } {
  if (choice)
    return {
      compaction: "threshold",
      maxContextTokens: effectiveContextLimit(
        choice,
        modelInputLimit(model, providers)
      ),
    }
  const window = providerInputLimit(model)
  return {
    compaction: costsNothing(model) ? "threshold" : "smart",
    ...(window ? { maxContextTokens: window } : {}),
  }
}
