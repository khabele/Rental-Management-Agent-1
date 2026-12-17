// Shared Claude client configuration.
import Anthropic from '@anthropic-ai/sdk';

export const MODEL = process.env.TAXPILOT_MODEL || 'claude-opus-5-5';

export function aiConfigured() {
  return Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
}

let client: Anthropic | null = null;
export function anthropic() {
  if (!client) client = new Anthropic();
  return client;
}

/** Refusal fallback (server-side): if the model declines a request, the API retries it on a fallback model. */
export const FALLBACK = { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const };

export function friendlyAiError(e: unknown): string {
  if (e instanceof Anthropic.AuthenticationError) return 'The AI key is invalid. Check ANTHROPIC_API_KEY.';
  if (e instanceof Anthropic.RateLimitError) return 'The AI service is busy. Try again in a minute.';
  if (e instanceof Anthropic.APIConnectionError) return 'Could not reach the AI service. Check the internet connection.';
  if (e instanceof Anthropic.BadRequestError) return 'The AI service could not process this request (the file may be too large or unreadable).';
  if (e instanceof Anthropic.APIError) return `The AI service returned an error (${e.status}). Try again later.`;
  return e instanceof Error ? e.message : 'The AI request failed.';
}

/** Mask numbers that look like SA ID numbers or bank/card account numbers before text is sent to the AI. */
export function maskSensitive(text: string): string {
  return text
    .replace(/\b\d{13}\b/g, '[ID number removed]')
    .replace(/\b\d{14,19}\b/g, (m) => `••••${m.slice(-4)}`); // card numbers (10-digit tax/VAT references are kept)
}
