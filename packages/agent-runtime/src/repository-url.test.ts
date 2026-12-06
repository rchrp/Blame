import assert from "node:assert/strict";
import test from "node:test";
import { parseRepositoryUrl, repositoryFolderName } from "./repository-url.js";

function parsed(input: string) {
  const result = parseRepositoryUrl(input);
  assert.ok(result.ok, result.ok ? "" : result.error);
  return result.value;
}

test("reads HTTPS and SSH addresses", () => {
  assert.deepEqual(parsed("https://github.com/acme/web.git"), {
    url: "https://github.com/acme/web.git",
    transport: "https",
    host: "github.com",
    folderName: "web",
  });
  assert.equal(
    parsed(" https://gitlab.com/acme/group/web/ ").folderName,
    "web",
  );
  assert.equal(
    parsed("ssh://git@host.example:2222/acme/web.git").transport,
    "ssh",
  );
  const short = parsed("git@github.com:acme/web.git");
  assert.equal(short.transport, "ssh");
  assert.equal(short.host, "github.com");
  assert.equal(short.folderName, "web");
  assert.equal(parsed("github.com:acme/web").folderName, "web");
});

test("refuses what Git must never be handed", () => {
  for (const input of [
    "",
    "   ",
    "-oProxyCommand=evil",
    "--upload-pack=evil",
    "ext::sh -c evil",
    "file:///etc/passwd",
    "git://github.com/acme/web.git",
    "http://github.com/acme/web.git",
    "ftp://github.com/acme/web.git",
    "/Users/me/web",
    "C:\\Users\\me\\web",
    "web",
    "acme/web",
    "https://github.com",
    "https://",
    "https://github.com/acme/web with space",
  ]) {
    assert.equal(parseRepositoryUrl(input).ok, false, input);
  }
});

test("refuses an address that carries a password", () => {
  const result = parseRepositoryUrl("https://me:token@github.com/acme/web.git");
  assert.equal(result.ok, false);
  assert.equal(
    parseRepositoryUrl("https://token@github.com/acme/web.git").ok,
    false,
  );
  assert.equal(
    parseRepositoryUrl("ssh://git:secret@host/acme/web.git").ok,
    false,
  );
});

test("names the folder after the repository", () => {
  assert.equal(repositoryFolderName("/acme/web.git"), "web");
  assert.equal(repositoryFolderName("/acme/My Repo!.git"), "My-Repo");
  assert.equal(repositoryFolderName("/acme/.git"), "");
  assert.equal(repositoryFolderName("/acme/..hidden"), "hidden");
});
