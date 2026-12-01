import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';

/**
 * Verificación de ID tokens de Firebase Auth con `jose` y las claves públicas de Google.
 * No usa firebase-admin: su cadena de dependencias (jwks-rsa → jose ESM) falla en Node < 22.12.
 * Reglas oficiales: alg RS256, iss = https://securetoken.google.com/<projectId>, aud = <projectId>,
 * exp vigente y `sub` (uid) no vacío.
 */

export const FIREBASE_JWKS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

let remoteKeys: JWTVerifyGetKey | undefined;
const defaultKeys: JWTVerifyGetKey = (header, token) => {
  remoteKeys ??= createRemoteJWKSet(new URL(FIREBASE_JWKS_URL));
  return remoteKeys(header, token);
};

/** Devuelve el uid, o null si el token no es válido. Lanza solo ante fallas de red al obtener las claves. */
export async function verifyFirebaseIdToken(token: string, projectId: string, keys: JWTVerifyGetKey = defaultKeys): Promise<string | null> {
  try {
    const { payload } = await jwtVerify(token, keys, {
      algorithms: ['RS256'],
      issuer: `https://securetoken.google.com/${projectId}`,
      audience: projectId,
    });
    return typeof payload.sub === 'string' && payload.sub.length > 0 ? payload.sub : null;
  } catch (e) {
    const code = (e as { code?: string }).code ?? '';
    // Errores de red/descarga de claves: son de infraestructura, no un token inválido.
    if (code === 'ERR_JWKS_TIMEOUT' || (e instanceof TypeError && /fetch/i.test(e.message)) || (code === 'ERR_JOSE_GENERIC' && /JWKS|fetch/i.test((e as Error).message))) throw e;
    return null;
  }
}
