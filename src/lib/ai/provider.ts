import { createGeminiClient, GEMINI_DEFAULT_MODEL } from './gemini';
import type { ModelClient } from './suggest';

/**
 * Proveedor de IA según el entorno del servidor: Gemini (Google AI Studio) con GEMINI_API_KEY.
 * AI_MODEL cambia el modelo (por defecto gemini-2.5-flash-lite). Sin clave devuelve null y la función queda desactivada.
 */

export interface Provider {
  name: 'gemini';
  model: string;
  client: ModelClient;
}

type Env = Record<string, string | undefined>;

export function createProviderFromEnv(env: Env, fetchImpl?: typeof fetch): Provider | null {
  const apiKey = env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  const model = env.AI_MODEL?.trim() || GEMINI_DEFAULT_MODEL;
  return { name: 'gemini', model, client: createGeminiClient({ apiKey, model, fetchImpl }) };
}
