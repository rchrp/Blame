import * as React from "react"

import type { UserStoryFileAttachment } from "@/components/backlog/data/backlog-data"
import type { PendingFileAttachment } from "@/components/backlog/drawer/markdown-editor"
import { pendingFileAttachments } from "@/components/backlog/drawer/user-story-attachment-files"
import { useCloudAuth } from "@/context/cloud-auth"

import {
  engineImageSource,
  holdEngineImage,
  loadEngineImage,
  subscribeEngineImages,
} from "./engine-image"

type EngineImage = UserStoryFileAttachment & { blobId: string }

function isEngineImage(
  attachment: UserStoryFileAttachment
): attachment is EngineImage {
  return attachment.blobId !== undefined && attachment.type.startsWith("image/")
}

/**
 * The files of a message the engine holds. Its images are blobs that need the
 * API token, so each card gets a link made from the fetched bytes, shared
 * with every other view of the image; a card waits for its image, and falls
 * back to a plain file if it cannot be read.
 */
export function useEngineFileAttachments(
  attachments: UserStoryFileAttachment[]
): PendingFileAttachment[] {
  const { apiConnection } = useCloudAuth()
  const blobIds = attachments.filter(isEngineImage).map((image) => image.blobId)
  const blobKey = blobIds.join(",")
  // Each image's link, or "-" when it could not be read, "" before: a string,
  // so the view renders again only when one of them changes.
  const links = React.useSyncExternalStore(subscribeEngineImages, () =>
    blobIds
      .map((id) => {
        const source = engineImageSource(id)
        return source === undefined ? "" : (source ?? "-")
      })
      .join("\n")
  )
  React.useEffect(() => {
    const ids = blobKey ? blobKey.split(",") : []
    const releases = ids.map((id) => holdEngineImage(id))
    ids.forEach((id) => loadEngineImage(apiConnection, id))
    return () => releases.forEach((release) => release())
  }, [apiConnection, blobKey])

  const sources = React.useMemo(() => {
    const read = links.split("\n")
    return new Map(
      (blobKey ? blobKey.split(",") : []).map((id, index) => {
        const link = read[index]
        return [id, !link ? undefined : link === "-" ? null : link] as const
      })
    )
  }, [blobKey, links])

  return React.useMemo(
    () =>
      attachments.flatMap((attachment) => {
        const [pending] = pendingFileAttachments([attachment])
        if (!isEngineImage(attachment)) return [pending]
        const source = sources.get(attachment.blobId)
        if (source === undefined) return []
        return [
          source
            ? { ...pending, previewUrl: source }
            : { ...pending, file: new File([], attachment.name) },
        ]
      }),
    [attachments, sources]
  )
}
