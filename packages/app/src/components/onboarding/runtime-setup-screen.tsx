import * as React from "react"
import {
  AlertTriangleIcon,
  BoxIcon,
  CloudIcon,
  FolderGit2Icon,
  LoaderCircleIcon,
  WrenchIcon,
} from "lucide-react"
import { motion } from "motion/react"

import { finishRuntimeOffer } from "@/components/onboarding/onboarding-flow"
import { OnboardingProgress } from "@/components/onboarding/onboarding-progress"
import { GlassPanel } from "@/components/onboarding/stage/glass-panel"
import { ProgressNotificationBody } from "@/components/shared/progress-notification"
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import { useBlameRuntime, useRuntimeProgressInline } from "@/context/blame-runtime"
import { useCloudAuth } from "@/context/cloud-auth"
import { usePlatform } from "@/context/platform"
import { runtimeOperationFailedTitle, runtimeProgressText } from "@/lib/blame-runtime-state"
import { useWizardKeys } from "@/lib/keyboard"
import { useRuntimeInstallChoice } from "@/lib/runtime-install-choice"
import { runtimeDownloadSize, runtimeNeedsWsl } from "@/lib/runtime-lifecycle"
import { easeOutExpo, riseIn, staggerContainer } from "@/lib/motion"
import { cn } from "@/lib/utils"

// Last first-run step. The Blame Runtime has been installing since the
// first screen: this shows how it goes. The person can move on at any
// time (it finishes in the background), say they don't want it, retry a
// failed install, or ask for a repair of a runtime that needs one. It
// closes itself once the runtime works, or when there is nothing to do.
export function RuntimeSetupScreen() {
  const runtime = useBlameRuntime()
  const platform = usePlatform()
  const auth = useCloudAuth()
  const choice = useRuntimeInstallChoice()
  const premium = auth.license?.licensed === true
  const { failure, operation, phase } = runtime
  const busy = operation === "install" || operation === "repair"
  const view = runtimeStepView({
    busy,
    canInstall: runtime.canInstall,
    failed: Boolean(failure && failure.operation !== "check"),
    phase,
    wsl: runtimeNeedsWsl(runtime.report),
  })
  const size = runtimeDownloadSize(runtime.downloadBytes)
  useRuntimeProgressInline()

  // Working, declined, or nothing this computer can do: nothing to show.
  React.useEffect(() => {
    if (phase === "ready" || phase === "unavailable" || choice === "declined")
      finishRuntimeOffer()
  }, [choice, phase])

  function next() {
    if (view === "missing" || view === "failed" || view === "needs-repair") {
      void runtime.install()
      if (view === "missing") finishRuntimeOffer()
      return
    }
    finishRuntimeOffer()
  }

  function decline() {
    void runtime.declineInstall()
    finishRuntimeOffer()
  }

  useWizardKeys({ onBack: finishRuntimeOffer, onNext: next })

  const copy = stepCopy(view, size)

  return (
    <section className="mx-auto flex min-h-full w-full max-w-5xl flex-col px-8 pt-10 pb-12">
      <OnboardingProgress step="runtime" className="mb-4" />
      <div className="grid flex-1 items-center gap-10 md:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
        <motion.div
          className="max-w-md"
          variants={staggerContainer(0.07, 0.1)}
          initial="initial"
          animate="animate"
        >
          <motion.h1
            variants={riseIn}
            className="font-heading text-4xl leading-[1.05] font-bold tracking-[-0.03em]"
          >
            {copy.title}
          </motion.h1>
          <motion.p
            variants={riseIn}
            className="mt-3 text-[15px] leading-6 text-pretty text-foreground/65"
          >
            {copy.body}
          </motion.p>
          {view === "installing" || view === "repairing" ? (
            <motion.div variants={riseIn} className="mt-6 max-w-sm" role="status">
              <ProgressNotificationBody
                label={runtimeProgressText(runtime.progress)}
                percent={runtime.progress?.percent}
              />
            </motion.div>
          ) : null}
          {view === "failed" && failure ? (
            <motion.pre
              variants={riseIn}
              className="mt-5 max-h-32 overflow-auto rounded-xl bg-destructive/8 p-3 text-xs whitespace-pre-wrap text-foreground/70"
            >
              {failure.detail}
            </motion.pre>
          ) : null}
          <motion.div
            variants={riseIn}
            className="mt-8 flex flex-wrap items-center gap-3"
          >
            {view === "checking" ? (
              <Button className="h-10 rounded-full px-5" disabled>
                <LoaderCircleIcon className="animate-spin" />
                Checking this computer
              </Button>
            ) : (
              <Button className="h-10 rounded-full px-5" onClick={next}>
                {copy.action}
                <Kbd className="bg-primary-foreground/15 text-primary-foreground">↵</Kbd>
              </Button>
            )}
            {view === "failed" || view === "needs-repair" ? (
              <Button
                variant="outline"
                className="h-10 rounded-full bg-popover px-4"
                onClick={finishRuntimeOffer}
              >
                Not now
                <Kbd>Esc</Kbd>
              </Button>
            ) : null}
            {view === "wsl" ? (
              <Button
                variant="outline"
                className="h-10 rounded-full bg-popover px-4"
                onClick={() => void runtime.refresh()}
              >
                Check again
              </Button>
            ) : null}
          </motion.div>
          {view === "installing" || view === "missing" || view === "failed" ? (
            <motion.p variants={riseIn} className="mt-4 text-xs text-foreground/50">
              {view === "installing"
                ? "It keeps going in the background while you work. "
                : ""}
              Prefer not to install it?{" "}
              <button
                type="button"
                className="font-medium text-foreground/70 underline underline-offset-2 hover:text-foreground"
                onClick={decline}
              >
                Don't install
              </button>
              . Stories then ask you before they run without isolation.
            </motion.p>
          ) : null}
          {view === "wsl" ? (
            <motion.p variants={riseIn} className="mt-4 text-xs text-foreground/50">
              In an administrator terminal, run{" "}
              <code className="rounded bg-foreground/8 px-1 py-0.5">wsl --install --no-distribution</code>
              , restart Windows, then come back.{" "}
              {platform.openExternalLink ? (
                <button
                  type="button"
                  className="font-medium text-foreground/70 underline underline-offset-2 hover:text-foreground"
                  onClick={() =>
                    platform.openExternalLink?.(
                      "https://learn.microsoft.com/windows/wsl/install"
                    )
                  }
                >
                  Microsoft's guide
                </button>
              ) : null}
            </motion.p>
          ) : null}
        </motion.div>
        <RunModes premium={premium} view={view} />
      </div>
    </section>
  )
}

