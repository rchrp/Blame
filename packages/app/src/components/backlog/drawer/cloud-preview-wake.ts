import type { PreviewSessionView } from "@blame/preview-runtime"

import type { PreviewRuntimeClient } from "@/context/platform"

const pollMs = 2_000
const wakeTimeoutMs = 3 * 60_000

type WakeClient = Pick<PreviewRuntimeClient, "command" | "get">

/**
 * Wakes a managed preview's sandbox, and waits until it runs: each state it
 * goes through is published, so that its start shows how far it is.
 */
export async function wakeCloudPreview(
  client: WakeClient,
  session: PreviewSessionView,
  publish: (session: PreviewSessionView) => PreviewSessionView,
  {
    now = Date.now,
    wait = (milliseconds: number) =>
      new Promise<void>((resolve) => setTimeout(resolve, milliseconds)),
  } = {}
) {
  let current = session
  if (current.state.host === "running" && current.desired.host === "active")
    return current
  current = publish(
    await client.command({
      sessionId: current.id,
      command: { type: "resume-host" },
      operationId: crypto.randomUUID(),
    })
  )
  const deadline = now() + wakeTimeoutMs
  let failure: unknown
  while (current.state.host !== "running") {
    if (["destroyed", "failed"].includes(current.state.host))
      throw new Error(
        current.failure?.message ?? "The story's cloud sandbox could not wake."
      )
    if (now() > deadline)
      throw failure instanceof Error
        ? failure
        : new Error("The story's cloud sandbox did not wake in time.")
    await wait(pollMs)
    // An answer that does not come is asked for again until the end.
    try {
      current = publish(await client.get({ sessionId: current.id }))
      failure = undefined
    } catch (error) {
      failure = error
    }
  }
  return current
}
