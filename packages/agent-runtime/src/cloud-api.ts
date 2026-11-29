import type {
  ApiConnection,
  DeleteProviderCredentialInput,
  OAuthCredentials,
  ProviderCredentialSummary,
  ModelRecommendations,
  ProviderAuthMethod,
  SaveLocalProviderCredentialInput,
  SaveOAuthCredentialInput,
  SaveProviderCredentialInput,
} from "./types.js";
import type {
  ProjectMemoryCandidate,
  ProjectMemoryRecord,
} from "./harness/project-memory.js";

type ApiResponse<T> = {
  data: T;
};

export function searchWeb(connection: ApiConnection, input: { query: string; limit?: number; language?: string }, signal?: AbortSignal) {
  return apiRequest<import('./web-research-types.js').WebSearchResult>(connection, '/web/search', {
    method: 'POST', body: JSON.stringify(input),
    signal: AbortSignal.any([AbortSignal.timeout(20_000), ...(signal ? [signal] : [])]),
  });
}

type ResolvedCredential = {
  id: string;
  providerId: string;
  label: string;
  authMethod?: ProviderAuthMethod;
  apiKey: string;
  baseUrl: string | null;
  modelIds?: string[];
  oauthCredentials?: OAuthCredentials | null;
};

/** The person's provider credentials, without their secrets. */
export async function listProviderCredentials(connection: ApiConnection) {
  return normalizeCredentials(
    await apiRequest<unknown>(connection, "/providers/credentials"),
  );
}

/** One model offered, as the API ranks it: what models.dev says of it. */
export type RecommendationCandidate = {
  providerId: string;
  modelId: string;
  name: string;
  releaseDate?: string;
  /** USD per million tokens. */
  cost: { input: number | null; output: number | null; cacheRead?: number | null };
};

/**
 * The API's ranking of the models offered (benchmarks, the person's usage):
 * it keeps no catalog, so it ranks the one the engine gives.
 */
export function fetchModelRecommendations(
  connection: ApiConnection,
  input: { connected: string[]; models: RecommendationCandidate[] },
) {
  return apiRequest<ModelRecommendations>(
    connection,
    "/providers/recommendations",
    {
      body: JSON.stringify(input),
      method: "POST",
      signal: AbortSignal.timeout(10_000),
    },
  );
}

export function saveProviderCredential(
  connection: ApiConnection,
  input: SaveProviderCredentialInput,
) {
  return apiRequest<ProviderCredentialSummary>(
    connection,
    "/providers/credentials",
    {
      body: JSON.stringify(input),
      method: "POST",
    },
  );
}

export function saveOAuthCredential(
  connection: ApiConnection,
  input: SaveOAuthCredentialInput,
) {
  return apiRequest<ProviderCredentialSummary>(
    connection,
    "/providers/credentials/oauth",
    {
      body: JSON.stringify(input),
      method: "POST",
    },
  );
}

export function saveLocalProviderCredential(
  connection: ApiConnection,
  input: SaveLocalProviderCredentialInput,
) {
  return apiRequest<ProviderCredentialSummary>(
    connection,
    "/providers/credentials/local",
    {
      body: JSON.stringify(input),
      method: "POST",
    },
  );
}

export function deleteProviderCredential(
  connection: ApiConnection,
  input: DeleteProviderCredentialInput,
) {
  return apiRequest<void>(connection, `/providers/credentials/${input.id}`, {
    method: "DELETE",
  });
}

export function resolveProviderCredential(
  connection: ApiConnection,
  input: { providerId: string; label?: string },
) {
  return apiRequest<ResolvedCredential>(
    connection,
    "/providers/credentials/resolve",
    {
      body: JSON.stringify(input),
      method: "POST",
    },
  );
}

export function listProjectMemories(
  connection: ApiConnection,
  projectId: string,
) {
  return apiRequest<ProjectMemoryRecord[]>(
    connection,
    `/projects/${encodeURIComponent(projectId)}/agent-memories`,
    { signal: AbortSignal.timeout(1_500) },
  );
}

export function saveProjectMemory(
  connection: ApiConnection,
  projectId: string,
  candidate: ProjectMemoryCandidate,
) {
  return apiRequest<ProjectMemoryRecord>(
    connection,
    `/projects/${encodeURIComponent(projectId)}/agent-memories`,
    {
      body: JSON.stringify(candidate),
      method: "POST",
      signal: AbortSignal.timeout(1_500),
    },
  );
}

