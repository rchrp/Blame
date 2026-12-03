import * as React from "react"
import { createPortal } from "react-dom"
import { MicIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { ContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu"
import { MicrophoneInputMenu } from "./microphone-input-menu"
import { SpeechRecordingControl } from "./speech-to-text-control"
import {
  createSpeechSessionStore,
  type SpeechTarget,
} from "./speech-session-store"
import {
  readSpeechRecording,
  saveSpeechRecording,
} from "./speech-recording-store"
import { appendComposerDraftText } from "./composer-draft-storage"
import { useLatestCallback } from "@/lib/use-latest-callback"
import { useCloudAuth } from "@/context/cloud-auth"
import { requestHostedService } from "@/lib/hosted-services"
import { ownSpeechKeyAccess } from "@/lib/speech-own-key-store"
import {
  useSpeechOwnKey,
  useSpeechOwnKeyRefresh,
} from "@/lib/use-speech-own-key"
import { toast } from "sonner"

const SpeechContext = React.createContext<ReturnType<
  typeof useSpeechSession
> | null>(null)

function useSpeechSession() {
  const [store] = React.useState(() =>
    createSpeechSessionStore({
      appendToDraft(draftKey, text) {
        try {
          appendComposerDraftText(localStorage, draftKey, text)
        } catch {
          return
        }
      },
    })
  )
  const [activeKey, setActiveKey] = React.useState<string>()
  const [container] = React.useState(() => document.createElement("div"))
  const restored = useRestoredRecording(store, setActiveKey)
  return { store, activeKey, setActiveKey, container, restored }
}

// A voice note left untranscribed comes back when the app opens again.
function useRestoredRecording(
  store: ReturnType<typeof createSpeechSessionStore>,
  setActiveKey: React.Dispatch<React.SetStateAction<string | undefined>>
) {
  const [restored, setRestored] = React.useState<{
    audio: Blob
    key: string
  }>()
  React.useEffect(() => {
    void readSpeechRecording().then((recording) => {
      if (!recording) return
      const { audio, key, target } = recording
      if (target) store.remember(key, target)
      setRestored({ audio, key })
      setActiveKey((current) => current ?? key)
    })
  }, [store, setActiveKey])
  const forget = React.useCallback(() => setRestored(undefined), [])
  return { recording: restored, forget }
}

export function SpeechToTextProvider({
  children,
}: {
  children: React.ReactNode
}) {
  const session = useSpeechSession()
  useSpeechOwnKeyRefresh()
  return (
    <SpeechContext.Provider value={session}>
      {children}
      <SpeechRecordingHost />
    </SpeechContext.Provider>
  )
}

function useSpeechContainer() {
  const session = React.useContext(SpeechContext)!
  const { store, activeKey, container } = session
  const fallback = React.useRef<HTMLDivElement>(null)
  const editorSlot = React.useSyncExternalStore(store.subscribe, () =>
    store.visibleElement(activeKey)
  )
  React.useLayoutEffect(() => {
    const target = editorSlot ?? fallback.current
    target?.appendChild(container)
    return () => {
      container.remove()
    }
  }, [container, editorSlot])
  return {
    ...session,
    fallback,
    floating: Boolean(activeKey && !editorSlot),
  }
}

// Move the same recording control without restarting capture.
function SpeechRecordingHost() {
  const {
    store,
    activeKey,
    container,
    setActiveKey,
    fallback,
    floating,
    restored,
  } = useSpeechContainer()
  const deliver = useLatestCallback((key: string, text: string) => {
    const target = store.target(key)
    const reachedEditor = store.deliver(key, text)
    if (reachedEditor && !floating) return
    toast.success(target ? `Added to ${target.label}` : "Voice note saved", {
      description:
        reachedEditor || target?.draftKey
          ? "It is in the draft, ready when you go back."
          : "It will be inserted when you open it again.",
      position: "bottom-right",
    })
  })
  return (
    <>
      <div
        ref={fallback}
        role="region"
        aria-label="Voice input"
        className={
          floating
            ? "pointer-events-auto fixed right-4 bottom-4 z-[100] max-w-[calc(100vw-2rem)]"
            : "hidden"
        }
      />
      {activeKey
        ? createPortal(
            <SpeechRecordingControl
              key={activeKey}
              floating={floating}
              saved={
                restored.recording?.key === activeKey
                  ? restored.recording.audio
                  : undefined
              }
              keep={(audio) =>
                saveSpeechRecording({
                  audio,
                  key: activeKey,
                  target: store.target(activeKey),
                })
              }
              onFinished={() => {
                restored.forget()
                setActiveKey(undefined)
              }}
              onTranscription={(text) => deliver(activeKey, text)}
            />,
            container
          )
        : null}
    </>
  )
}

type SpeechControlProps = {
  // The editor's text, so a dictation saved into its draft is not doubled.
  currentText?: () => string
  disabled?: boolean
  onStartRecording?: () => void
  onTranscription: (text: string) => void
  sessionKey?: string
  target?: SpeechTarget
}

export function SpeechToTextControl(properties: SpeechControlProps) {
  const auth = useCloudAuth()
  const ownKey = useSpeechOwnKey()
  const session = React.useContext(SpeechContext)!
  const fallbackKey = React.useId()
  const key = properties.sessionKey ?? fallbackKey
  const slot = useSpeechSlot(key, properties)
  const startRecording = async () => {
    // Own key first: with one, no account or Premium is asked for.
    const ownSpeechKey = ownSpeechKeyAccess(
      ownKey.status ?? (await ownKey.store?.current())
    )
    if (!requestHostedService({ ...auth, ownSpeechKey }, "voice-transcription"))
      return
    properties.onStartRecording?.()
    session.setActiveKey(key)
  }
  return (
    <div ref={slot} className="flex min-h-8 min-w-8 items-center">
      {session.activeKey !== key ? (
        <SpeechStartButton
          disabled={properties.disabled || Boolean(session.activeKey)}
          onClick={() => void startRecording()}
        />
      ) : null}
    </div>
  )
}

function SpeechStartButton({
  disabled,
  onClick,
}: {
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <ContextMenu modal={false}>
      <ContextMenuTrigger asChild disabled={disabled}>
        <Button
          aria-label="Start voice input"
          aria-keyshortcuts="Shift+F10"
          title="Start voice input · Right-click to choose a microphone"
          type="button"
          size="icon"
          variant="composer"
          disabled={disabled}
          onPointerDown={(event) => {
            if (event.pointerType === "mouse") event.preventDefault()
          }}
          onKeyDown={(event) => {
            if (
              event.key !== "ContextMenu" &&
              !(event.shiftKey && event.key === "F10")
            )
              return
            event.preventDefault()
            const button = event.currentTarget
            const { left, top, width, height } = button.getBoundingClientRect()
            button.dispatchEvent(
              new MouseEvent("contextmenu", {
                bubbles: true,
                cancelable: true,
                clientX: left + width / 2,
                clientY: top + height / 2,
              })
            )
          }}
          onClick={onClick}
        >
          <MicIcon className="size-3.5" />
        </Button>
      </ContextMenuTrigger>
      <MicrophoneInputMenu />
    </ContextMenu>
  )
}

function useSpeechSlot(key: string, properties: SpeechControlProps) {
  const { store } = React.useContext(SpeechContext)!
  const ref = React.useRef<HTMLDivElement>(null)
  const deliver = useLatestCallback(properties.onTranscription)
  const currentText = useLatestCallback(() => properties.currentText?.() ?? "")
  const draftKey = properties.target?.draftKey
  const label = properties.target?.label
  React.useEffect(() => {
    const element = ref.current
    if (!element) return
    const unregister = store.register(key, {
      currentText,
      element,
      onTranscription: deliver,
      target: label ? { draftKey, label } : undefined,
      visible: true,
    })
    const timer = window.setTimeout(() => store.flush(key), 0)
    const observer = new IntersectionObserver(([entry]) =>
      store.visibility(key, entry.isIntersecting)
    )
    observer.observe(element)
    return () => {
      window.clearTimeout(timer)
      observer.disconnect()
      unregister()
    }
  }, [currentText, deliver, draftKey, key, label, store])
  return ref
}
