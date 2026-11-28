// How a Blame server encrypts what it keeps secret (the preview variables
// people set on it): AES-256-GCM with a key of its own, in a 0600 file of its
// data folder. A headless Linux server has no keychain for safeStorage. The
// values stay out of the files that hold them, and out of a copy of those
// files; someone who can read the server's data folder as its user reads
// the key too.

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SecretStorage } from "../main/preview-environment/variables-store.ts";

const version = 1;

export function fileSecretStorage(directory: string): SecretStorage {
  let key: Buffer | undefined;
  const secretKey = () =>
    (key ??= readOrCreateKey(join(directory, "secrets.key")));
  return {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async (value) => {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", secretKey(), iv);
      const sealed = Buffer.concat([
        cipher.update(value, "utf8"),
        cipher.final(),
      ]);
      return Buffer.concat([
        Buffer.from([version]),
        iv,
        cipher.getAuthTag(),
        sealed,
      ]);
    },
    decryptStringAsync: async (value) => {
      if (value[0] !== version || value.length < 29)
        throw new Error("This secret was not sealed by this Blame server.");
      const decipher = createDecipheriv(
        "aes-256-gcm",
        secretKey(),
        value.subarray(1, 13),
      );
      decipher.setAuthTag(value.subarray(13, 29));
      return {
        result: Buffer.concat([
          decipher.update(value.subarray(29)),
          decipher.final(),
        ]).toString("utf8"),
      };
    },
  };
}

function readOrCreateKey(path: string) {
  try {
    const stored = readFileSync(path);
    if (stored.length === 32) return stored;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const created = randomBytes(32);
  mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
  // `wx`: two servers never write two keys.
  writeFileSync(path, created, { mode: 0o600, flag: "wx" });
  return created;
}
