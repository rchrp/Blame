import * as React from "react"

import {
  ImageAttachmentGallery,
  type GalleryImage,
} from "@/components/attachments/image-attachment-gallery"
import { usePlatform, type AgentScreenshotsClient } from "@/context/platform"

import {
  ScreenshotPreload,
  useAgentScreenshot,
  type ScreenshotItem,
  type ScreenshotState,
} from "./agent-screenshot-context"

// The agent's screenshots in the shared image viewer, without annotation.
// The open screenshot loads first and the two on each side are read and
// decoded ahead, so the arrows show the next one at once.
export function ScreenshotLightbox({
  index,
  items,
  onClose,
  onIndexChange,
  returnFocus,
}: {
  index: number
  items: ScreenshotItem[]
  onClose: () => void
  onIndexChange: (index: number) => void
  // The control that opened the lightbox: it gets the focus back.
  returnFocus?: HTMLElement | null
}) {
  const client = usePlatform().agentScreenshots
  const current = items[Math.min(Math.max(index, 0), items.length - 1)]
  const state = useAgentScreenshot(current)
  const images = React.useMemo(
    () =>
      items.map((item) =>
        galleryImage(
          item,
          item.id === current?.id ? state : { status: "loading" },
          client
        )
      ),
    [client, current?.id, items, state]
  )
  if (!current) return null
  const at = items.indexOf(current)
  const neighbors = [at + 1, at - 1, at + 2, at - 2].flatMap((place) =>
    place >= 0 && place < items.length ? [items[place]!] : []
  )
  return (
    <>
      {neighbors.map((item) => (
        <ScreenshotPreload key={item.id} item={item} />
      ))}
      <ImageAttachmentGallery
        images={images}
        initialId={current.id}
        onClose={onClose}
        onIndexChange={onIndexChange}
        onRestoreFocus={() => {
          if (returnFocus?.isConnected) returnFocus.focus()
        }}
      />
    </>
  )
}

function galleryImage(
  item: ScreenshotItem,
  state: ScreenshotState,
  client: AgentScreenshotsClient | undefined
): GalleryImage {
  const metadata = state.status === "ready" ? state.metadata : undefined
  const pageUrl = item.ref?.pageUrl || metadata?.pageUrl
  return {
    id: item.id,
    name: item.caption ?? (pageUrl ? `Screenshot of ${pageUrl}` : "Screenshot"),
    source: state.status === "ready" ? state.source : "",
    status: state.status === "ready" ? undefined : state.status,
    details: {
      caption: item.caption ?? pageUrl,
      colorScheme: item.ref?.colorScheme ?? metadata?.colorScheme,
      viewport: item.ref?.viewport ?? metadata?.viewport,
    },
    actions:
      !item.blob && client
        ? {
            copy: () => client.copy({ id: item.id }),
            saveAs: () => client.saveAs({ id: item.id }),
          }
        : undefined,
  }
}
