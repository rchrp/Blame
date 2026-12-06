/**
 * What a person pastes to clone a repository: an HTTPS address, an SSH one
 * (`ssh://git@host/owner/repo.git` or the short `git@host:owner/repo.git`).
 * Shared by the clone dialog, which checks it as it is typed, and the desktop
 * app, which checks it again before it runs Git.
 */
export type RepositoryUrl = {
  /** The address as Git gets it. */
  url: string;
  transport: "https" | "ssh";
  host: string;
  /** Where it would be cloned by default: the repository's name. */
  folderName: string;
};

export type RepositoryUrlResult =
  { ok: true; value: RepositoryUrl } | { ok: false; error: string };

export function parseRepositoryUrl(input: string): RepositoryUrlResult {
  const url = input.trim();
  if (!url) return { ok: false, error: "Enter a repository address." };
  if (/\s/.test(url)) return { ok: false, error: "An address has no spaces." };
  if (url.startsWith("-")) return invalid();

  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//
    .exec(url)?.[1]
    ?.toLowerCase();
  if (scheme === "https") return parseHttps(url);
  if (scheme === "ssh") return parseSsh(url);
  if (scheme === "http") {
    return {
      ok: false,
      error: "Use https:// instead of http://, or an SSH address.",
    };
  }
  if (scheme) {
    return {
      ok: false,
      error: "Blame clones from https:// and ssh:// addresses.",
    };
  }
  return parseScp(url);
}

function parseHttps(url: string): RepositoryUrlResult {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return invalid();
  }
  if (parsed.username || parsed.password) {
    return {
      ok: false,
      error:
        "Remove the user and password from the address. Sign in with GitHub, or use an SSH address.",
    };
  }
  const folderName = repositoryFolderName(parsed.pathname);
  if (!parsed.hostname || !folderName) return invalid();
  return {
    ok: true,
    value: { url, transport: "https", host: parsed.hostname, folderName },
  };
}

function parseSsh(url: string): RepositoryUrlResult {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return invalid();
  }
  // A password has no place in an SSH address: keys do the work.
  if (parsed.password) return invalid();
  const folderName = repositoryFolderName(parsed.pathname);
  if (!parsed.hostname || !folderName) return invalid();
  return {
    ok: true,
    value: { url, transport: "ssh", host: parsed.hostname, folderName },
  };
}

// `git@github.com:owner/repo.git`. A single letter before the colon is a
// Windows drive, not a host.
function parseScp(url: string): RepositoryUrlResult {
  const match =
    /^(?:[A-Za-z0-9._-]+@)?([A-Za-z0-9][A-Za-z0-9.-]+):([^\\]+)$/.exec(url);
  if (!match) return invalid();
  const folderName = repositoryFolderName(match[2]);
  if (!folderName) return invalid();
  return {
    ok: true,
    value: { url, transport: "ssh", host: match[1], folderName },
  };
}

/** `owner/repo.git` → `repo`, in a form every file system accepts. */
export function repositoryFolderName(path: string) {
  const last = path
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .pop()
    ?.replace(/\.git$/i, "");
  const name = (last ?? "")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[._-]+|[._-]+$/g, "");
  return name.slice(0, 100);
}

function invalid(): RepositoryUrlResult {
  return {
    ok: false,
    error:
      "This does not look like a repository address. Try https://github.com/owner/repo.git or git@github.com:owner/repo.git.",
  };
}
