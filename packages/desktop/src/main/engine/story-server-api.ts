// The API a Blame server's engine works for, when the app connects to it.

import type { StoryServer } from "./story-server.ts";

/** The windows' API, local or the account's, when signed in. */
export type WindowsApi = { url: string; token: string };

/**
 * The server's engine works for the windows' API with a token minted for
 * it (never the app's own): this computer's API without an account,
 * through an SSH tunnel, or the account's, directly. Signed out, it is
 * told it has none.
 */
export async function connectServerApi(
  server: StoryServer,
  api: WindowsApi | undefined,
) {
  if (!server.info) return;
  if (!api) {
    await server.call("connect", { api: null });
    return;
  }
  const minted = await fetch(
    `${api.url}/account/servers/${encodeURIComponent(server.info.id)}/token`,
    {
      method: "POST",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${api.token}`,
      },
    },
  );
  if (!minted.ok)
    throw new Error(
      `The API did not give the server a token (${minted.status}).`,
    );
  const { token } = (await minted.json()) as { token: string };
  const url = loopback(api.url) ? await tunnel(server, api.url) : api.url;
  await server.call("connect", { api: { url, token } });
}

/** This computer's API, as the server reaches it: an SSH tunnel and its relay. */
async function tunnel(server: StoryServer, url: string) {
  const port = Number(new URL(url).port);
  const remote = await server.forwards.reverse(port);
  const relayed = await server.request<{ url: string }>("server.clientApi", {
    port: remote,
  });
  return relayed.url;
}

/** This computer's own API, which a server reaches only through SSH. */
function loopback(url: string) {
  try {
    return ["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname);
  } catch {
    return false;
  }
}
