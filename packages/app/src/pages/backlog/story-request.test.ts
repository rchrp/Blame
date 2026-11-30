import assert from "node:assert/strict"
import test from "node:test"

import { storyActionFailure } from "../../components/backlog/shared/story-action-failure.ts"
import { LateChangesError, sendsMore, storyRequest } from "./story-request.ts"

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

test("a story sent twice at once is only sent without what it does not have", () => {
  const code = {
    content: "a()",
    endLine: 2,
    id: "saved",
    path: "a.ts",
    startLine: 1,
  }
  const file = { id: "saved", name: "shot.png", type: "image/png" }
  const sent = {
    codeSelectionAttachments: [code],
    fileAttachments: [file],
    summary: "Fix the login\n",
    title: "Login",
  }
  const same = {
    codeSelectionAttachments: [{ ...code, id: "pending" }],
    fileAttachments: [{ ...file, id: "pending" }],
    summary: "Fix the login",
    title: " Login ",
  }
  // A second click, or its title and description, which the first one gave.
  for (const edits of [
    {},
    same,
    { ...same, title: "Untitled user story" },
    { ...same, summary: " " },
  ])
    assert.equal(sendsMore(sent, edits), false, JSON.stringify(edits))
  for (const change of [
    { title: "Sign in" },
    { summary: "Fix the login on Safari" },
    { codeSelectionAttachments: [] },
    { codeSelectionAttachments: [{ ...code, endLine: 3 }] },
    { fileAttachments: [file, { ...file, name: "log.txt" }] },
    { fileAttachments: null },
  ])
    assert.equal(
      sendsMore(sent, { ...same, ...change }),
      true,
      JSON.stringify(change)
    )
  const bare = { summary: "", title: "" }
  assert.equal(sendsMore(bare, { fileAttachments: [] }), false)
})

test("only its changes are said not to be sent, never the story", () => {
  const send = "Send to Dev Agent"
  assert.match(storyActionFailure(send, new Error("offline")), /the story/)
  const late = new LateChangesError()
  assert.equal(storyActionFailure(send, late), "Your last changes weren't sent")
  assert.match(late.message, /already on its way/)
})
