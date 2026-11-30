import type { DockerHost } from "@blame/preview-runtime/compose";
import { LocalPreviewError } from "./local-preview-files.ts";

// The container user that is the worktree's owner, as which project code
// runs: what it writes then belongs to the person, and Blame and the agents
// can edit it. Docker decides which user that is:
//
// - Regular Docker, and the Blame Runtime's, keeps ids as they are: the
//   owner's own.
// - Rootless Docker runs as the person, whom its containers see as root.
//   Any other container user is a subordinate id of theirs (/etc/subuid):
//   for the worktree it is somebody else, who may only read it.
// - A daemon with `userns-remap` gives every container user, root included,
//   a subordinate id. Unless its mapping covers the owner, no container
//   user can write to the worktree.

export type ContainerUser = { uid: number; gid: number };

export type LocalContainerUser = {
  user: ContainerUser;
  /** Whether Docker maps container users to other ids of the host. */
  remapsUsers: boolean;
};

export type DockerUserMapping = "none" | "rootless" | "userns-remap";

const mappingKeptMs = 5 * 60_000;
const probeImage = "busybox:1.37.0";
// How a container sees an owner its mapping does not cover.
const unmappedId = 65_534;

type KnownMapping = { mapping: DockerUserMapping; readAt: number };
const known = new WeakMap<DockerHost, KnownMapping>();
const reading = new WeakMap<
  DockerHost,
  Promise<DockerUserMapping | undefined>
>();
const remappedUsers = new WeakMap<
  DockerHost,
  Map<string, LocalContainerUser>
>();

export async function localContainerUser(
  host: DockerHost,
  worktree: string,
  owner: ContainerUser,
  platform: NodeJS.Platform = process.platform,
): Promise<LocalContainerUser> {
  // On macOS and Windows, Docker is the Blame Runtime's own: regular.
  const mapping =
    platform === "linux" ? await dockerUserMapping(host) : undefined;
  if (mapping === "rootless")
    return { user: { uid: 0, gid: 0 }, remapsUsers: true };
  if (mapping === "userns-remap") return remappedUser(host, worktree, owner);
  return { user: owner, remapsUsers: false };
}

/**
 * How the Docker that runs previews maps container users, from the daemon
 * the preview's own commands reach (the same context or DOCKER_HOST). The
 * answer is kept for a few minutes, and past that for as long as Docker
 * does not give another: a moment without an answer must not recreate
 * every container as another user. Undefined: Docker never said.
 */
export async function dockerUserMapping(
  host: DockerHost,
  now = Date.now(),
): Promise<DockerUserMapping | undefined> {
  const last = known.get(host);
  if (last && now - last.readAt < mappingKeptMs) return last.mapping;
  let read = reading.get(host);
  if (!read) {
    read = readMapping(host).finally(() => reading.delete(host));
    reading.set(host, read);
  }
  const mapping = await read;
  if (!mapping) return last?.mapping;
  known.set(host, { mapping, readAt: now });
  return mapping;
}

async function readMapping(host: DockerHost) {
  const result = await host
    .run("docker", ["info", "--format", "{{json .SecurityOptions}}"], {
      timeoutMs: 15_000,
    })
    .catch(() => undefined);
  return result?.exitCode === 0 ? parseUserMapping(result.stdout) : undefined;
}

/** From `docker info`'s SecurityOptions, such as `["name=rootless"]`. */
export function parseUserMapping(
  output: string,
): DockerUserMapping | undefined {
  let options: unknown;
  try {
    options = JSON.parse(output);
  } catch {
    return undefined;
  }
  if (!Array.isArray(options)) return undefined;
  const names = new Set(
    options.map((option) =>
      String(option)
        .split(",")[0]!
        .replace(/^name=/, ""),
    ),
  );
  if (names.has("rootless")) return "rootless";
  return names.has("userns") ? "userns-remap" : "none";
}

// With userns-remap, a container tells which of its users the worktree's
// owner is, and whether the owner's own ids, used until now, can write
// there anyway (a folder open to everyone, an ACL). One that cannot be
// asked changes nothing.
async function remappedUser(
  host: DockerHost,
  worktree: string,
  owner: ContainerUser,
): Promise<LocalContainerUser> {
  const found = remappedUsers.get(host) ?? new Map();
  remappedUsers.set(host, found);
  const kept = found.get(worktree);
  if (kept) return kept;
  const asOwner = { user: owner, remapsUsers: false };
  const result = await host
    .run(
      "docker",
      [
        "run",
        "--rm",
        "--network",
        "none",
        "--user",
        `${owner.uid}:${owner.gid}`,
        "-v",
        `${worktree}:/w`,
        probeImage,
        "sh",
        "-c",
        probeScript,
      ],
      { timeoutMs: 2 * 60_000 },
    )
    .catch(() => undefined);
  const seen = /^owner (\d+) (\d+) (writable|readonly)$/m.exec(
    result?.exitCode === 0 ? result.stdout : "",
  );
  if (!seen) return asOwner;
  const [uid, gid] = [Number(seen[1]), Number(seen[2])];
  if (uid === unmappedId && seen[3] === "readonly")
    throw new LocalPreviewError(
      "preview_docker_userns_remap",
      usernsRemapMessage,
    );
  const user =
    uid === unmappedId
      ? asOwner
      : // Any group of the container does: the owner's rights are enough.
        { user: { uid, gid: gid === unmappedId ? 0 : gid }, remapsUsers: true };
  found.set(worktree, user);
  return user;
}

// BusyBox's `test -w` reads the mode bits only, not an ACL: write a file.
const probeScript = `printf 'owner %s ' "$(stat -c '%u %g' /w)"
file="/w/.blame-write-check.$$"
if (: >"$file") 2>/dev/null; then rm -f "$file"; echo writable; else echo readonly; fi`;

/**
 * Who the dependencies of a preview run as where Docker maps users, and who
 * the story's own volumes go to. With the containers' root as the project
 * user, who uses any volume, they keep the ids they always had. Any other
 * project user shares both with them, as it could not use their volumes.
 */
export function remappedDependencyUser(
  owner: ContainerUser,
  user: ContainerUser,
): ContainerUser {
  return user.uid === 0 ? owner : user;
}

/** Says what is wrong with Docker: the project's setup is not at fault. */
export const usernsRemapMessage =
  "The Docker that runs this preview uses userns-remap: its containers run as other users of its computer, which cannot write to the story's files. The project's setup is not the cause and needs no change. Use rootless Docker, or a Docker without userns-remap (the `userns-remap` setting of its daemon.json), then start the preview again.";
