import { getFirebase, isFirebaseConfigured } from '@/lib/firebase/config';
import type { SuggestRequest, Suggestion } from './schema';

/** Pedido desde el navegador a /api/ai/suggest-message. La clave de IA vive solo en el servidor. */

export class AiRequestError extends Error {
  constructor(
    public code: string,
    message: string,
    public retryAfterSec?: number,
  ) {
    super(message);
    this.name = 'AiRequestError';
  }
}

export async function requestSuggestions(input: SuggestRequest): Promise<Suggestion[]> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (isFirebaseConfigured) {
    // El servidor verifica este token: así nadie ajeno puede gastar el crédito de IA.
    const token = await getFirebase().auth.currentUser?.getIdToken();
    if (token) headers.Authorization = `Bearer ${token}`;
  }

  let res: Response;
  try {
    res = await fetch('/api/ai/suggest-message', { method: 'POST', headers, body: JSON.stringify(input) });
  } catch {
    throw new AiRequestError('network', 'Sin conexión. Revisá tu internet e intentá de nuevo.');
  }

  const data = (await res.json().catch(() => null)) as { suggestions?: Suggestion[]; error?: string; message?: string; retryAfterSec?: number } | null;
  if (!res.ok || !data?.suggestions) {
    throw new AiRequestError(data?.error ?? 'error', data?.message ?? 'No se pudo generar la sugerencia. Intentá de nuevo.', data?.retryAfterSec);
  }
  return data.suggestions;
}
