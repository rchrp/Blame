// What an app still does for a Blame server on another computer: its
// screen (a link to open, a page to render, the app itself), and the GitHub
// tools it calls itself. Never a secret: the keys kept on this computer and
// its GitHub token stay here, and the server uses its own
// (server-desktop-services.ts). Whatever is not listed is refused as
// `client_away`, and the server does without the app. A story placed on a
// server is the one exception: it gets its model's API key
// (story-server-keys.ts).

export const remoteAppServices: ReadonlySet<string> = new Set([
  "openExternal",
  "renderWebPage",
  "githubMcpTools",
  "githubMcpCall",
  "blameApp",
]);
