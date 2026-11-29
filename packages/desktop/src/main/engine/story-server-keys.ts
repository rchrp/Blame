// The model key a story placed on a server uses: this computer's own, for
// the provider and label the story was given, handed over when the
// server's engine asks for it. The server keeps it sealed with its own key
// (server-desktop-services.ts), so its turns go on while this computer
// sleeps, and takes it again from here whenever it changed.
//
// Only API keys go: a subscription (the ChatGPT sign-in, the Claude Code
// bridge) stays on this computer, and so do the app's Blame token and its
// GitHub token.

import type { DeviceCredential } from "@blame/agent-runtime";

/** The providers a story on a server cannot use yet. */
export const subscriptionProviders: ReadonlySet<string> = new Set([
  "chatgpt",
  "claude-code",
]);

export type ServerKeyDeps = {
  /** This computer's own keys (its keychain). */
  device?: (input: {
    providerId: string;
    label?: string;
  }) => Promise<DeviceCredential | null | undefined>;
  /** The windows' API, for the keys the account keeps. */
  api(): { url: string; token: string } | undefined;
  fetch?: typeof fetch;
};

/** The API key a server may have for a story there, or null. */
export async function keyForServer(
  input: unknown,
  deps: ServerKeyDeps,
): Promise<DeviceCredential | null> {
  const { providerId, label } = (input ?? {}) as {
    providerId?: unknown;
    label?: unknown;
  };
  if (typeof providerId !== "string" || !providerId) return null;
  if (subscriptionProviders.has(providerId)) return null;
  const wanted = {
    providerId,
    ...(typeof label === "string" && label ? { label } : {}),
  };
  const found =
    (await deps.device?.(wanted).catch(() => null)) ??
    (await accountKey(wanted, deps));
  if (!found?.apiKey || found.authMethod === "oauth" || found.oauthCredentials)
    return null;
  return {
    id: found.id,
    providerId: found.providerId,
    label: found.label,
    authMethod: "api-key",
    apiKey: found.apiKey,
    baseUrl: found.baseUrl ?? null,
    ...(found.modelIds?.length ? { modelIds: found.modelIds } : {}),
  };
}

async function accountKey(
  wanted: { providerId: string; label?: string },
  deps: ServerKeyDeps,
): Promise<DeviceCredential | null> {
  const api = deps.api();
  if (!api) return null;
  try {
    const response = await (deps.fetch ?? fetch)(
      `${api.url}/providers/credentials/resolve`,
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Bearer ${api.token}`,
        },
        body: JSON.stringify(wanted),
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!response.ok) return null;
    const body = (await response.json()) as { data?: unknown };
    return ((body.data ?? body) as DeviceCredential | null) ?? null;
  } catch {
    return null;
  }
}

type KeyServer = {
  call(
    method: "providers" | "saveCredential" | "deleteCredential",
    input: unknown,
  ): Promise<unknown>;
};

/** The model keys a server keeps for its agents (no secret in them). */
export async function serverKeys(server: KeyServer) {
  const answer = (await server.call("providers", {})) as {
    credentials?: Array<{
      id: string;
      providerId: string;
      label: string;
      baseUrl: string | null;
      storage?: string;
    }>;
  };
  return (answer.credentials ?? [])
    .filter((credential) => credential.storage === "device")
    .map(({ id, providerId, label, baseUrl }) => ({
      id,
      providerId,
      label,
      baseUrl,
    }));
}

/** A model key entered here for a server: it is kept there, sealed, never here. */
export async function saveServerKey(
  server: KeyServer,
  input: {
    providerId: string;
    apiKey: string;
    label?: string;
    baseUrl?: string;
  },
) {
  await server.call("saveCredential", { ...input, storage: "device" });
  return serverKeys(server);
}

export async function removeServerKey(server: KeyServer, id: string) {
  await server.call("deleteCredential", { id });
  return serverKeys(server);
}
