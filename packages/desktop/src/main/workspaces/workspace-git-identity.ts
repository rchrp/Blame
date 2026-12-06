import { createHash } from "node:crypto";

/** Runs git in the repository and gives its standard output. */
export type GitRunner = (args: string[]) => Promise<string>;

/**
 * What tells the account which project a folder's code belongs to.
 *
 * `keys` are what stays true of the same code on any computer, each hashed:
 * - `root:` the first commit of the main line (HEAD's and the default
 *   remote branch's), the same whatever the clone, protocol or remotes;
 * - `origin:` the address of the `origin` remote (or of the only remote);
 * - `remote:` the address of every remote, `origin` included.
 * An address keeps the host and path only, so SSH and HTTPS clones, users,
 * ports and `.git` endings agree.
 *
 * `fingerprint` is what versions before 2026-12 sent: every remote URL as
 * written, or else every root commit. It is kept as is so the projects they
 * made are still found.
 */
export type GitRepositoryIdentity = {
  fingerprint: string | null;
  keys: string[];
  /**
   * The repositories of its remotes on GitHub, in their own case, the
   * `origin` first: what the project's GitHub repository is linked from.
   */
  github: GithubRepository[];
};

export type GithubRepository = { owner: string; name: string };

type Remote = { name: string; url: string };

export async function readGitRepositoryIdentity(
  git: GitRunner,
): Promise<GitRepositoryIdentity> {
  const remotes = await gitRemotes(git);
  const keys = new Set<string>();
  for (const root of await mainLineRoots(git)) keys.add(key("root", root));
  const origin = originRemote(remotes);
  const github = new Map<string, GithubRepository>();
  for (const remote of [...remotes].sort(
    (a, b) => Number(b.name === origin) - Number(a.name === origin),
  )) {
    const address = repositoryAddress(remote.url);
    if (!address) continue;
    keys.add(key("remote", address));
    if (remote.name === origin) keys.add(key("origin", address));
    const repository = githubRepository(remote.url);
    if (repository && !github.has(address)) github.set(address, repository);
  }
  return {
    fingerprint: await legacyFingerprint(git, remotes),
    keys: [...keys].sort(),
    github: [...github.values()],
  };
}

/** The `owner/name` of a remote on GitHub, as the remote writes them. */
export function githubRepository(url: string): GithubRepository | undefined {
  const location = remoteLocation(url);
  if (location?.host !== "github.com") return undefined;
  const [owner, name, ...rest] = location.path.split("/");
  if (rest.length > 0 || !owner || !name) return undefined;
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/.test(owner))
    return undefined;
  if (!/^(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/.test(name)) return undefined;
  return { owner, name };
}

/**
 * The host and path of a remote, lower case, without scheme, user, port or
 * `.git`; nothing for a remote on this computer, whose path says nothing
 * about the code elsewhere.
 */
export function repositoryAddress(url: string): string | undefined {
  const location = remoteLocation(url);
  if (!location) return undefined;
  const { host, path } = azureAddress(
    location.host,
    location.path.toLowerCase(),
  );
  return path ? `${host}/${path}` : undefined;
}

/** A remote's host, lower case, and path, in its own case. */
function remoteLocation(url: string) {
  const value = url.trim();
  if (!value) return undefined;
  let host: string;
  let path: string;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    let parsed: URL;
    try {
      parsed = new URL(value.replace(/^[a-z0-9+.-]*\+?ssh:/i, "ssh:"));
    } catch {
      return undefined;
    }
    if (parsed.protocol === "file:" || !parsed.hostname) return undefined;
    host = parsed.hostname;
    path = safeDecode(parsed.pathname);
  } else {
    // scp-like `user@host:path`; a one-letter "host" is a Windows drive.
    const scp = value.match(/^(?:[^@/\\]+@)?([^:/\\]{2,}):(?!\/\/)(.+)$/);
    if (!scp) return undefined;
    host = scp[1];
    path = scp[2];
  }
  host = canonicalHost(host.toLowerCase().replace(/^www\./, ""));
  path = path
    .replace(/\\/g, "/")
    .replace(/^[/~]+/, "")
    .replace(/\/+/g, "/")
    .replace(/\/+$/, "")
    .replace(/(\.git)+$/i, "")
    .replace(/\/+$/, "");
  return path ? { host, path } : undefined;
}

const forges = ["github.com", "gitlab.com", "bitbucket.org", "codeberg.org"];

