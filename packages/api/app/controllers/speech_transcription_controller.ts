import SpeechTranscriptionRateLimiter from '#services/speech_transcription_rate_limiter'
import SpeechTranscriptionService, {
  SpeechTranscriptionError,
} from '#services/speech_transcription_service'
import { speechTranscriptionConfig } from '#config/speech_transcription'
import { transcribeSpeechValidator } from '#validators/speech_transcription'
import type { HttpContext } from '@adonisjs/core/http'

const config = speechTranscriptionConfig()
const rateLimiter = new SpeechTranscriptionRateLimiter(
  config.requestsPerMinute,
  config.maxConcurrentPerUser
)

export default class SpeechTranscriptionController {
  async store({ auth, request, response, logger }: HttpContext) {
    const reservation = rateLimiter.acquire(auth.getUserOrFail().id)
    if (!reservation) {
      response.header('Retry-After', '60')
      return response.tooManyRequests({
        message: 'Speech transcription rate limit reached. Please try again shortly.',
      })
    }

    try {
      const input = await request.validateUsing(transcribeSpeechValidator)
      const service = new SpeechTranscriptionService(config, fetch, (diagnostics) => {
        logger.warn(
          { event_name: 'blame.speech_transcription.upstream_retry', ...diagnostics },
          'Speech transcription retried after an upstream failure'
        )
      })
      return await service.transcribe(input)
    } catch (error) {
      if (error instanceof SpeechTranscriptionError) {
        if (error.diagnostics) {
          logger.warn(
            {
              event_name: 'blame.speech_transcription.upstream_failure',
              ...error.diagnostics,
            },
            'Speech transcription upstream request failed'
          )
        }
        return response.status(error.status).send({ message: error.message })
      }
      throw error
    } finally {
      rateLimiter.release(reservation)
    }
  }
}
