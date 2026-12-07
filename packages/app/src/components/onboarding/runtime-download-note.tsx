import { BoxIcon, CheckIcon } from "lucide-react"
import { AnimatePresence, motion } from "motion/react"

import { useBlameRuntime, useRuntimeProgressInline } from "@/context/blame-runtime"
import { runtimeProgressText } from "@/lib/blame-runtime-state"
import { useRuntimeInstallChoice } from "@/lib/runtime-install-choice"
import { runtimeDownloadSize } from "@/lib/runtime-lifecycle"
import { easeOutExpo } from "@/lib/motion"

// A quiet line at the foot of the first-run screens: Blame downloads its
// runtime while the person signs in, connects a model and imports their
// tools, and says so plainly, with how big the download is and a way out.
export function RuntimeDownloadNote() {
  const runtime = useBlameRuntime()
  const choice = useRuntimeInstallChoice()
  const installing = runtime.operation === "install"
  const ready = runtime.phase === "ready" && choice !== "declined"
  // Only about the default install: a refusal, a failure or a broken
  // runtime are for the Runtime step.
  const shown =
    runtime.canInstall &&
    choice === "auto" &&
    !runtime.failure &&
    (installing || runtime.phase === "missing" || ready)
  useRuntimeProgressInline(shown)
  const size = runtimeDownloadSize(runtime.downloadBytes)

  return (
    <AnimatePresence>
      {shown ? (
        <motion.div
          key="runtime-download-note"
          role="status"
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 8 }}
          transition={{ delay: 0.6, duration: 0.5, ease: easeOutExpo }}
          className="pointer-events-auto absolute inset-x-0 bottom-5 z-10 mx-auto flex w-fit max-w-[min(48rem,calc(100%-20rem))] items-center gap-2.5 rounded-full bg-white/70 py-1.5 pr-4 pl-2 text-xs text-foreground/70 shadow-sm ring-1 ring-black/5 backdrop-blur dark:bg-white/[0.06] dark:ring-white/10"
        >
          <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary/12 text-primary dark:bg-primary/30 dark:text-blue-300">
            {ready ? <CheckIcon className="size-3.5" /> : <BoxIcon className="size-3.5" />}
          </span>
          {ready ? (
            <span>Blame Runtime is installed: each story gets its own running copy of your app.</span>
          ) : (
            <>
              <span className="text-pretty">
                Blame is downloading its runtime
                {size ? ` (${size})` : ""} in the background, so each story
                gets its own running copy of your app.
                {installing && runtime.progress ? (
                  <span className="ml-1 text-foreground/50 tabular-nums">
                    {runtimeProgressText(runtime.progress)}
                  </span>
                ) : null}
              </span>
              <button
                type="button"
                className="shrink-0 font-medium text-foreground/60 underline-offset-2 hover:text-foreground hover:underline"
                onClick={() => void runtime.declineInstall()}
              >
                Don't install
              </button>
            </>
          )}
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
}