// SSH config aliases (`github.com-work`) and the forges' SSH-over-443 hosts.
function canonicalHost(host: string) {
  for (const forge of forges) {
    if (
      host === forge ||
      host === `ssh.${forge}` ||
      host === `altssh.${forge}` ||
      host.startsWith(`${forge}-`) ||
      host.startsWith(`${forge}_`)
    )
      return forge;
  }
  return host;
}

// Azure DevOps writes one repository three ways.
function azureAddress(host: string, path: string) {
  if (host === "ssh.dev.azure.com" || host === "vs-ssh.visualstudio.com") {
    return { host: "dev.azure.com", path: path.replace(/^v3\//, "") };
  }
  if (host === "dev.azure.com") {
    return { host, path: path.replace("/_git/", "/") };
  }
  const legacy = host.match(/^([^.]+)\.visualstudio\.com$/);
  if (legacy) {
    const rest = path
      .replace(/^defaultcollection\//, "")
      .replace("/_git/", "/");
    return { host: "dev.azure.com", path: `${legacy[1]}/${rest}` };
  }
  return { host, path };
}

function safeDecode(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function originRemote(remotes: Remote[]) {
  const names = new Set(remotes.map(({ name }) => name));
  if (names.has("origin")) return "origin";
  return names.size === 1 ? [...names][0] : undefined;
}

async function gitRemotes(git: GitRunner): Promise<Remote[]> {
  const stdout = await git([
    "config",
    "--get-regexp",
    "^remote\\..*\\.url$",
  ]).catch(() => "");
  return stdout.split("\n").flatMap((line) => {
    // Split as earlier versions did, so the legacy fingerprint stays equal.
    const [variable, url] = line.trim().split(/\s+/, 2);
    const name = variable?.match(/^remote\.(.+)\.url$/)?.[1];
    return name && url ? [{ name, url }] : [];
  });
}

/**
 * The first commit of HEAD's main line and of the default remote branch's:
 * following first parents leaves out histories merged in from elsewhere. A
 * shallow clone has no true first commit, so it gives none.
 */
async function mainLineRoots(git: GitRunner) {
  const shallow = await git(["rev-parse", "--is-shallow-repository"]).catch(
    () => "",
  );
  if (shallow.trim() === "true") return [];
  const starts = ["HEAD"];
  const defaultBranch = (
    await git(["symbolic-ref", "-q", "refs/remotes/origin/HEAD"]).catch(
      () => "",
    )
  ).trim();
  if (defaultBranch) starts.push(defaultBranch);
  const roots = new Set<string>();
  for (const start of starts) {
    const stdout = await git([
      "rev-list",
      "--first-parent",
      "--max-parents=0",
      start,
      "--",
    ]).catch(() => "");
    for (const line of stdout.split("\n")) {
      if (/^[0-9a-f]{40,64}$/.test(line.trim())) roots.add(line.trim());
    }
  }
  return [...roots];
}

function key(kind: "origin" | "remote" | "root", value: string) {
  return `${kind}:${createHash("sha256").update(value).digest("hex").slice(0, 40)}`;
}

// Unchanged from the fingerprint of earlier versions: any change here would
// lose the projects they made.
async function legacyFingerprint(git: GitRunner, remotes: Remote[]) {
  const remoteUrls = remotes
    .map(({ url }) => url)
    .filter(Boolean)
    .map(legacyRemoteUrl)
    .sort();
  if (remoteUrls.length > 0) {
    return legacyValue(["remotes", ...remoteUrls]);
  }
  const stdout = await git(["rev-list", "--max-parents=0", "HEAD"]).catch(
    () => "",
  );
  const rootCommits = stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .sort();
  if (rootCommits.length > 0) {
    return legacyValue(["root-commits", ...rootCommits]);
  }
  return null;
}

/** A remote URL as earlier versions wrote it in fingerprints and status. */
export function legacyRemoteUrl(value: string) {
  const trimmed = value.trim().replace(/\.git$/, "");
  const sshMatch = trimmed.match(/^([^@]+@[^:]+):(.+)$/);
  if (sshMatch) {
    return `ssh://${sshMatch[1]}/${sshMatch[2]}`.toLowerCase();
  }
  try {
    const url = new URL(trimmed);
    url.username = "";
    url.password = "";
    url.hash = "";
    url.search = "";
    return url.toString().replace(/\/$/, "").toLowerCase();
  } catch {
    return trimmed.toLowerCase();
  }
}

function legacyValue(parts: string[]) {
  return `git:${createHash("sha256").update(parts.join("\n")).digest("hex")}`;
}
