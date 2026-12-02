/**
 * Verificación de ID tokens de Firebase Auth sin librerías: se le pregunta a Firebase Auth (endpoint REST `accounts:lookup`),
 * que valida firma, vencimiento y proyecto (la clave web identifica el proyecto) y devuelve el uid.
 * Con el emulador de Auth (FIREBASE_AUTH_EMULATOR_HOST, solo desarrollo) se consulta al emulador.
 */

export const LOOKUP_URL = 'https://identitytoolkit.googleapis.com/v1/accounts:lookup';

/** Devuelve el uid, o null si el token no es válido. Lanza solo si no se pudo consultar a Firebase (red, 5xx). */
export async function verifyFirebaseIdToken(
  token: string,
  apiKey: string,
  opts: { fetchImpl?: typeof fetch; emulatorHost?: string; timeoutMs?: number } = {},
): Promise<string | null> {
  const doFetch = opts.fetchImpl ?? fetch;
  const base = opts.emulatorHost ? `http://${opts.emulatorHost}/identitytoolkit.googleapis.com/v1/accounts:lookup` : LOOKUP_URL;
  const res = await doFetch(`${base}?key=${encodeURIComponent(apiKey)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ idToken: token }),
    signal: AbortSignal.timeout(opts.timeoutMs ?? 8_000),
  });
  if (res.status >= 500 || res.status === 429) throw new Error(`Firebase Auth no disponible (${res.status})`);
  if (!res.ok) return null; // token vencido, mal formado o de otro proyecto (400)
  const json = (await res.json().catch(() => null)) as { users?: { localId?: string; disabled?: boolean }[] } | null;
  const user = json?.users?.[0];
  return user?.localId && !user.disabled ? user.localId : null;
}
