import type { Limiter } from './rate-limit';
import { suggestRequestSchema, type Suggestion } from './schema';
import { AiError, type SuggestResult } from './suggest';
import type { SuggestRequest } from './schema';

/**
 * Núcleo de POST /api/ai/suggest-message, sin dependencias de Next ni del SDK (todo inyectado),
 * para poder testear autenticación, validación, límites y mapeo de errores.
 *
 * Orden: autenticar → validar → ¿IA configurada? → límite de uso → modelo.
 */

export interface HandlerDeps {
  /** Verifica un ID token de Firebase y devuelve el uid, o null si es inválido. */
  verifyToken(token: string): Promise<string | null>;
  /** ¿El servidor corre contra Firebase real? Si no, es modo demo. */
  firebaseConfigured: boolean;
  /** Solo para desarrollo: permite usar la IA sin login en modo demo. */
  allowDemo: boolean;
  /** null si no hay ANTHROPIC_API_KEY. */
  suggest: ((input: SuggestRequest) => Promise<SuggestResult>) | null;
  limiter: Limiter;
  log?: (event: string, data: Record<string, unknown>) => void;
}

export interface HandlerInput {
  authorization: string | null;
  body: unknown;
}

export interface HandlerResponse {
  status: number;
  headers?: Record<string, string>;
  body: { suggestions: Suggestion[] } | { error: string; message: string; retryAfterSec?: number };
}

const fail = (status: number, error: string, message: string, extra: { headers?: Record<string, string>; retryAfterSec?: number } = {}): HandlerResponse => ({
  status,
  headers: extra.headers,
  body: { error, message, ...(extra.retryAfterSec ? { retryAfterSec: extra.retryAfterSec } : {}) },
});

export async function handleSuggest(input: HandlerInput, deps: HandlerDeps): Promise<HandlerResponse> {
  // 1) Autenticación
  let uid: string;
  if (deps.firebaseConfigured) {
    const token = /^Bearer\s+(.+)$/i.exec(input.authorization ?? '')?.[1];
    const verified = token ? await deps.verifyToken(token) : null;
    if (!verified) return fail(401, 'unauthorized', 'Iniciá sesión para usar las sugerencias con IA.');
    uid = verified;
  } else if (deps.allowDemo) {
    uid = 'demo'; // cupo compartido: en demo el límite funciona como tope global
  } else {
    return fail(403, 'demo_disabled', 'Las sugerencias con IA no están disponibles en modo demo.');
  }

  // 2) Validación del cuerpo
  const parsed = suggestRequestSchema.safeParse(input.body);
  if (!parsed.success) return fail(400, 'invalid_request', 'Los datos enviados no son válidos.');

  // 3) ¿Hay clave de IA?
  if (!deps.suggest) return fail(503, 'ai_unavailable', 'La función de IA no está configurada en este servidor.');

  // 4) Límite de uso
  const limit = deps.limiter.check(uid);
  if (!limit.ok) {
    return fail(429, 'rate_limited', `Llegaste al límite de sugerencias. Probá de nuevo en ${formatWait(limit.retryAfterSec)}.`, {
      headers: { 'Retry-After': String(limit.retryAfterSec) },
      retryAfterSec: limit.retryAfterSec,
    });
  }

  // 5) Modelo
  try {
    const result = await deps.suggest(parsed.data);
    deps.log?.('ai.suggest', { model: result.model, input_tokens: result.usage.input_tokens, output_tokens: result.usage.output_tokens, kind: parsed.data.kind });
    return { status: 200, body: { suggestions: result.suggestions } };
  } catch (e) {
    if (e instanceof AiError) {
      const status = e.code === 'busy' || e.code === 'quota' ? 503 : e.code === 'upstream' ? 502 : 422;
      deps.log?.('ai.error', { code: e.code });
      return fail(status, e.code, e.message);
    }
    deps.log?.('ai.error', { code: 'unknown' });
    return fail(500, 'internal', 'Ocurrió un error inesperado. Intentá de nuevo.');
  }
}

function formatWait(sec: number) {
  if (sec < 90) return `${sec} segundos`;
  const min = Math.ceil(sec / 60);
  return min < 90 ? `${min} minutos` : `${Math.ceil(min / 60)} horas`;
}
