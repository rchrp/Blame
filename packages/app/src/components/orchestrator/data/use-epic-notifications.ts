import * as React from "react"

import {
  epicNotification,
  newlyWaiting,
  type EpicAttention,
} from "@/components/orchestrator/data/epic-attention"
import { useEpicStore } from "@/components/orchestrator/data/epic-store"
import { usePlatform } from "@/context/platform"
import { showSystemNotification } from "@/lib/system-notifications"

/**
 * A system notification each time an epic of the open project starts
 * waiting for the person: an approval, a question, the epic finished.
 * Shown only while the app is in the background (showSystemNotification).
 */
export function useEpicNotifications() {
  const platform = usePlatform()
  const { epics, states } = useEpicStore()
  const seen = React.useRef(new Map<string, EpicAttention | undefined>())
  React.useEffect(() => {
    for (const { epicId, attention } of newlyWaiting(
      seen.current,
      states.values()
    )) {
      const epic = epics.find((item) => item.id === epicId)
      if (epic)
        void showSystemNotification(platform, epicNotification(epic, attention))
    }
  }, [epics, platform, states])
}
