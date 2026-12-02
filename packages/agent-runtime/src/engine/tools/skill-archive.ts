// Reading the files of a GitHub repository at one commit from the single
// archive GitHub serves (codeload.github.com), for skill installs. One request
// instead of one per folder and file: large skills (a library of hundreds of
// files) stay well under GitHub's API rate limit.
//
// The archive is a gzipped tar. Only regular files and folders are kept:
// links are skipped, never followed, as the per-file API did.

import { gunzipSync } from "node:zlib";

const maxArchiveBytes = 64 * 1024 * 1024;
const maxUnpackedBytes = 256 * 1024 * 1024;

export type ArchiveTree = {
  /** Every file of the repository, by path from its root, with its size. */
  files: Map<string, number>;
  folders: Set<string>;
  /** The content of the files under the folder asked for. */
  data: Map<string, Buffer>;
};

/** Downloads `owner/repo` at `ref` and keeps the data of files under `keep`. */
export async function fetchArchive(
  owner: string,
  repo: string,
  ref: string,
  keep: string,
  fetchImplementation: typeof fetch,
): Promise<ArchiveTree> {
  const url = `https://codeload.github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/tar.gz/${encodeURIComponent(ref)}`;
  const response = await fetchImplementation(url, {
    headers: { "user-agent": "Blame" },
  });
  if (response.status === 404)
    throw new Error(
      "GitHub has no such repository or path (or it is private).",
    );
  if (response.status === 403 || response.status === 429)
    throw new Error(
      "GitHub refused the request (rate limit); try again in a few minutes.",
    );
  if (!response.ok) throw new Error(`GitHub answered ${response.status}.`);
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (declared > maxArchiveBytes) throw tooLarge();
  const packed = Buffer.from(await response.arrayBuffer());
  if (packed.length > maxArchiveBytes) throw tooLarge();
  let tar: Buffer;
  try {
    tar =
      packed[0] === 0x1f && packed[1] === 0x8b
        ? gunzipSync(packed, { maxOutputLength: maxUnpackedBytes })
        : packed;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE")
      throw tooLarge();
    throw new Error("GitHub sent an archive that could not be read.", {
      cause: error,
    });
  }
  return readTar(tar, keep);
}

function tooLarge() {
  return new Error(
    `The repository is larger than ${maxArchiveBytes / 1024 / 1024} MB; it cannot be read in one archive.`,
  );
}

export function readTar(tar: Buffer, keep: string): ArchiveTree {
  const tree: ArchiveTree = {
    files: new Map(),
    folders: new Set([""]),
    data: new Map(),
  };
  const prefix = keep ? `${keep}/` : "";
  let longName: string | undefined;
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const size = parseInt(field(header, 124, 12).trim() || "0", 8);
    if (!Number.isFinite(size) || size < 0)
      throw new Error("GitHub sent an archive that could not be read.");
    const type = String.fromCharCode(header[156] ?? 0);
    const body = tar.subarray(offset + 512, offset + 512 + size);
    offset += 512 + Math.ceil(size / 512) * 512;
    if (type === "x") {
      longName = paxPath(body) ?? longName;
      continue;
    }
    if (type === "L") {
      longName = body.toString("utf8").replace(/\0.*$/s, "");
      continue;
    }
    if (type === "g") continue;
    const ustarPrefix = field(header, 345, 155);
    const name =
      longName ??
      (ustarPrefix
        ? `${ustarPrefix}/${field(header, 0, 100)}`
        : field(header, 0, 100));
    longName = undefined;
    // GitHub puts everything under one `owner-repo-commit/` folder.
    const path = name.split("/").slice(1).filter(Boolean).join("/");
    if (!path || path.split("/").some((part) => part.startsWith(".git")))
      continue;
    if (type === "5") {
      tree.folders.add(path);
      continue;
    }
    if (type !== "0" && type !== "\0") continue;
    tree.files.set(path, size);
    const parts = path.split("/");
    for (let index = 1; index < parts.length; index++)
      tree.folders.add(parts.slice(0, index).join("/"));
    if (path.startsWith(prefix)) tree.data.set(path, Buffer.from(body));
  }
  return tree;
}

function field(header: Buffer, start: number, length: number) {
  const raw = header.subarray(start, start + length);
  const end = raw.indexOf(0);
  return raw.subarray(0, end === -1 ? length : end).toString("utf8");
}

// A pax header holds "<length> key=value\n" records; `path` names the entry.
function paxPath(body: Buffer) {
  for (const record of body.toString("utf8").split("\n")) {
    const match = /^\d+ path=(.*)$/s.exec(record);
    if (match) return match[1];
  }
  return undefined;
}
