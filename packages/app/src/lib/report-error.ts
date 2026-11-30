import { toast } from "sonner"

import { readableError } from "@/lib/readable-error"

// Errors already shown: one passing through several callers shows once.
const reported = new WeakSet<object>()

/**
 * Shows what went wrong with something the person did: a click must never
 * do nothing. An error shown on its way here is not shown again.
 */
export function reportError(
  title: string,
  error: unknown,
  options: { id?: string } = {}
) {
  if (typeof error === "object" && error !== null) {
    if (reported.has(error)) return
    reported.add(error)
  }
  toast.error(title, {
    description: readableError(error),
    position: "bottom-right",
    ...options,
  })
}
