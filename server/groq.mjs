import Groq from 'groq-sdk';
import { RequestError } from './database.mjs';

// Groq's model list includes audio and moderation models. Intersect it with
// the documented text-chat models so every dropdown option works with this UI.
const textModels = [
  { id: 'openai/gpt-oss-20b', label: 'GPT OSS 20B' },
  { id: 'openai/gpt-oss-120b', label: 'GPT OSS 120B' },
  { id: 'llama-3.1-8b-instant', label: 'Llama 3.1 8B' },
  { id: 'llama-3.3-70b-versatile', label: 'Llama 3.3 70B' },
  { id: 'qwen/qwen3.8-27b', label: 'Qwen 3.8 27B' },
  { id: 'minimaxai/minimax-m2.7', label: 'MiniMax M2.7' },
  { id: 'meta-models/muse-spark-open', label: 'Muse Spark Open' },
];

export function createGroq(apiKey, baseURL) {
  const client = apiKey ? new Groq({ apiKey, baseURL, timeout: 15_000, maxRetries: 0 }) : null;
  let latest;
  let pending;

  async function models() {
    if (!client) throw new RequestError(503, 'Groq models are unavailable until the playground’s API key is configured.');
    if (latest?.expires > Date.now()) return latest.models;
    pending ??= client.models.list().then(({ data }) => {
      const active = new Set(data.filter(model => model.active !== false).map(model => model.id));
      const selectable = textModels.filter(model => active.has(model.id));
      if (!selectable.length) throw new RequestError(503, 'No text chat models are available for this Groq key.');
      latest = { models: selectable, expires: Date.now() + 60_000 };
      return selectable;
    }).catch(error => {
      if (error instanceof RequestError) throw error;
      if (error.status === 401 || error.status === 403) {
        throw new RequestError(503, 'Groq models are unavailable. The playground’s API key could not be authenticated.');
      }
      if (error.status === 429) throw new RequestError(429, 'Groq is rate limiting requests. Try again shortly.');
      throw new RequestError(502, 'Could not load Groq models. Try again shortly.');
    }).finally(() => { pending = null; });
    return pending;
  }

  async function* streamText(model, messages, signal) {
    const stream = await client.chat.completions.create({ model, messages, stream: true, max_completion_tokens: 2048 }, { signal });
    let finished = false;
    for await (const chunk of stream) {
      const choice = chunk.choices?.[0];
      const text = choice?.delta?.content;
      if (typeof text === 'string' && text.length) yield text;
      if (choice?.finish_reason) finished = true;
    }
    if (!finished) throw new Error('Incomplete Groq reply');
  }

  return { models, streamText };
}

export function replyError(error, timedOut, usingBackup) {
  if (timedOut || error?.name === 'APIConnectionTimeoutError') return 'The reply timed out. Try again.';
  if (usingBackup) {
    if (error?.name === 'ThrottlingException') return 'The Bedrock backup is rate limiting requests. Try again shortly.';
    return 'The Bedrock backup could not complete the reply. Try again.';
  }
  if (error?.status === 429) return 'Groq is rate limiting requests. Try again shortly.';
  if (error?.status === 400 || error?.status === 404) return 'Groq could not use this model for the message. Try again or choose another model.';
  return 'The reply was interrupted. Try again.';
}