type StepView =
  | "checking"
  | "installing"
  | "repairing"
  | "missing"
  | "failed"
  | "needs-repair"
  | "wsl"
  | "unsupported"
  | "linux"

function runtimeStepView(input: {
  busy: boolean
  canInstall: boolean
  failed: boolean
  phase: string
  wsl: boolean
}): StepView {
  if (input.busy) return input.phase === "repairing" ? "repairing" : "installing"
  if (input.phase === "checking") return "checking"
  if (input.phase === "unsupported") return input.wsl ? "wsl" : "unsupported"
  if (!input.canInstall) return "linux"
  if (input.failed) return "failed"
  if (input.phase === "needs-repair") return "needs-repair"
  return "missing"
}

function stepCopy(view: StepView, size: string | undefined) {
  const download = size ? ` (${size})` : ""
  switch (view) {
    case "checking":
      return {
        action: "",
        body: "Looking for Blame Runtime on this computer.",
        title: "Getting local previews ready.",
      }
    case "installing":
      return {
        action: "Continue",
        body: `Blame Runtime gives each story its own running copy of your app, isolated on this computer. It's downloading${download} and setting itself up; you can start right away.`,
        title: "Installing Blame Runtime.",
      }
    case "repairing":
      return {
        action: "Continue",
        body: "Blame Runtime is fixing the parts that are broken. Your projects are not touched.",
        title: "Repairing Blame Runtime.",
      }
    case "missing":
      return {
        action: "Install Blame Runtime",
        body: `Blame Runtime gives each story its own running copy of your app, isolated on this computer. A one-time download${download}, set up in a few minutes in the background.`,
        title: "Get local previews ready.",
      }
    case "failed":
      return {
        action: "Try again",
        body: "Here is what went wrong. Trying again picks up where it stopped; your projects are not touched.",
        title: runtimeOperationFailedTitle("install") + ".",
      }
    case "needs-repair":
      return {
        action: "Repair Blame Runtime",
        body: "Blame Runtime is installed but something in it is broken. Repairing reinstalls the broken parts; your projects are not touched.",
        title: "Let's fix local previews.",
      }
    case "wsl":
      return {
        action: "Continue",
        body: "Blame Runtime runs in WSL 2, which is off on this PC. Turning it on needs an administrator and a restart, so Blame leaves it to you. Until then, stories can run in the cloud or right in your project.",
        title: "Turn on WSL to isolate stories.",
      }
    case "unsupported":
      return {
        action: "Continue",
        body: "Blame Runtime needs macOS 13 or later, or WSL 2 on Windows. Stories can still run in the cloud or right in your project.",
        title: "Local previews aren't available here.",
      }
    case "linux":
      return {
        action: "Continue",
        body: "On Linux, Blame uses Docker Engine and Docker Compose from your system. Install them when you want isolated previews; stories can run right in your project until then.",
        title: "Local previews use your Docker.",
      }
  }
}

