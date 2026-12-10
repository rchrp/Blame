import * as React from "react"

// Whether the computer stays awake while agents work. Off by default, kept
// on this device only: whether to keep a laptop awake depends on the device.
const storageKey = "blame.keep-awake.v1"
const changeEvent = "blame-keep-awake-change"

export function useKeepAwake() {
  const [enabled, setEnabledState] = React.useState(keepAwakeEnabled)

  React.useEffect(() => {
    const update = () => setEnabledState(keepAwakeEnabled())
    window.addEventListener("storage", update)
    window.addEventListener(changeEvent, update)
    return () => {
      window.removeEventListener("storage", update)
      window.removeEventListener(changeEvent, update)
    }
  }, [])

  const setEnabled = React.useCallback((nextEnabled: boolean) => {
    localStorage.setItem(storageKey, nextEnabled ? "true" : "false")
    window.dispatchEvent(new Event(changeEvent))
  }, [])

  return [enabled, setEnabled] as const
}

function keepAwakeEnabled() {
  return localStorage.getItem(storageKey) === "true"
}
