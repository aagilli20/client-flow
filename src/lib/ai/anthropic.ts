import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { suggestOutputSchema } from './schema';
import { AiError, type ModelClient } from './suggest';

/** Modelo por defecto; se puede cambiar con AI_MODEL (por ejemplo a uno más barato). */
export const DEFAULT_MODEL = 'claude-opus-5-5';

/**
 * Adaptador del SDK real. Decisiones:
 * - Salida estructurada con `output_config.format` (no `tool_choice` forzado: Opus 5.5 lo rechaza con 400).
 * - `effort: 'low'`: es una redacción corta; el esfuerzo por defecto de Opus 5.5 es `medium`.
 * - Sin `thinking` explícito: en Opus 5.5 el pensamiento adaptativo siempre está activo.
 * - `fallbacks: 'default'`: si un clasificador de seguridad declina, la API reintenta en el modelo recomendado.
 */
export function createAnthropicClient(opts: { apiKey: string; model?: string }): ModelClient {
  // `authToken: null` evita que una variable ANTHROPIC_AUTH_TOKEN del entorno (otra credencial) reemplace a la clave configurada.
  const client = new Anthropic({ apiKey: opts.apiKey, authToken: null });
  const model = opts.model ?? DEFAULT_MODEL;

  return {
    async complete({ system, user }) {
      try {
        const res = await client.beta.messages.parse({
          model,
          max_tokens: 4000,
          system,
          messages: [{ role: 'user', content: user }],
          output_config: { effort: 'low', format: zodOutputFormat(suggestOutputSchema) },
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
        });
        return {
          parsed: res.parsed_output ?? null,
          stopReason: res.stop_reason,
          usage: { input_tokens: res.usage.input_tokens, output_tokens: res.usage.output_tokens },
          model: res.model,
        };
      } catch (e) {
        // Sin crédito o con tope de gasto alcanzado, la API responde 400 (o 429 enforced_spend_limit_reached); no hay un código
        // propio, así que es el único caso donde se mira el texto del error.
        if ((e instanceof Anthropic.BadRequestError || e instanceof Anthropic.RateLimitError) && /credit balance|usage limits|spend limit/i.test(e.message)) {
          throw new AiError('quota', 'Se agotó el crédito de IA.');
        }
        // El resto se evalúa de lo más específico a lo más general, sin comparar el texto.
        if (e instanceof Anthropic.RateLimitError || e instanceof Anthropic.InternalServerError) {
          throw new AiError('busy', 'El servicio de IA está ocupado. Probá de nuevo en un momento.');
        }
        if (e instanceof Anthropic.APIError || e instanceof Anthropic.APIConnectionError) {
          throw new AiError('upstream', 'No se pudo comunicar con el servicio de IA. Probá de nuevo.');
        }
        throw e;
      }
    },
  };
}
