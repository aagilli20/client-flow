import { describe, expect, it, vi } from 'vitest';
import { LOOKUP_URL, verifyFirebaseIdToken } from '@/lib/ai/firebase-token';

const reply = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status });
const fetchOnce = (res: Response) => vi.fn(async () => res) as unknown as typeof fetch & { mock: { calls: [string, RequestInit][] } };

describe('verifyFirebaseIdToken', () => {
  it('token válido → uid; consulta accounts:lookup con la clave web y el token en el cuerpo', async () => {
    const f = fetchOnce(reply(200, { users: [{ localId: 'uid-1' }] }));
    expect(await verifyFirebaseIdToken('tok', 'web-key', { fetchImpl: f })).toBe('uid-1');
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe(`${LOOKUP_URL}?key=web-key`);
    expect(JSON.parse(init.body as string)).toEqual({ idToken: 'tok' });
  });
  it('token inválido, vencido o de otro proyecto (400) → null', async () => {
    expect(await verifyFirebaseIdToken('x', 'k', { fetchImpl: fetchOnce(reply(400, { error: { message: 'INVALID_ID_TOKEN' } })) })).toBeNull();
  });
  it('usuario deshabilitado o respuesta sin usuarios → null', async () => {
    expect(await verifyFirebaseIdToken('x', 'k', { fetchImpl: fetchOnce(reply(200, { users: [{ localId: 'u', disabled: true }] })) })).toBeNull();
    expect(await verifyFirebaseIdToken('x', 'k', { fetchImpl: fetchOnce(reply(200, {})) })).toBeNull();
  });
  it('falla de Firebase (5xx, 429) o de red → lanza (no es un token inválido)', async () => {
    await expect(verifyFirebaseIdToken('x', 'k', { fetchImpl: fetchOnce(reply(503)) })).rejects.toThrow();
    await expect(verifyFirebaseIdToken('x', 'k', { fetchImpl: fetchOnce(reply(429)) })).rejects.toThrow();
    const boom = vi.fn(async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch;
    await expect(verifyFirebaseIdToken('x', 'k', { fetchImpl: boom })).rejects.toThrow();
  });
  it('con emulador consulta al emulador', async () => {
    const f = fetchOnce(reply(200, { users: [{ localId: 'e1' }] }));
    await verifyFirebaseIdToken('t', 'k', { fetchImpl: f, emulatorHost: '127.0.0.1:9099' });
    expect(f.mock.calls[0]![0]).toBe('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:lookup?key=k');
  });
});
