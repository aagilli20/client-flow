import { describe, expect, it, vi } from 'vitest';
import { createGeminiClient, GEMINI_BASE_URL, GEMINI_DEFAULT_MODEL, parseSuggestJson } from '@/lib/ai/gemini';
import { createProviderFromEnv } from '@/lib/ai/provider';
import { suggestMessages } from '@/lib/ai/suggest';
import type { AiError } from '@/lib/ai/suggest';

const OUTPUT = { suggestions: [{ tone: 'cercano', text: 'Hola Lu, ¿cómo andás?' }, { tone: 'directo', text: '¿Hablamos mañana?' }, { tone: 'breve', text: 'Hola, ¿charlamos?' }] };
const gen = (text: string, extra: Record<string, unknown> = {}) => ({
  candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP' }],
  usageMetadata: { promptTokenCount: 500, candidatesTokenCount: 120 },
  modelVersion: 'gemini-2.5-flash-lite',
  ...extra,
});
const reply = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const fetchSeq = (...responses: Response[]) => {
  const f = vi.fn(async () => responses.shift() ?? reply(500));
  return f as unknown as typeof fetch & { mock: { calls: [string, RequestInit][] } };
};
const req = { kind: 'prospect' as const, name: 'Lucía Fernández', channel: 'whatsapp' as const, notes: 'Muy interesada' };
const ask = (c: ReturnType<typeof createGeminiClient>) => c.complete({ system: 's', user: 'u' });

describe('parseSuggestJson', () => {
  it('JSON plano, en bloque ```json y con texto alrededor', () => {
    const raw = JSON.stringify(OUTPUT);
    expect(parseSuggestJson(raw)).toEqual(OUTPUT);
    expect(parseSuggestJson('```json\n' + raw + '\n```')).toEqual(OUTPUT);
    expect(parseSuggestJson('Acá van:\n' + raw + '\nListo')).toEqual(OUTPUT);
  });
  it('null si no hay JSON, está roto o no cumple el esquema', () => {
    for (const v of [null, undefined, '', 'hola', '{roto', '{"suggestions":[{"tone":"gracioso","text":"x"}]}', '{"otra":1}']) expect(parseSuggestJson(v), String(v)).toBeNull();
  });
});

describe('createGeminiClient', () => {
  it('manda el pedido al modelo con la clave en el header, el prompt y la salida JSON', async () => {
    const f = fetchSeq(reply(200, gen(JSON.stringify(OUTPUT))));
    const client = createGeminiClient({ apiKey: 'g-key', fetchImpl: f });
    const r = await suggestMessages(client, req, '2026-10-04');
    const [url, init] = f.mock.calls[0]!;
    const body = JSON.parse(init.body as string);
    expect(url).toBe(`${GEMINI_BASE_URL}/${GEMINI_DEFAULT_MODEL}:generateContent`);
    expect(url).not.toContain('g-key');
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('g-key');
    expect(body.systemInstruction.parts[0].text).toContain('Formato de salida');
    expect(body.contents).toHaveLength(1);
    expect(body.contents[0].role).toBe('user');
    expect(body.generationConfig).toMatchObject({ responseMimeType: 'application/json', maxOutputTokens: 4000 });
    expect(JSON.stringify(body)).not.toContain('Fernández'); // el apellido no viaja
    expect(JSON.stringify(body)).not.toContain('g-key');
    expect(r.suggestions.map((s) => s.tone)).toEqual(['cercano', 'directo', 'breve']);
    expect(r.usage).toEqual({ input_tokens: 500, output_tokens: 120 });
  });

  it('usa el modelo configurado y el por defecto es Gemini Flash Lite', async () => {
    expect(GEMINI_DEFAULT_MODEL).toBe('gemini-2.5-flash-lite');
    const f = fetchSeq(reply(200, gen(JSON.stringify(OUTPUT))));
    await ask(createGeminiClient({ apiKey: 'k', model: 'gemini-2.5-flash', fetchImpl: f }));
    expect(f.mock.calls[0]![0]).toContain('/gemini-2.5-flash:generateContent');
  });

  it('une las partes de texto y tolera ```json', async () => {
    const half = JSON.stringify(OUTPUT);
    const f = fetchSeq(reply(200, { candidates: [{ content: { parts: [{ text: '```json\n' + half.slice(0, 20) }, { text: half.slice(20) + '\n```' }] }, finishReason: 'STOP' }] }));
    expect((await ask(createGeminiClient({ apiKey: 'k', fetchImpl: f }))).parsed).toEqual(OUTPUT);
  });

  it('MAX_TOKENS → max_tokens; bloqueo de seguridad → refusal', async () => {
    const len = fetchSeq(reply(200, gen('{', { candidates: [{ content: { parts: [{ text: '{' }] }, finishReason: 'MAX_TOKENS' }] })));
    expect((await ask(createGeminiClient({ apiKey: 'k', fetchImpl: len }))).stopReason).toBe('max_tokens');
    const safety = fetchSeq(reply(200, { candidates: [{ finishReason: 'SAFETY' }] }));
    expect((await ask(createGeminiClient({ apiKey: 'k', fetchImpl: safety }))).stopReason).toBe('refusal');
    const blocked = fetchSeq(reply(200, { promptFeedback: { blockReason: 'PROHIBITED_CONTENT' } }));
    expect((await ask(createGeminiClient({ apiKey: 'k', fetchImpl: blocked }))).stopReason).toBe('refusal');
  });

  it('mapea los errores HTTP a códigos propios', async () => {
    const code = async (status: number, message = 'x') => {
      const c = createGeminiClient({ apiKey: 'k', fetchImpl: fetchSeq(reply(status, { error: { message } })) });
      try { await ask(c); return 'ok'; } catch (e) { return (e as AiError).code; }
    };
    expect(await code(429)).toBe('busy');
    expect(await code(500)).toBe('busy');
    expect(await code(503)).toBe('busy');
    expect(await code(401)).toBe('upstream');
    expect(await code(403)).toBe('upstream');
    expect(await code(404)).toBe('upstream');
    expect(await code(400, 'API key not valid. Please pass a valid API key.')).toBe('upstream');
  });

  it('red caída o tiempo agotado → upstream', async () => {
    const boom = vi.fn(async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch;
    await expect(ask(createGeminiClient({ apiKey: 'k', fetchImpl: boom }))).rejects.toMatchObject({ code: 'upstream' });
  });

  it('respuesta sin JSON válido → suggestMessages informa "invalid"', async () => {
    const f = fetchSeq(reply(200, gen('No puedo ayudarte con eso.')));
    await expect(suggestMessages(createGeminiClient({ apiKey: 'k', fetchImpl: f }), req, '2026-10-04')).rejects.toMatchObject({ code: 'invalid' });
  });
});

describe('createProviderFromEnv', () => {
  it('sin clave → null (función desactivada)', () => {
    expect(createProviderFromEnv({})).toBeNull();
    expect(createProviderFromEnv({ GEMINI_API_KEY: '  ' })).toBeNull();
  });
  it('Gemini con su modelo por defecto; AI_MODEL lo cambia', () => {
    expect(createProviderFromEnv({ GEMINI_API_KEY: 'k' })).toMatchObject({ name: 'gemini', model: GEMINI_DEFAULT_MODEL });
    expect(createProviderFromEnv({ GEMINI_API_KEY: 'k', AI_MODEL: 'gemini-2.5-flash' })).toMatchObject({ model: 'gemini-2.5-flash' });
  });
});
