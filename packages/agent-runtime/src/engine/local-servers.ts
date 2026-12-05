// What an OpenAI-compatible server says about its models beyond their ids:
// above all the context it was started with, which `/models` does not give.
// llama.cpp, Ollama and LM Studio each answer it on their own endpoints; the
// window a model was trained for is not that one, and is never used here.

/** A model a server lists, with the context it is loaded with when known. */
export type CompatibleModel = { id: string; contextWindow?: number };

export type LocalServerKind = "llama.cpp" | "ollama" | "lm-studio";

/** A model server answering on this computer. */
export type LocalServer = {
  kind: LocalServerKind;
  /** The OpenAI-compatible base URL, as a credential keeps it. */
  baseUrl: string;
  models: CompatibleModel[];
};

/** Where each server listens unless told otherwise. */
export const localServerAddresses: Record<LocalServerKind, string> = {
  "llama.cpp": "http://127.0.0.1:8080/v1",
  ollama: "http://127.0.0.1:11434/v1",
  "lm-studio": "http://127.0.0.1:1234/v1",
};

type Fetch = typeof fetch;

const probeTimeoutMs = 3_000;

/**
 * The models a server lists on `/models`, each with the context the server
 * runs it with when the server says so. `undefined` when the server does
 * not answer.
 */
export async function compatibleServerModels(
  baseUrl: string,
  apiKey: string | undefined,
  fetcher: Fetch = fetch,
): Promise<{ kind?: LocalServerKind; models: CompatibleModel[] } | undefined> {
  const base = baseUrl.replace(/\/+$/, "");
  const get = getter(fetcher, apiKey);
  const listed = await get(`${base}/models`);
  if (listed === undefined) return undefined;
  const ids = modelIds(listed);
  const root = base.replace(/\/v1$/, "");
  const [llama, ollama, lmStudio, lmStudioV0] = await Promise.all([
    get(`${root}/props`),
    get(`${root}/api/version`),
    get(`${root}/api/v1/models`),
    get(`${root}/api/v0/models`),
  ]);
  const props = llamaContext(llama);
  if (props !== undefined)
    return {
      kind: "llama.cpp",
      models: await llamaModels(ids, root, props, listed, get),
    };
  if (isOllama(ollama))
    return { kind: "ollama", models: await ollamaModels(ids, root, fetcher) };
  const studio = lmStudioContexts(lmStudio, lmStudioV0);
  if (studio)
    return {
      kind: "lm-studio",
      models: ids.map((id) => withContext(id, studio.get(id))),
    };
  return { models: ids.map((id) => ({ id })) };
}

/** The servers answering at their usual address on this computer. */
export async function detectLocalServers(
  fetcher: Fetch = fetch,
): Promise<LocalServer[]> {
  const found = await Promise.all(
    Object.entries(localServerAddresses).map(async ([expected, baseUrl]) => {
      const answer = await compatibleServerModels(
        baseUrl,
        undefined,
        fetcher,
      ).catch(() => undefined);
      if (!answer) return undefined;
      const kind = answer.kind ?? (expected as LocalServerKind);
      return { kind, baseUrl, models: answer.models };
    }),
  );
  return found.filter((server): server is LocalServer => !!server);
}

/**
 * llama.cpp: `/props` gives the context of a slot. A router (started on a
 * models folder) answers it per model, without loading one that is not;
 * failing that, the `-c` it starts a model with is in its `/models` entry.
 */
async function llamaModels(
  ids: string[],
  root: string,
  fallback: number | null,
  listed: unknown,
  get: ReturnType<typeof getter>,
): Promise<CompatibleModel[]> {
  if (ids.length <= 1 && fallback !== null)
    return ids.map((id) => withContext(id, fallback));
  const args = routerContexts(listed);
  return Promise.all(
    ids.map(async (id) => {
      const props = llamaContext(
        await get(
          `${root}/props?model=${encodeURIComponent(id)}&autoload=false`,
        ),
      );
      return withContext(id, props ?? args.get(id) ?? fallback ?? undefined);
    }),
  );
}

/** `n_ctx` from a llama.cpp `/props`; `null` for a router that has none. */
function llamaContext(body: unknown): number | null | undefined {
  if (!isRecord(body)) return undefined;
  const settings = body.default_generation_settings;
  if (isRecord(settings) && positive(settings.n_ctx))
    return settings.n_ctx as number;
  // A router answers `/props` too, with no model of its own.
  if (body.role === "router" || "model_path" in body || "build_info" in body)
    return null;
  return undefined;
}

/**
 * What a llama.cpp router says of each model's context: the `meta.n_ctx` of
 * a loaded one, else the `--ctx-size` it starts it with (its
 * `context_length` is the trained window, not that one).
 */
