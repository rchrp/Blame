import type { EpicState } from "@blame/agent-runtime/engine-protocol"

import type { NotificationTarget } from "@/context/platform"

// When an epic starts waiting for the person (a call to allow, a question,
// the epic ready for review), a system notification says so once, and its
// click opens the epic. An approval once waited six hours unseen.

export type EpicAttention = "approval" | "question" | "finished"

/** What the epic waits for the person to do, if anything. */
export function epicAttention(
  state: Pick<EpicState, "conversation" | "approvals"> | undefined
): EpicAttention | undefined {
  if (!state) return undefined
  if (state.conversation === "working" && (state.approvals ?? 0) > 0)
    return "approval"
  if (state.conversation === "asking") return "question"
  if (state.conversation === "finished") return "finished"
  return undefined
}

const titles: Record<EpicAttention, string> = {
  approval: "An epic needs your approval",
  question: "The orchestrator has a question",
  finished: "Epic ready for your review",
}

/** The notification an epic's new wait shows, opening the epic. */
export function epicNotification(
  epic: { id: string; title: string },
  attention: EpicAttention
) {
  return {
    title: titles[attention],
    body: epic.title,
    // The desktop passes on a target's pathname, storyId, chatId and tab:
    // the epic goes in `tab`.
    target: { pathname: "/orchestrator", tab: `epic:${epic.id}` },
  }
}

/** The epic a notification's click opens. */
export function notifiedEpicId(target: NotificationTarget) {
  return target.pathname === "/orchestrator" && target.tab?.startsWith("epic:")
    ? target.tab.slice("epic:".length) || undefined
    : undefined
}

/**
 * The epics whose wait is new since the last states seen. An epic seen for
 * the first time is how it stood: not news. `seen` is updated in place.
 */
export function newlyWaiting(
  seen: Map<string, EpicAttention | undefined>,
  states: Iterable<Pick<EpicState, "epicId" | "conversation" | "approvals">>
) {
  const news: Array<{ epicId: string; attention: EpicAttention }> = []
  for (const state of states) {
    const now = epicAttention(state)
    const known = seen.has(state.epicId)
    const before = seen.get(state.epicId)
    seen.set(state.epicId, now)
    if (known && now && now !== before)
      news.push({ epicId: state.epicId, attention: now })
  }
  return news
}
