import { todayStr } from '@/lib/dates';
import type { HandlerDeps } from './handler';
import { decodeJwt } from 'jose';
import { verifyFirebaseIdToken } from './firebase-token';
import { createProviderFromEnv } from './provider';
import { createLimiter } from './rate-limit';
import { suggestMessages } from './suggest';

/**
 * Dependencias reales de la ruta /api/ai/suggest-message (solo servidor).
 * Todo se lee de variables de entorno del servidor; la clave de IA nunca llega al navegador.
 */

const num = (v: string | undefined, fallback: number) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

// Instancia única por proceso (el límite es por instancia, ver rate-limit.ts).
let limiter: ReturnType<typeof createLimiter> | undefined;

function getLimiter() {
  limiter ??= createLimiter([
    { max: num(process.env.AI_LIMIT_PER_HOUR, 20), windowMs: 3_600_000 },
    { max: num(process.env.AI_LIMIT_PER_DAY, 60), windowMs: 86_400_000 },
  ]);
  return limiter;
}

/**
 * Producción: jose + claves públicas de Google. Esta ruta NO importa firebase-admin (ni siquiera dinámicamente):
 * su cadena jwks-rsa → jose (ESM) rompe en Node < 22.12 y el bundler la evalúa al cargar la ruta.
 * Con el emulador de Auth (solo desarrollo) los tokens van sin firma: se lee el uid sin verificar.
 */
async function verifyFirebaseToken(projectId: string, token: string): Promise<string | null> {
  if (process.env.FIREBASE_AUTH_EMULATOR_HOST && process.env.NODE_ENV !== 'production') {
    try {
      const sub = decodeJwt(token).sub;
      return typeof sub === 'string' && sub ? sub : null;
    } catch {
      return null;
    }
  }
  return verifyFirebaseIdToken(token, projectId);
}

export function getHandlerDeps(): HandlerDeps {
  const projectId = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID;
  const firebaseConfigured = Boolean(process.env.NEXT_PUBLIC_FIREBASE_API_KEY && projectId);
  const provider = createProviderFromEnv(process.env);

  return {
    firebaseConfigured,
    allowDemo: process.env.AI_ALLOW_DEMO === 'true',
    limiter: getLimiter(),
    verifyToken: async (token) => (projectId ? verifyFirebaseToken(projectId, token) : null),
    suggest: provider ? (input) => suggestMessages(provider.client, input, todayStr()) : null,
    // Solo cuentas de tokens y tipo: nunca se registra el contenido de notas ni mensajes.
    log: (event, data) => console.info(event, JSON.stringify({ provider: provider?.name, ...data })),
  };
}
