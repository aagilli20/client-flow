import { ApiError, GoogleGenAI } from '@google/genai';
import { suggestOutputSchema, type SuggestOutput } from './schema';
import { AiError, type ModelClient } from './suggest';

/**
 * Adaptador para Gemini con el SDK oficial `@google/genai` (Google AI Studio).
 * La clave gratuita se crea en https://aistudio.google.com/apikey (el nivel gratuito tiene límites por minuto y por día;
 * si se superan la API responde 429). El SDK solo se usa en el servidor.
 */

export const GEMINI_DEFAULT_MODEL = 'gemini-2.5-flash-lite';

/** Se refuerza el formato también en el prompt: además de pedir JSON a la API, algunos modelos lo envuelven en ```json. */
const FORMAT_HINT = `

Formato de salida: respondé únicamente con JSON válido, sin texto adicional ni bloques de código, con esta forma exacta:
{"suggestions":[{"tone":"cercano","text":"..."},{"tone":"directo","text":"..."},{"tone":"breve","text":"..."}]}`;

/** Lo mínimo del cliente del SDK que se usa; permite inyectar uno simulado en los tests. */
export interface GeminiLike {
  models: {
    generateContent(params: { model: string; contents: string; config?: Record<string, unknown> }): Promise<{
      text?: string;
      candidates?: { finishReason?: string }[];
      promptFeedback?: { blockReason?: string };
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
      modelVersion?: string;
    }>;
  };
}

/** Extrae el JSON de la respuesta aunque venga en un bloque ```json o con texto alrededor, y lo valida con el esquema. */
export function parseSuggestJson(text: string | null | undefined): SuggestOutput | null {
  if (!text) return null;
  const unfenced = text.replace(/```(?:json)?/gi, '');
  const start = unfenced.indexOf('{');
  const end = unfenced.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = suggestOutputSchema.safeParse(JSON.parse(unfenced.slice(start, end + 1)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function statusOf(e: unknown): number | null {
  if (e instanceof ApiError) return e.status;
  const s = (e as { status?: unknown } | null)?.status;
  return typeof s === 'number' ? s : null;
}

function mapError(e: unknown): AiError {
  const status = statusOf(e);
  const message = e instanceof Error ? e.message : String(e);
  // Detalle técnico para el log del servidor (sin datos del usuario): el mensaje de Google sobre la clave, el modelo o la cuota.
  const detail = `${status ?? 'sin-status'} ${message}`.replace(/\s+/g, ' ').slice(0, 300);
  let err: AiError;
  if (status === 429) err = new AiError('busy', 'Se alcanzó el límite de uso gratuito de la IA. Probá de nuevo en un rato.');
  else if (status === 404) err = new AiError('upstream', 'El modelo de IA configurado no existe o no está disponible para tu clave.');
  else if (status === 401 || status === 403 || (status === 400 && /API[_ ]KEY/i.test(message)))
    err = new AiError('upstream', 'La función de IA no está bien configurada (clave inválida o sin permisos).');
  else if (status !== null && status >= 500) err = new AiError('busy', 'El servicio de IA está ocupado. Probá de nuevo en un momento.');
  else err = new AiError('upstream', 'No se pudo comunicar con el servicio de IA. Probá de nuevo.');
  err.detail = detail;
  return err;
}

export function createGeminiClient(opts: { apiKey: string; model?: string; ai?: GeminiLike; timeoutMs?: number }): ModelClient {
  const model = opts.model ?? GEMINI_DEFAULT_MODEL;
  const ai: GeminiLike = opts.ai ?? new GoogleGenAI({ apiKey: opts.apiKey });
  const timeoutMs = opts.timeoutMs ?? 25_000;

  return {
    async complete({ system, user }) {
      let res: Awaited<ReturnType<GeminiLike['models']['generateContent']>>;
      try {
        res = await ai.models.generateContent({
          model,
          contents: user,
          config: {
            systemInstruction: system + FORMAT_HINT,
            responseMimeType: 'application/json',
            // Tope holgado: en los modelos con "razonamiento" los tokens de pensar cuentan dentro del límite.
            maxOutputTokens: 4000,
            abortSignal: AbortSignal.timeout(timeoutMs),
          },
        });
      } catch (e) {
        throw mapError(e);
      }

      const finish = res.candidates?.[0]?.finishReason ?? null;
      const blocked = Boolean(res.promptFeedback?.blockReason) || finish === 'SAFETY' || finish === 'PROHIBITED_CONTENT' || finish === 'BLOCKLIST';
      return {
        parsed: parseSuggestJson(res.text),
        stopReason: blocked ? 'refusal' : finish === 'MAX_TOKENS' ? 'max_tokens' : 'end_turn',
        usage: { input_tokens: res.usageMetadata?.promptTokenCount ?? 0, output_tokens: res.usageMetadata?.candidatesTokenCount ?? 0 },
        model: res.modelVersion ?? model,
      };
    },
  };
}
