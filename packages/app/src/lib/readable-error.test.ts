import assert from "node:assert/strict"
import test from "node:test"

import { readableError } from "./readable-error.ts"

test("keeps only what the desktop reported", () => {
  assert.equal(
    readableError(
      new Error(
        "Error invoking remote method 'engine:call': ServerCallError: The Blame server is not reachable."
      )
    ),
    "The Blame server is not reachable."
  )
  assert.equal(
    readableError("Error invoking remote method 'x': Error: Port in use\n"),
    "Port in use"
  )
  assert.equal(readableError("\u001b[31mRed\u001b[39m"), "Red")
  assert.equal(
    readableError("Preview did not respond"),
    "Preview did not respond"
  )
})

test("says that the network stopped a request", () => {
  for (const message of ["Failed to fetch", "fetch failed"])
    assert.equal(
      readableError(new TypeError(message)),
      "Blame couldn't reach its API. Check your connection, then try again."
    )
  // An app's own error that only quotes it is left as it is.
  assert.match(readableError("Page error: Failed to fetch /api"), /Page error/)
})
