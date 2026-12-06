import assert from "node:assert/strict";
import test from "node:test";
import {
  cloneArguments,
  cloneFailureMessage,
  createProgressParser,
  progressEvent,
  tokenConfiguration,
  type CloneProgressEvent,
} from "./repository-clone.ts";

test("gives Git the address after --, so it is never read as an option", () => {
  assert.deepEqual(
    cloneArguments("https://github.com/acme/web.git", "/code/web"),
    [
      "clone",
      "--progress",
      "--",
      "https://github.com/acme/web.git",
      "/code/web",
    ],
  );
});

test("reads Git's progress lines into phases", () => {
  assert.deepEqual(
    progressEvent("Receiving objects:  50% (12/24), 1.2 MiB | 2 MiB/s"),
    {
      label: "Downloading",
      percent: 46,
    },
  );
  assert.equal(
    progressEvent("remote: Counting objects: 100% (8/8), done.")?.label,
    "Preparing",
  );
  assert.equal(
    progressEvent("Resolving deltas: 100% (3/3), done.")?.percent,
    92,
  );
  assert.equal(
    progressEvent("Updating files:  10% (1/10)")?.label,
    "Setting up files",
  );
  assert.equal(progressEvent("Cloning into '/code/web'..."), undefined);
});

test("the bar only moves forward and handles lines cut between chunks", () => {
  const events: CloneProgressEvent[] = [];
  const parse = createProgressParser((event) => events.push(event));
  parse("Receiving objects:  80% (1/2)\rReceiving obj");
  parse("ects:  20% (1/5)\rResolving deltas:   0% (0/3)\n");
  assert.deepEqual(
    events.map((event) => event.percent),
    [66, 80],
  );
});

test("hands the token to Git through its environment, scoped to github.com", () => {
  const configuration = tokenConfiguration({}, "ghs_secret");
  assert.equal(configuration.GIT_CONFIG_COUNT, "1");
  assert.equal(
    configuration.GIT_CONFIG_KEY_0,
    "http.https://github.com/.extraheader",
  );
  assert.equal(
    configuration.GIT_CONFIG_VALUE_0,
    `AUTHORIZATION: basic ${Buffer.from("x-access-token:ghs_secret").toString("base64")}`,
  );
  const second = tokenConfiguration({ GIT_CONFIG_COUNT: "2" }, "ghs_secret");
  assert.equal(second.GIT_CONFIG_COUNT, "3");
  assert.ok("GIT_CONFIG_KEY_2" in second);
});

test("turns Git's failures into what to do next", () => {
  const cases: Array<[string, RegExp]> = [
    [
      "git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.",
      /SSH key/,
    ],
    [
      "fatal: could not read Username for 'https://github.com': terminal prompts disabled",
      /not found, or it is private/,
    ],
    [
      "remote: Repository not found.\nfatal: repository 'https://github.com/a/b.git/' not found",
      /not found/,
    ],
    [
      "fatal: unable to access 'https://x/': Could not resolve host: x",
      /internet connection/,
    ],
    ["Host key verification failed.", /identity/],
    ["fatal: something odd", /something odd/],
  ];
  for (const [output, expected] of cases) {
    assert.match(cloneFailureMessage(output, "github.com"), expected);
  }
  assert.ok(!cloneFailureMessage("fatal: x", "github.com").includes("fatal:"));
});
