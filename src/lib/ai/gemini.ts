import { suggestOutputSchema, type SuggestOutput } from './schema';
import { AiError, type ModelClient } from './suggest';

/**
 * Adaptador para la API de Gemini (Google AI Studio). Se usa `fetch` directo: es una API HTTP simple y evita sumar
 * dependencias. La clave gratuita se crea en https://aistudio.google.com/apikey (el nivel gratuito tiene límites por
 * minuto y por día; si se superan la API responde 429).
 */

export const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';
export const GEMINI_DEFAULT_MODEL = 'gemini-2.5-flash-lite';

/** Se refuerza el formato también en el prompt: además de pedir JSON a la API, algunos modelos lo envuelven en ```json. */
const FORMAT_HINT = `

Formato de salida: respondé únicamente con JSON válido, sin texto adicional ni bloques de código, con esta forma exacta:
{"suggestions":[{"tone":"cercano","text":"..."},{"tone":"directo","text":"..."},{"tone":"breve","text":"..."}]}`;

interface GeminiResponse {
  candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
  modelVersion?: string;
  error?: { status?: string; message?: string };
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

function mapStatus(status: number, json: GeminiResponse | null): AiError {
  if (status === 429) return new AiError('busy', 'Se alcanzó el límite de uso gratuito de la IA. Probá de nuevo en un rato.');
  if (status === 404) return new AiError('upstream', 'El modelo de IA configurado no existe.');
  if (status === 401 || status === 403 || (status === 400 && /API_KEY|API key/i.test(json?.error?.message ?? '')))
    return new AiError('upstream', 'La función de IA no está bien configurada (clave inválida o sin permisos).');
  if (status >= 500) return new AiError('busy', 'El servicio de IA está ocupado. Probá de nuevo en un momento.');
  return new AiError('upstream', 'No se pudo comunicar con el servicio de IA. Probá de nuevo.');
}

export function createGeminiClient(opts: { apiKey: string; model?: string; fetchImpl?: typeof fetch; timeoutMs?: number }): ModelClient {
  const model = opts.model ?? GEMINI_DEFAULT_MODEL;
  const doFetch = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 25_000;

  return {
    async complete({ system, user }) {
      let status: number;
      let json: GeminiResponse | null;
      try {
        // La clave va en un header (no en la URL) para que no quede en logs de proxys.
        const res = await doFetch(`${GEMINI_BASE_URL}/${encodeURIComponent(model)}:generateContent`, {
          method: 'POST',
          headers: { 'x-goog-api-key': opts.apiKey, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: system + FORMAT_HINT }] },
            contents: [{ role: 'user', parts: [{ text: user }] }],
            // Tope holgado: en los modelos con "razonamiento" los tokens de pensar cuentan dentro del límite.
            generationConfig: { responseMimeType: 'application/json', maxOutputTokens: 4000 },
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        status = res.status;
        json = (await res.json().catch(() => null)) as GeminiResponse | null;
        if (!res.ok) throw mapStatus(status, json);
      } catch (e) {
        if (e instanceof AiError) throw e;
        // red caída, DNS o tiempo agotado
        throw new AiError('upstream', 'No se pudo comunicar con el servicio de IA. Probá de nuevo.');
      }

      const candidate = json?.candidates?.[0];
      const finish = candidate?.finishReason ?? null;
      const blocked = Boolean(json?.promptFeedback?.blockReason) || finish === 'SAFETY' || finish === 'PROHIBITED_CONTENT' || finish === 'BLOCKLIST';
      const text = candidate?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
      return {
        parsed: parseSuggestJson(text),
        stopReason: blocked ? 'refusal' : finish === 'MAX_TOKENS' ? 'max_tokens' : 'end_turn',
        usage: { input_tokens: json?.usageMetadata?.promptTokenCount ?? 0, output_tokens: json?.usageMetadata?.candidatesTokenCount ?? 0 },
        model: json?.modelVersion ?? model,
      };
    },
  };
}
