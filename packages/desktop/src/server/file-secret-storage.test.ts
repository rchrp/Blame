import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileSecretStorage } from "./file-secret-storage.ts";

test("a server's secrets need its key, kept 0600 in its data folder", async () => {
  const directory = await mkdtemp(join(tmpdir(), "blame-secrets-"));
  try {
    const storage = fileSecretStorage(directory);
    assert.equal(await storage.isAsyncEncryptionAvailable(), true);
    const sealed = await storage.encryptStringAsync("sk-live-value");
    assert.ok(!sealed.toString("latin1").includes("sk-live-value"));
    assert.notDeepEqual(
      sealed,
      await storage.encryptStringAsync("sk-live-value"),
    );
    assert.equal(
      (await storage.decryptStringAsync(sealed)).result,
      "sk-live-value",
    );
    // The same folder later: the same key.
    assert.equal(
      (await fileSecretStorage(directory).decryptStringAsync(sealed)).result,
      "sk-live-value",
    );
    assert.deepEqual(await readdir(directory), ["secrets.key"]);
    assert.equal(
      (await stat(join(directory, "secrets.key"))).mode & 0o777,
      0o600,
    );
    assert.equal((await readFile(join(directory, "secrets.key"))).length, 32);
    // Another server's key, or a changed byte, is refused.
    const other = await mkdtemp(join(tmpdir(), "blame-secrets-"));
    await assert.rejects(fileSecretStorage(other).decryptStringAsync(sealed));
    await rm(other, { recursive: true, force: true });
    const tampered = Buffer.from(sealed);
    tampered[tampered.length - 1] ^= 1;
    await assert.rejects(storage.decryptStringAsync(tampered));
    await assert.rejects(
      storage.decryptStringAsync(Buffer.from("plain")),
      /not sealed by this Blame server/,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
