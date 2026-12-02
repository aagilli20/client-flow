import { buildUserPrompt, SYSTEM_PROMPT } from './prompt';
import { MAX_MESSAGE_CHARS, TONES, type SuggestOutput, type SuggestRequest, type Suggestion } from './schema';

/**
 * Lógica de "Sugerir mensaje" independiente del SDK: recibe un `ModelClient`, así se testea
 * con un modelo simulado y el proveedor real queda aislado en `gemini.ts`.
 */

export interface ModelUsage {
  input_tokens: number;
  output_tokens: number;
}

export interface ModelReply {
  parsed: SuggestOutput | null;
  stopReason: string | null;
  usage: ModelUsage;
  model: string;
}

export interface ModelClient {
  complete(args: { system: string; user: string }): Promise<ModelReply>;
}

export type AiErrorCode = 'refused' | 'truncated' | 'invalid' | 'busy' | 'upstream' | 'quota';

export class AiError extends Error {
  /** Detalle técnico solo para el log del servidor; nunca se envía al navegador. */
  detail?: string;
  constructor(
    public code: AiErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'AiError';
  }
}

export interface SuggestResult {
  suggestions: Suggestion[];
  usage: ModelUsage;
  model: string;
}

/** Deja una opción por tono (en orden fijo), sin vacías, recortadas al máximo permitido. */
export function normalizeSuggestions(output: SuggestOutput): Suggestion[] {
  const out: Suggestion[] = [];
  for (const tone of TONES) {
    const hit = output.suggestions.find((s) => s.tone === tone && s.text.trim().length > 0);
    if (!hit) continue;
    let text = hit.text.trim();
    if (text.length > MAX_MESSAGE_CHARS) text = text.slice(0, MAX_MESSAGE_CHARS - 1).trimEnd() + '…';
    out.push({ tone, text });
  }
  return out;
}

export async function suggestMessages(client: ModelClient, input: SuggestRequest, today: string): Promise<SuggestResult> {
  const reply = await client.complete({ system: SYSTEM_PROMPT, user: buildUserPrompt(input, today) });

  // El modelo puede negarse por sus clasificadores de seguridad: es un 200 con stop_reason "refusal".
  if (reply.stopReason === 'refusal') {
    throw new AiError('refused', 'El modelo no pudo redactar este mensaje. Probá reformulando las notas o escribilo a mano.');
  }
  if (reply.stopReason === 'max_tokens') throw new AiError('truncated', 'La respuesta se cortó. Intentá de nuevo.');

  const suggestions = reply.parsed ? normalizeSuggestions(reply.parsed) : [];
  if (suggestions.length === 0) throw new AiError('invalid', 'No pude generar sugerencias válidas. Intentá de nuevo.');
  return { suggestions, usage: reply.usage, model: reply.model };
}
