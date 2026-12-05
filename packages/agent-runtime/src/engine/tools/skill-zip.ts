// Reading a skill from a .zip (or Claude's .skill, the same format) or a
// folder the person picked in Settings, into the same tree a GitHub archive
// gives, so a skill is found and checked the same way wherever it comes from.
//
// Only stored and deflated entries are read; links are skipped, never
// followed; encrypted and ZIP64 archives are refused.

import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";

import type { ArchiveTree } from "./skill-archive.js";
import { ignoredSkillEntry } from "./skill-source.js";

const maxArchiveBytes = 64 * 1024 * 1024;
const maxUnpackedBytes = 256 * 1024 * 1024;
const maxEntries = 20_000;

function emptyTree(): ArchiveTree {
  return { files: new Map(), folders: new Set([""]), data: new Map() };
}

function addFile(tree: ArchiveTree, path: string, data: Buffer) {
  tree.files.set(path, data.length);
  tree.data.set(path, data);
  const parts = path.split("/");
  for (let index = 1; index < parts.length; index++)
    tree.folders.add(parts.slice(0, index).join("/"));
}

function cleanPath(name: string) {
  const path = name.replace(/\/+$/, "");
  const parts = path.split("/");
  if (
    !path ||
    path.startsWith("/") ||
    name.includes("\\") ||
    /^[A-Za-z]:/.test(path) ||
    parts.some((part) => part === ".." || part === "." || part === "")
  )
    throw new Error(
      `The archive has an unsafe file path: ${JSON.stringify(name)}.`,
    );
  return parts.some(ignoredSkillEntry) ? undefined : path;
}

export async function readSkillZip(file: string): Promise<ArchiveTree> {
  const info = await lstat(file);
  if (!info.isFile()) throw new Error("Pick a .zip or .skill file.");
  if (info.size > maxArchiveBytes)
    throw new Error(
      `The archive is larger than ${maxArchiveBytes / 1024 / 1024} MB.`,
    );
  return readZip(await readFile(file));
}

export function readZip(zip: Buffer): ArchiveTree {
  const unreadable = () =>
    new Error("This file is not a readable .zip archive.");
  // The end record sits in the last 22 bytes, plus a comment of up to 64 KB.
  let end = -1;
  for (let at = zip.length - 22; at >= Math.max(0, zip.length - 65_557); at--)
    if (zip.readUInt32LE(at) === 0x06054b50) {
      end = at;
      break;
    }
  if (end < 0) throw unreadable();
  const count = zip.readUInt16LE(end + 10);
  const directoryOffset = zip.readUInt32LE(end + 16);
  if (count === 0xffff || directoryOffset === 0xffffffff)
    throw new Error("ZIP64 archives are not supported.");
  if (count > maxEntries) throw new Error("The archive has too many files.");
  const tree = emptyTree();
  let unpacked = 0;
  let at = directoryOffset;
  for (let index = 0; index < count; index++) {
    if (at + 46 > zip.length || zip.readUInt32LE(at) !== 0x02014b50)
      throw unreadable();
    const flags = zip.readUInt16LE(at + 8);
    const method = zip.readUInt16LE(at + 10);
    const packedSize = zip.readUInt32LE(at + 20);
    const size = zip.readUInt32LE(at + 24);
    const nameLength = zip.readUInt16LE(at + 28);
    const extraLength = zip.readUInt16LE(at + 30);
    const commentLength = zip.readUInt16LE(at + 32);
    const unixMode = zip.readUInt32LE(at + 38) >>> 16;
    const localOffset = zip.readUInt32LE(at + 42);
    const name = zip.toString("utf8", at + 46, at + 46 + nameLength);
    at += 46 + nameLength + extraLength + commentLength;
    if (flags & 1) throw new Error("Encrypted archives are not supported.");
    if (size === 0xffffffff || localOffset === 0xffffffff)
      throw new Error("ZIP64 archives are not supported.");
    const path = cleanPath(name);
    if (!path) continue;
    if (name.endsWith("/")) {
      tree.folders.add(path);
      continue;
    }
    // A link is skipped, as a GitHub archive's are.
    if ((unixMode & 0o170000) === 0o120000) continue;
    unpacked += size;
    if (unpacked > maxUnpackedBytes)
      throw new Error("The archive unpacks to more than 256 MB.");
    if (
      localOffset + 30 > zip.length ||
      zip.readUInt32LE(localOffset) !== 0x04034b50
    )
      throw unreadable();
    const dataStart =
      localOffset +
      30 +
      zip.readUInt16LE(localOffset + 26) +
      zip.readUInt16LE(localOffset + 28);
    const packed = zip.subarray(dataStart, dataStart + packedSize);
    if (packed.length !== packedSize) throw unreadable();
    let data: Buffer;
    if (method === 0) data = Buffer.from(packed);
    else if (method === 8) {
      try {
        data = inflateRawSync(packed, { maxOutputLength: Math.max(size, 1) });
      } catch {
        throw unreadable();
      }
    } else throw new Error("The archive uses a compression Blame cannot read.");
    if (data.length !== size) throw unreadable();
    addFile(tree, path, data);
  }
  return tree;
}

/** A folder on disk as a tree, without following links. */
export async function readSkillDirectory(
  directory: string,
  limits = { files: 5000, bytes: maxUnpackedBytes },
): Promise<ArchiveTree> {
  const tree = emptyTree();
  let bytes = 0;
  const walk = async (folder: string, prefix: string) => {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      if (ignoredSkillEntry(entry.name)) continue;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = join(folder, entry.name);
      if (entry.isDirectory()) {
        tree.folders.add(path);
        await walk(full, path);
        continue;
      }
      if (!entry.isFile()) continue;
      if (tree.files.size >= limits.files)
        throw new Error(`The folder holds more than ${limits.files} files.`);
      const data = await readFile(full);
      bytes += data.length;
      if (bytes > limits.bytes)
        throw new Error("The folder is larger than 256 MB.");
      addFile(tree, path, data);
    }
  };
  await walk(directory, "");
  return tree;
}
