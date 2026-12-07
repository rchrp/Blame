import assert from "node:assert/strict";
import test from "node:test";
import { runtimeDownloadBytes } from "./runtime-download-size.ts";

const manifest = JSON.stringify({
  images: {
    aarch64: { size: 952631296, url: "https://cdn.test/a.qcow2" },
    x86_64: { size: 980287488, url: "https://cdn.test/x.qcow2" },
  },
  rootfs: {
    amd64: { size: 490844063, url: "https://cdn.test/w.tar.gz" },
    arm64: { url: "https://cdn.test/wa.tar.gz" },
  },
});

function read(seen: string[]) {
  return (path: string) => {
    seen.push(path);
    return path.endsWith("runtime/macos/manifest.json") ||
      path.endsWith("runtime\\windows\\manifest.json")
      ? manifest
      : undefined;
  };
}

test("says what the Mac's architecture downloads, from the manifest next to the runtime command", () => {
  const seen: string[] = [];
  const env = { BLAME_RUNTIME_BIN_DIR: "/app/runtime/macos/bin", PATH: "/usr/bin" };
  assert.equal(
    runtimeDownloadBytes({ arch: "arm64", env, platform: "darwin", readManifest: read(seen) }),
    952631296,
  );
  assert.equal(seen[0], "/app/runtime/macos/manifest.json");
  assert.equal(
    runtimeDownloadBytes({ arch: "x64", env, platform: "darwin", readManifest: read([]) }),
    980287488,
  );
});

test("says what Windows downloads, and nothing when the release gave no size", () => {
  const env = { BLAME_RUNTIME_BIN_DIR: "C:\\Blame\\resources\\runtime\\windows\\bin", PATH: "" };
  assert.equal(
    runtimeDownloadBytes({ arch: "x64", env, platform: "win32", readManifest: read([]) }),
    490844063,
  );
  assert.equal(
    runtimeDownloadBytes({ arch: "arm64", env, platform: "win32", readManifest: read([]) }),
    undefined,
  );
});

test("never guesses: no manifest, a broken one or Linux give nothing", () => {
  const env = { BLAME_RUNTIME_BIN_DIR: "/app/runtime/macos/bin", PATH: "" };
  assert.equal(runtimeDownloadBytes({ env, platform: "darwin", readManifest: () => undefined }), undefined);
  assert.equal(runtimeDownloadBytes({ env, platform: "darwin", readManifest: () => "{" }), undefined);
  assert.equal(runtimeDownloadBytes({ env, platform: "linux", readManifest: () => manifest }), undefined);
});
