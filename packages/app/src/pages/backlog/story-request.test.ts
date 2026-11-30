import assert from "node:assert/strict"
import test from "node:test"

import { storyRequest } from "./story-request.ts"

test("a story asks its description, else its title, else its files", () => {
  const story = {
    attachments: true,
    summary: "Fix the login\n",
    title: " Login ",
    untitled: false,
  }
  assert.equal(storyRequest(story), "Fix the login\n")
  assert.equal(storyRequest({ ...story, summary: " \n" }), "Login")
  assert.equal(
    storyRequest({ ...story, summary: "", title: "" }),
    "See the attached files."
  )
  assert.equal(
    storyRequest({
      ...story,
      summary: "",
      title: "Untitled user story",
      untitled: true,
    }),
    "See the attached files."
  )
  assert.equal(
    storyRequest({
      attachments: false,
      summary: "",
      title: "",
      untitled: true,
    }),
    undefined
  )
})