/** Light summaries of a project's stories (no activities or runs). */
export function listProjectUserStories(
  connection: ApiConnection,
  projectId: string,
) {
  const query = new URLSearchParams({ projectId, view: "summary" });
  return apiRequest<unknown>(connection, `/projects/user-stories?${query}`, {
    signal: AbortSignal.timeout(8_000),
  });
}

export function getProjectUserStory(connection: ApiConnection, id: string) {
  return apiRequest<unknown>(
    connection,
    `/projects/user-stories/${encodeURIComponent(id)}`,
    { signal: AbortSignal.timeout(8_000) },
  );
}

/** A call to the account's API, its answer unwrapped (`data`, transformers). */
export async function apiRequest<T>(
  connection: ApiConnection,
  path: string,
  init?: RequestInit,
) {
  const headers = new Headers(init?.headers);
  headers.set("Accept", "application/json");
  headers.set("Content-Type", "application/json");
  const authorization = authorizationHeader(connection);
  if (authorization) headers.set("Authorization", authorization);

  const response = await fetch(`${connection.url.replace(/\/$/, "")}${path}`, {
    ...init,
    headers,
  });

  if (!response.ok)
    throw Object.assign(new Error(await responseMessage(response)), {
      status: response.status,
    });
  if (response.status === 204) return undefined as T;
  const json = (await response.json()) as ApiResponse<T> | T;
  return transformerValue(responseData(json)) as T;
}

function authorizationHeader(connection: ApiConnection) {
  if (!connection.token) return undefined;
  return `Bearer ${connection.token}`;
}

async function responseMessage(response: Response) {
  try {
    const body = await response.json();
    if (typeof body.message === "string") return body.message;
    if (typeof body.error === "string") return body.error;
  } catch {
    return `Request failed with status ${response.status}`;
  }
  return `Request failed with status ${response.status}`;
}

function responseData<T>(value: ApiResponse<T> | T) {
  if (isRecord(value) && "data" in value) return value.data;
  return value;
}

function transformerValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(transformerValue);
  if (!isRecord(value)) return value;
  if ("data" in value) return transformerValue(value.data);
  if (!Array.isArray(value.transformerData)) return value;
  return transformerValue(value.transformerData[0]);
}

function normalizeCredentials(value: unknown) {
  if (!Array.isArray(value)) return [];
  const credentials: ProviderCredentialSummary[] = [];
  for (const item of value) {
    const credential = normalizeCredential(item);
    if (credential) credentials.push(credential);
  }
  return credentials;
}

function normalizeCredential(
  value: unknown,
): ProviderCredentialSummary | undefined {
  const credential = transformerValue(value);
  if (!isRecord(credential)) return undefined;

  const normalized = {
    id: stringField(credential, "id"),
    userId: stringField(credential, "userId", "user_id"),
    providerId: stringField(credential, "providerId", "provider_id"),
    label: stringField(credential, "label"),
    authMethod: authMethodField(credential),
    baseUrl: nullableStringField(credential, "baseUrl", "base_url"),
    modelIds: stringArrayField(credential, "modelIds", "model_ids"),
    accountId: nullableStringField(credential, "accountId", "account_id"),
    expiresAt: nullableStringField(credential, "expiresAt", "expires_at"),
    createdAt: stringField(credential, "createdAt", "created_at"),
    updatedAt: nullableStringField(credential, "updatedAt", "updated_at"),
  };
  if (!normalized.id || !normalized.providerId) return undefined;
  return normalized;
}

function stringField(value: Record<string, unknown>, ...keys: string[]) {
  const field = firstField(value, keys);
  return typeof field === "string" ? field : "";
}

function stringArrayField(value: Record<string, unknown>, ...keys: string[]) {
  const field = firstField(value, keys);
  return Array.isArray(field)
    ? field.filter((item): item is string => typeof item === "string")
    : [];
}

function nullableStringField(
  value: Record<string, unknown>,
  ...keys: string[]
) {
  const field = firstField(value, keys);
  return typeof field === "string" ? field : null;
}

function authMethodField(value: Record<string, unknown>): "api-key" | "oauth" {
  const field = stringField(value, "authMethod", "auth_method");
  return field === "oauth" ? "oauth" : "api-key";
}

function firstField(value: Record<string, unknown>, keys: string[]) {
  return keys.map((key) => value[key]).find((field) => field !== undefined);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object";
}
