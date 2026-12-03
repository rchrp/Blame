import {
  speechTranscriptionConfig,
  speechTranscriptionMaxAudioBytes,
  type SpeechTranscriptionFormat,
  type SpeechTranscriptionConfig,
} from '#config/speech_transcription'
import { openRouterTranscriptionBody, requestSpeechTranscription } from '@blame/speech-contract'

type SpeechTranscriptionInput = {
  data: string
  format: SpeechTranscriptionFormat
}

export type SpeechTranscriptionDiagnostics = {
  audioBytes: number
  cause?: string
  format: SpeechTranscriptionFormat
  model: string
  phase: 'request' | 'response'
  upstreamError?: string
  upstreamGenerationId?: string
  upstreamRequestId?: string
  upstreamStatus?: number
}

export class SpeechTranscriptionError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly diagnostics?: SpeechTranscriptionDiagnostics
  ) {
    super(message)
    this.name = 'SpeechTranscriptionError'
  }
}

export default class SpeechTranscriptionService {
  constructor(
    private readonly config: SpeechTranscriptionConfig = speechTranscriptionConfig(),
    private readonly fetcher: typeof fetch = fetch,
    private readonly onRetry?: (diagnostics: SpeechTranscriptionDiagnostics) => void,
    private readonly wait?: (milliseconds: number) => Promise<void>
  ) {}

  async transcribe(input: SpeechTranscriptionInput) {
    if (!this.config.apiKey) {
      throw new SpeechTranscriptionError('Speech transcription is not configured.', 503)
    }

    const audio = decodeAudio(input.data)
    if (audio.byteLength > speechTranscriptionMaxAudioBytes) {
      throw new SpeechTranscriptionError('Audio recording is too large.', 413)
    }

    const request = { audioBytes: audio.byteLength, format: input.format }
    let model = this.config.model
    let response: Response
    try {
      ;({ response, model } = await requestSpeechTranscription({
        model: this.config.model,
        onRetry: async (failure) => {
          const body = await failure.response.json().catch(() => null)
          this.onRetry?.(
            responseDiagnostics({ ...request, model: failure.model }, failure.response, body)
          )
        },
        send: (next) => {
          model = next
          return this.send(input, next)
        },
        wait: this.wait,
      }))
    } catch (error) {
      throw new SpeechTranscriptionError('Speech transcription is temporarily unavailable.', 503, {
        ...request,
        cause: errorMessage(error),
        model,
        phase: 'request',
      })
    }

    const diagnostics = { ...request, model }
    const body = await response.json().catch(() => null)
    if (!response.ok) {
      throw new SpeechTranscriptionError(
        response.status === 429
          ? 'Speech transcription is temporarily busy.'
          : 'Speech transcription is temporarily unavailable.',
        response.status === 429 ? 503 : 502,
        responseDiagnostics(diagnostics, response, body)
      )
    }

    const text = transcriptionText(body)
    if (text === undefined) {
      throw new SpeechTranscriptionError(
        'Speech transcription returned an invalid response.',
        502,
        responseDiagnostics(diagnostics, response)
      )
    }
    return { text }
  }

  private send(input: SpeechTranscriptionInput, model: string) {
    return this.fetcher('https://openrouter.ai/api/v1/audio/transcriptions', {
      body: JSON.stringify(openRouterTranscriptionBody({ ...input, model })),
      headers: {
        'Accept': 'application/json',
        'Authorization': `Bearer ${this.config.apiKey}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': envSiteUrl(),
        'X-OpenRouter-Title': 'Blame',
      },
      method: 'POST',
      signal: AbortSignal.timeout(this.config.timeoutMs),
    })
  }
}

function responseDiagnostics(
  request: Pick<SpeechTranscriptionDiagnostics, 'audioBytes' | 'format' | 'model'>,
  response: Response,
  body?: unknown
): SpeechTranscriptionDiagnostics {
  const error = upstreamError(body)
  return {
    ...request,
    phase: 'response',
    ...(error === undefined ? {} : { upstreamError: error }),
    upstreamGenerationId: response.headers.get('x-generation-id') ?? undefined,
    upstreamRequestId: response.headers.get('x-request-id') ?? undefined,
    upstreamStatus: response.status,
  }
}

function errorMessage(error: unknown) {
  if (error instanceof Error) return `${error.name}: ${error.message}`
  return String(error)
}

function upstreamError(value: unknown) {
  if (!value || typeof value !== 'object') return undefined
  const error = 'error' in value ? value.error : undefined
  if (typeof error === 'string') return truncate(error)
  if (
    error &&
    typeof error === 'object' &&
    'message' in error &&
    typeof error.message === 'string'
  ) {
    return truncate(error.message)
  }
  if ('message' in value && typeof value.message === 'string') return truncate(value.message)
  return undefined
}

function truncate(value: string) {
  return value.length > 500 ? `${value.slice(0, 500)}…` : value
}

function decodeAudio(data: string) {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data)) {
    throw new SpeechTranscriptionError('Audio recording is invalid.', 422)
  }
  const audio = Buffer.from(data, 'base64')
  if (audio.byteLength === 0) throw new SpeechTranscriptionError('Audio recording is empty.', 422)
  return audio
}

function transcriptionText(value: unknown) {
  if (!value || typeof value !== 'object' || !('text' in value)) return undefined
  const text = value.text
  return typeof text === 'string' ? text.trim() : undefined
}

function envSiteUrl() {
  return process.env.BLAME_SITE_URL ?? 'https://blame.dev'
}
