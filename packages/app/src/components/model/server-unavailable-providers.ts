/**
 * What a story on a Blame server cannot use yet: a subscription signs in on
 * this computer, and only API keys go to a server.
 */
export const serverUnavailableProviders: ReadonlyMap<string, string> = new Map([
  [
    "claude-code",
    "The Claude Code bridge runs on this computer only: a story on a server needs an API key.",
  ],
  [
    "chatgpt",
    "A ChatGPT subscription is used from this computer only: a story on a server needs an API key.",
  ],
])