function RunModes({ premium, view }: { premium: boolean; view: StepView }) {
  const local = view === "installing" || view === "missing" || view === "repairing"
  const modes = [
    {
      description: "An isolated sandbox on this computer, with a live preview of your app.",
      icon: view === "failed" || view === "needs-repair" ? AlertTriangleIcon : view === "repairing" ? WrenchIcon : BoxIcon,
      iconClassName: "bg-primary/12 text-primary dark:bg-primary/30 dark:text-blue-300",
      title: "Local Container",
      tag: local ? "Recommended" : "Needs Blame Runtime",
    },
    {
      description: "Agent and app run in the cloud. Keeps going when your computer sleeps.",
      icon: CloudIcon,
      iconClassName: "bg-sky-500/12 text-sky-600 dark:text-sky-300",
      title: "Cloud Sandbox",
      tag: premium ? "Included" : "Blame Cloud",
    },
    {
      description: "Runs right in your project folder, without isolation. Stories ask before using it.",
      icon: FolderGit2Icon,
      iconClassName: "bg-foreground/8 text-foreground/70",
      title: "Direct",
      tag: "No install",
    },
  ]
  return (
    <GlassPanel
      className="p-2"
      initial={{ opacity: 0, y: 24 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: 0.15, duration: 0.7, ease: easeOutExpo }}
    >
      <ul className="grid gap-1">
        {modes.map((mode, index) => (
          <motion.li
            key={mode.title}
            initial={{ opacity: 0, x: 12 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ delay: 0.25 + index * 0.08, duration: 0.5, ease: easeOutExpo }}
            className={cn(
              "flex items-start gap-3 rounded-2xl p-3",
              index === 0 && "bg-white/70 ring-1 ring-black/5 dark:bg-white/[0.06] dark:ring-white/10"
            )}
          >
            <span
              className={cn(
                "flex size-10 shrink-0 items-center justify-center rounded-xl",
                mode.iconClassName
              )}
            >
              <mode.icon className="size-5" />
            </span>
            <span className="grid min-w-0 gap-0.5">
              <span className="flex items-center gap-2">
                <span className="text-sm font-semibold">{mode.title}</span>
                <span className="rounded-full bg-foreground/6 px-2 py-0.5 text-[10px] font-medium text-foreground/60">
                  {mode.tag}
                </span>
              </span>
              <span className="text-sm text-pretty text-foreground/60">
                {mode.description}
              </span>
            </span>
          </motion.li>
        ))}
      </ul>
    </GlassPanel>
  )
}
