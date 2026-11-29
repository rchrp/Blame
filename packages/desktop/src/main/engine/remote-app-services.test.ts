import assert from "node:assert/strict";
import test from "node:test";
import { remoteAppServices } from "./remote-app-services.ts";

test("an app gives no secret of its computer to a Blame server on another one", () => {
  for (const method of [
    "commandCredentials",
    "deviceCredentialStatus",
    "deviceCredentialList",
    "deviceCredentialResolve",
    "deviceCredentialSave",
    "deviceCredentialRemove",
  ])
    assert.equal(remoteAppServices.has(method), false, method);
  // Its screen still serves the server.
  assert.equal(remoteAppServices.has("openExternal"), true);
});
