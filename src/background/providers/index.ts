import type { ProviderId } from '../../types';
import { streamAnthropic } from './anthropic';
import { streamGemini } from './gemini';
import { streamOllama } from './ollama';
import { streamOpenAI } from './openai';
import type { StreamFn } from './types';

const IMPLEMENTATIONS: Record<ProviderId, StreamFn> = {
  openai: streamOpenAI,
  anthropic: streamAnthropic,
  gemini: streamGemini,
  ollama: streamOllama,
};

export function getProviderStream(provider: ProviderId): StreamFn {
  return IMPLEMENTATIONS[provider];
}

export { ApiError, describeError, isRetryable } from './errors';
export type { StreamParams, StreamFn } from './types';