function routerContexts(listed: unknown): Map<string, number> {
  const contexts = new Map<string, number>();
  for (const entry of dataEntries(listed)) {
    const meta = isRecord(entry.meta) ? entry.meta : undefined;
    if (typeof entry.id === "string" && positive(meta?.n_ctx)) {
      contexts.set(entry.id, meta.n_ctx);
      continue;
    }
    const status = isRecord(entry.status) ? entry.status : undefined;
    const args = Array.isArray(status?.args)
      ? status.args
      : Array.isArray(entry.args)
        ? entry.args
        : undefined;
    if (typeof entry.id !== "string" || !args) continue;
    const at = args.findIndex((arg) => arg === "-c" || arg === "--ctx-size");
    const value = at >= 0 ? Number(args[at + 1]) : NaN;
    if (positive(value)) contexts.set(entry.id, value);
  }
  return contexts;
}

function isOllama(body: unknown) {
  return isRecord(body) && typeof body.version === "string";
}

/**
 * Ollama runs a model with the context of `ollama ps` while it is loaded,
 * else with the `num_ctx` of its Modelfile, else with its server default,
 * which it does not tell; through `/v1` a client cannot choose it. A prompt
 * beyond it is cut without an error, so a known number matters.
 */
async function ollamaModels(
  ids: string[],
  root: string,
  fetcher: Fetch,
): Promise<CompatibleModel[]> {
  const loaded = new Map<string, number>();
  const ps = await getter(fetcher, undefined)(`${root}/api/ps`);
  if (isRecord(ps) && Array.isArray(ps.models)) {
    for (const model of ps.models) {
      if (!isRecord(model) || !positive(model.context_length)) continue;
      for (const name of [model.name, model.model])
        if (typeof name === "string")
          loaded.set(name, model.context_length as number);
    }
  }
  return Promise.all(
    ids.map(async (id) => {
      const running = loaded.get(id);
      if (running) return withContext(id, running);
      const shown = await post(fetcher, `${root}/api/show`, { model: id });
      if (isRecord(shown) && positive(shown.serving_context_length))
        return withContext(id, shown.serving_context_length);
      const parameters =
        isRecord(shown) && typeof shown.parameters === "string"
          ? shown.parameters
          : "";
      const match = /(?:^|\n)\s*num_ctx\s+(\d+)/.exec(parameters);
      return withContext(id, match ? Number(match[1]) : undefined);
    }),
  );
}

/**
 * LM Studio: the context of each loaded model, by id, from its native API
 * (`/api/v1`, `loaded_instances`), or the older `/api/v0`.
 */
function lmStudioContexts(
  v1: unknown,
  v0: unknown,
): Map<string, number> | undefined {
  const contexts = new Map<string, number>();
  if (isRecord(v1) && Array.isArray(v1.models)) {
    for (const model of v1.models.filter(isRecord)) {
      if (typeof model.key !== "string") continue;
      const instances = Array.isArray(model.loaded_instances)
        ? model.loaded_instances.filter(isRecord)
        : [];
      for (const instance of instances) {
        const config = isRecord(instance.config) ? instance.config : undefined;
        if (!positive(config?.context_length)) continue;
        contexts.set(model.key, config.context_length);
        if (typeof instance.id === "string")
          contexts.set(instance.id, config.context_length);
      }
    }
    return contexts;
  }
  if (!isRecord(v0) || !Array.isArray(v0.data)) return undefined;
  for (const entry of dataEntries(v0)) {
    if (typeof entry.id === "string" && positive(entry.loaded_context_length))
      contexts.set(entry.id, entry.loaded_context_length);
  }
  return contexts;
}

function withContext(id: string, context: number | undefined) {
  return positive(context) ? { id, contextWindow: context } : { id };
}

export function modelIds(body: unknown): string[] {
  return dataEntries(body)
    .map((entry) => (typeof entry.id === "string" ? entry.id : undefined))
    .filter((id): id is string => !!id)
    .slice(0, 500);
}

function dataEntries(body: unknown): Record<string, unknown>[] {
  if (!isRecord(body) || !Array.isArray(body.data)) return [];
  return body.data.filter(isRecord);
}

/** A GET that gives the parsed JSON, or `undefined` for any failure. */
function getter(fetcher: Fetch, apiKey: string | undefined) {
  return async (url: string): Promise<unknown> => {
    try {
      const response = await fetcher(url, {
        headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
        signal: AbortSignal.timeout(probeTimeoutMs),
      });
      if (!response.ok) return undefined;
      return (await response.json()) as unknown;
    } catch {
      return undefined;
    }
  };
}

async function post(fetcher: Fetch, url: string, body: unknown) {
  try {
    const response = await fetcher(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(probeTimeoutMs),
    });
    if (!response.ok) return undefined;
    return (await response.json()) as unknown;
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}
