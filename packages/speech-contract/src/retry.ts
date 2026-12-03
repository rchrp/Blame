import { defaultSpeechTranscriptionModel } from "./limits.js";

// A provider that is busy or briefly down often answers a moment later, and
// another model often answers when the first still does not. Only answers
// that came back are retried: a timeout already made the person wait.

const retryableStatuses: ReadonlySet<number> = new Set([429, 500, 502, 503]);
const retryDelayMs = 1_000;
const longestRetryDelayMs = 5_000;

export type SpeechAttemptFailure = { model: string; response: Response };

/**
 * Asks the chosen model, asks it once more after a short wait, then asks the
 * default model. Returns the last answer; `onRetry` hears of the others.
 */
export async function requestSpeechTranscription(input: {
  model: string;
  onRetry?: (failure: SpeechAttemptFailure) => void | Promise<void>;
  send: (model: string) => Promise<Response>;
  wait?: (milliseconds: number) => Promise<void>;
}) {
  const { onRetry, send, wait = sleep } = input;
  const models = [input.model, input.model];
  if (input.model !== defaultSpeechTranscriptionModel) {
    models.push(defaultSpeechTranscriptionModel);
  }
  let model = models[0];
  let response = await send(model);
  for (const next of models.slice(1)) {
    if (!retryableStatuses.has(response.status)) break;
    const delay = next === model ? retryDelay(response) : 0;
    await onRetry?.({ model, response });
    if (delay) await wait(delay);
    model = next;
    response = await send(model);
  }
  return { model, response };
}

function retryDelay(response: Response) {
  const seconds = Number(response.headers.get("retry-after"));
  if (!(seconds > 0)) return retryDelayMs;
  return Math.min(seconds * 1_000, longestRetryDelayMs);
}

function sleep(milliseconds: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
}
