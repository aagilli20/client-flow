import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { todayStr } from '@/lib/dates';
import type { HandlerDeps } from './handler';
import { createProviderFromEnv } from './provider';
import { createLimiter } from './rate-limit';
import { suggestMessages } from './suggest';

/**
 * Dependencias reales de la ruta /api/ai/suggest-message (solo servidor).
 * Todo se lee de variables de entorno del servidor; la clave de IA nunca llega al navegador.
 */

const APP_NAME = 'clientflow-ai';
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

/** verifyIdToken solo necesita el projectId (valida contra las claves públicas de Google): no hace falta una service account. */
function firebaseAdminApp(projectId: string) {
  return getApps().find((a) => a.name === APP_NAME) ?? initializeApp({ projectId }, APP_NAME);
}

export function getHandlerDeps(): HandlerDeps {
  const projectId = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID;
  const firebaseConfigured = Boolean(process.env.NEXT_PUBLIC_FIREBASE_API_KEY && projectId);
  const provider = createProviderFromEnv(process.env);

  return {
    firebaseConfigured,
    allowDemo: process.env.AI_ALLOW_DEMO === 'true',
    limiter: getLimiter(),
    verifyToken: async (token) => {
      if (!projectId) return null;
      try {
        return (await getAuth(firebaseAdminApp(projectId)).verifyIdToken(token)).uid;
      } catch {
        return null; // token vencido, mal formado o de otro proyecto
      }
    },
    suggest: provider ? (input) => suggestMessages(provider.client, input, todayStr()) : null,
    // Solo cuentas de tokens y tipo: nunca se registra el contenido de notas ni mensajes.
    log: (event, data) => console.info(event, JSON.stringify({ provider: provider?.name, ...data })),
  };
}
