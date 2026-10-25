// OpenRouter client configuration placeholder
// Full implementation will be added during AI assistant feature implementation
// Per spec.md section 7: OpenRouter is the initial model gateway

import OpenAI from 'openai';

export function createOpenRouterClient(env: { OPENROUTER_API_KEY: string; OPENROUTER_MODEL: string }) {
  if (!env.OPENROUTER_API_KEY) {
    throw new Error('OPENROUTER_API_KEY is required');
  }

  return new OpenAI({
    baseURL: 'https://openrouter.ai/api/v1',
    apiKey: env.OPENROUTER_API_KEY,
    defaultHeaders: {
      'HTTP-Referer': 'https://campusos.app',
      'X-Title': 'CampusOS',
    },
  });
}

export const DEFAULT_MODEL = 'openrouter/auto';