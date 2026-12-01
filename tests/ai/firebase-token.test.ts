import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTPayload } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { verifyFirebaseIdToken } from '@/lib/ai/firebase-token';

const PROJECT = 'demo-project';
let privateKey: CryptoKey;
let otherKey: CryptoKey;
let keys: ReturnType<typeof createLocalJWKSet>;

beforeAll(async () => {
  const pair = await generateKeyPair('RS256');
  privateKey = pair.privateKey;
  otherKey = (await generateKeyPair('RS256')).privateKey;
  keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }] });
});

function sign(over: JWTPayload = {}, opts: { key?: CryptoKey; kid?: string; exp?: string | number } = {}) {
  return new SignJWT({ ...over })
    .setProtectedHeader({ alg: 'RS256', kid: opts.kid ?? 'k1' })
    .setIssuer(`https://securetoken.google.com/${PROJECT}`)
    .setAudience(PROJECT)
    .setSubject('uid-1')
    .setIssuedAt()
    .setExpirationTime(opts.exp ?? '1h')
    .sign(opts.key ?? privateKey);
}

describe('verifyFirebaseIdToken', () => {
  it('acepta un token válido y devuelve el uid', async () => {
    expect(await verifyFirebaseIdToken(await sign(), PROJECT, keys)).toBe('uid-1');
  });
  it('rechaza un token vencido', async () => {
    expect(await verifyFirebaseIdToken(await sign({}, { exp: Math.floor(Date.now() / 1000) - 3600 }), PROJECT, keys)).toBeNull();
  });
  it('rechaza audiencia o emisor de otro proyecto', async () => {
    expect(await verifyFirebaseIdToken(await sign(), 'otro-proyecto', keys)).toBeNull();
    const t = await new SignJWT({}).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setIssuer('https://evil.example').setAudience(PROJECT).setSubject('u').setExpirationTime('1h').sign(privateKey);
    expect(await verifyFirebaseIdToken(t, PROJECT, keys)).toBeNull();
  });
  it('rechaza firma de otra clave y token alterado', async () => {
    expect(await verifyFirebaseIdToken(await sign({}, { key: otherKey }), PROJECT, keys)).toBeNull();
    const t = await sign();
    const [h, , s] = t.split('.');
    const fake = Buffer.from(JSON.stringify({ iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, sub: 'admin', exp: 9999999999 })).toString('base64url');
    expect(await verifyFirebaseIdToken(`${h}.${fake}.${s}`, PROJECT, keys)).toBeNull();
  });
  it('rechaza sin sub, alg none y basura', async () => {
    const noSub = await new SignJWT({}).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setIssuer(`https://securetoken.google.com/${PROJECT}`).setAudience(PROJECT).setExpirationTime('1h').sign(privateKey);
    expect(await verifyFirebaseIdToken(noSub, PROJECT, keys)).toBeNull();
    const none = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(`{"iss":"https://securetoken.google.com/${PROJECT}","aud":"${PROJECT}","sub":"x","exp":9999999999}`).toString('base64url')}.`;
    expect(await verifyFirebaseIdToken(none, PROJECT, keys)).toBeNull();
    expect(await verifyFirebaseIdToken('abc', PROJECT, keys)).toBeNull();
  });
});
