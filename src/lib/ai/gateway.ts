import * as z from 'zod/v4';
import { suggestOutputSchema, type SuggestOutput } from './schema';
import { AiError, type ModelClient } from './suggest';

/**
 * Adaptador para Vercel AI Gateway (API compatible con OpenAI Chat Completions).
 * Un mismo endpoint y una misma clave sirven para modelos de varios proveedores (`google/…`, `openai/…`, etc.).
 * Se usa `fetch` directo: es una API HTTP simple y evita sumar otra dependencia.
 */

export const GATEWAY_URL = 'https://ai-gateway.vercel.sh/v1/chat/completions';
/** Es el modelo del ejemplo de Vercel (US$ 0,10 / 0,40 por millón de tokens). Otras opciones económicas, en el README. */
export const GATEWAY_DEFAULT_MODEL = 'google/gemini-2.5-flash-lite';

/** No todos los modelos hacen cumplir `json_schema`: se refuerza el formato también en el prompt. */
const FORMAT_HINT = `

Formato de salida: respondé únicamente con JSON válido, sin texto adicional ni bloques de código, con esta forma exacta:
{"suggestions":[{"tone":"cercano","text":"..."},{"tone":"directo","text":"..."},{"tone":"breve","text":"..."}]}`;

interface ChatCompletion {
  model?: string;
  choices?: { message?: { content?: string | null }; finish_reason?: string | null }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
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

/** Esquema JSON para `response_format`, sin la clave `$schema` que algunos proveedores rechazan. */
function outputJsonSchema() {
  const { $schema: _ignored, ...schema } = z.toJSONSchema(suggestOutputSchema) as Record<string, unknown>;
  void _ignored;
  return schema;
}

function mapStatus(status: number): AiError {
  if (status === 402) return new AiError('quota', 'Se agotó el crédito de IA.');
  if (status === 429) return new AiError('busy', 'El servicio de IA está ocupado. Probá de nuevo en un momento.');
  if (status === 401 || status === 403) return new AiError('upstream', 'La función de IA no está bien configurada (clave inválida o sin permisos).');
  if (status === 404) return new AiError('upstream', 'El modelo de IA configurado no existe.');
  if (status >= 500) return new AiError('busy', 'El servicio de IA está ocupado. Probá de nuevo en un momento.');
  return new AiError('upstream', 'No se pudo comunicar con el servicio de IA. Probá de nuevo.');
}

export function createGatewayClient(opts: { apiKey: string; model?: string; fetchImpl?: typeof fetch; timeoutMs?: number }): ModelClient {
  const model = opts.model ?? GATEWAY_DEFAULT_MODEL;
  const doFetch = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 25_000;

  const post = async (body: Record<string, unknown>) => {
    try {
      const res = await doFetch(GATEWAY_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${opts.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const json = (await res.json().catch(() => null)) as ChatCompletion | null;
      return { status: res.status, ok: res.ok, json };
    } catch {
      // red caída, DNS o tiempo agotado
      throw new AiError('upstream', 'No se pudo comunicar con el servicio de IA. Probá de nuevo.');
    }
  };

  return {
    async complete({ system, user }) {
      // Pedido mínimo (modelo + mensajes): lo entienden todos los modelos. No se manda `temperature` ni `top_p`: varios modelos de
      // razonamiento (p. ej. gpt-5-nano, claude-haiku-5.5) rechazan valores distintos del predeterminado.
      const minimal = {
        model,
        messages: [
          { role: 'system', content: system + FORMAT_HINT },
          { role: 'user', content: user },
        ],
      };

      let res = await post({
        ...minimal,
        // Tope holgado: en modelos de razonamiento los tokens de "pensar" cuentan dentro del límite.
        max_completion_tokens: 4000,
        response_format: { type: 'json_schema', json_schema: { name: 'suggestions', strict: true, schema: outputJsonSchema() } },
      });
      // 400 = parámetro no admitido por ese modelo (response_format, max_completion_tokens…): se reintenta con el pedido mínimo
      // confiando en el prompt para el formato.
      if (res.status === 400) res = await post(minimal);
      if (!res.ok) throw mapStatus(res.status);

      const choice = res.json?.choices?.[0];
      const finish = choice?.finish_reason ?? null;
      return {
        parsed: parseSuggestJson(choice?.message?.content),
        stopReason: finish === 'length' ? 'max_tokens' : finish === 'content_filter' ? 'refusal' : 'end_turn',
        usage: { input_tokens: res.json?.usage?.prompt_tokens ?? 0, output_tokens: res.json?.usage?.completion_tokens ?? 0 },
        model: res.json?.model ?? model,
      };
    },
  };
}
