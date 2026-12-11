import {
  annotationBounds,
  arrowHead,
  textSize,
  moveAnnotation,
  type Annotation,
} from "./annotation-model"

export function drawAnnotations(
  context: CanvasRenderingContext2D,
  marks: Annotation[]
) {
  for (const mark of marks) {
    context.save()
    context.strokeStyle = mark.color
    context.fillStyle = mark.color
    context.lineWidth = mark.width
    context.lineCap = "round"
    context.lineJoin = "round"
    const first = mark.points[0]
    const bounds = annotationBounds(mark)
    context.beginPath()
    if (mark.kind === "text") {
      context.font = `600 ${textSize(mark)}px sans-serif`
      context.textBaseline = "top"
      ;(mark.text ?? "")
        .split("\n")
        .forEach((line, i) =>
          context.fillText(line, first.x, first.y + i * textSize(mark) * 1.25)
        )
    } else if (mark.kind === "rectangle") {
      context.strokeRect(bounds.x, bounds.y, bounds.width, bounds.height)
    } else if (mark.kind === "ellipse") {
      context.ellipse(
        bounds.x + bounds.width / 2,
        bounds.y + bounds.height / 2,
        bounds.width / 2,
        bounds.height / 2,
        0,
        0,
        Math.PI * 2
      )
      context.stroke()
    } else {
      context.moveTo(first.x, first.y)
      mark.points.slice(1).forEach((p) => context.lineTo(p.x, p.y))
      if (mark.points.length === 1) {
        context.arc(first.x, first.y, mark.width / 2, 0, Math.PI * 2)
        context.fill()
      }
      if (mark.kind === "arrow") {
        const end = mark.points.at(-1)!
        const [left, right] = arrowHead(mark)
        context.moveTo(left.x, left.y)
        context.lineTo(end.x, end.y)
        context.lineTo(right.x, right.y)
      }
      context.stroke()
    }
    context.restore()
  }
}

// The last images the viewer decoded, so browsing back and forth, or to an
// image read ahead, shows it at once instead of decoding it again. Failures
// are not kept: trying again reads the image anew.
const maximumDecodedImages = 8
const decoding = new Map<string, Promise<HTMLImageElement>>()
const decoded = new Map<string, HTMLImageElement>()

/** The image, when it is already decoded. */
export function decodedAnnotationImage(source: string) {
  return decoded.get(source)
}

export function loadAnnotationImage(source: string): Promise<HTMLImageElement> {
  const known = decoding.get(source)
  if (known) {
    decoding.delete(source)
    decoding.set(source, known)
    return known
  }
  const request = decodeImage(source).then(
    (image) => {
      if (decoding.get(source) === request) decoded.set(source, image)
      return image
    },
    (reason: unknown) => {
      if (decoding.get(source) === request) decoding.delete(source)
      throw reason
    }
  )
  decoding.set(source, request)
  for (const old of decoding.keys()) {
    if (decoding.size <= maximumDecodedImages) break
    decoding.delete(old)
    decoded.delete(old)
  }
  return request
}

function decodeImage(source: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    // Stored attachments use CORS-enabled download URLs. Failure is recoverable in the viewer.
    image.crossOrigin = "anonymous"
    const timeout = window.setTimeout(() => {
      image.src = ""
      reject(
        new Error(
          "Loading the image timed out. Check your connection and try again."
        )
      )
    }, 15000)
    image.onload = () => {
      window.clearTimeout(timeout)
      if (!image.naturalWidth || !image.naturalHeight)
        reject(
          new Error(
            "This image has no visible dimensions. Try a different image."
          )
        )
      // Decoded before it is shown, so it paints at once.
      else
        void image
          .decode()
          .catch(() => undefined)
          .then(() => resolve(image))
    }
    image.onerror = () => {
      window.clearTimeout(timeout)
      reject(
        new Error(
          "This image could not be loaded. Close the viewer and try again."
        )
      )
    }
    image.src = source
  })
}

export async function renderAnnotatedImage(
  source: string,
  marks: Annotation[]
): Promise<Blob> {
  const image = await loadAnnotationImage(source)
  // Avoid browser-specific silent canvas truncation and excessive allocations.
  if (
    image.naturalWidth * image.naturalHeight > 32_000_000 ||
    Math.max(image.naturalWidth, image.naturalHeight) > 16384
  ) {
    throw new Error(
      "This image is too large to annotate. Resize it to 32 megapixels or less, with each side under 16,384 pixels, and try again."
    )
  }
  const canvas = document.createElement("canvas")
  canvas.width = image.naturalWidth
  canvas.height = image.naturalHeight
  const context = canvas.getContext("2d")
  if (!context) throw new Error("Image editing is unavailable in this browser.")
  context.drawImage(image, 0, 0)
  context.scale(canvas.width / 1000, canvas.width / 1000)
  drawAnnotations(context, marks)
  try {
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (blob) =>
          blob
            ? resolve(blob)
            : reject(
                new Error("The annotated image could not be saved. Try again.")
              ),
        "image/png"
      )
    )
  } finally {
    canvas.width = 0
    canvas.height = 0
  }
}

// Wrap and measure with the export font, then keep the complete label on-image.
export function layoutTextAnnotation(
  mark: Annotation,
  imageHeight: number
): Annotation {
  const context = document.createElement("canvas").getContext("2d")
  if (!context) throw new Error("Text editing is unavailable in this browser.")
  context.font = `600 ${textSize(mark)}px sans-serif`
  const lines: string[] = []
  for (const paragraph of (mark.text ?? "").split("\n")) {
    let line = ""
    for (const character of paragraph) {
      if (context.measureText(line + character).width > 960 && line) {
        const space = line.lastIndexOf(" ")
        if (space > 0) {
          lines.push(line.slice(0, space))
          line = line.slice(space + 1)
        } else {
          lines.push(line)
          line = ""
        }
      }
      line += character
    }
    lines.push(line)
  }
  const next = {
    ...mark,
    text: lines.join("\n"),
    textWidth:
      Math.max(...lines.map((line) => context.measureText(line).width)) /
      textSize(mark),
  }
  if (annotationBounds(next).height > imageHeight)
    throw new Error(
      "This text is too long for the image. Shorten it or use a thinner stroke size."
    )
  return moveAnnotation(next, { x: 0, y: 0 }, imageHeight)
}
