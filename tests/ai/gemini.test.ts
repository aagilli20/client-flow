import { describe, expect, it, vi } from 'vitest';
import { createGeminiClient, GEMINI_DEFAULT_MODEL, parseSuggestJson } from '@/lib/ai/gemini';
import { createProviderFromEnv } from '@/lib/ai/provider';
import { suggestMessages } from '@/lib/ai/suggest';
import type { AiError } from '@/lib/ai/suggest';

const OUTPUT = { suggestions: [{ tone: 'cercano', text: 'Hola Lu, ¿cómo andás?' }, { tone: 'directo', text: '¿Hablamos mañana?' }, { tone: 'breve', text: 'Hola, ¿charlamos?' }] };
const gen = (text: string, extra: Record<string, unknown> = {}) => ({
  text,
  candidates: [{ finishReason: 'STOP' }],
  usageMetadata: { promptTokenCount: 500, candidatesTokenCount: 120 },
  modelVersion: 'gemini-3.5-flash-lite',
  ...extra,
});
type Params = { model: string; contents: string; config?: Record<string, unknown> };
/** Cliente simulado del SDK: devuelve o lanza lo que se le indique y registra los pedidos. */
const fakeAi = (result: unknown) => {
  const generateContent = vi.fn(async (_p: Params) => {
    if (result instanceof Error) throw result;
    return result as never;
  });
  return { ai: { models: { generateContent } }, calls: generateContent.mock.calls };
};
const apiError = (status: number, message = 'x') => Object.assign(new Error(message), { status });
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
  it('manda al SDK el modelo, el prompt y la salida JSON; la clave no viaja en el pedido', async () => {
    const { ai, calls } = fakeAi(gen(JSON.stringify(OUTPUT)));
    const r = await suggestMessages(createGeminiClient({ apiKey: 'g-key', ai }), req, '2026-10-04');
    const p = calls[0]![0];
    expect(p.model).toBe(GEMINI_DEFAULT_MODEL);
    expect(p.config).toMatchObject({ responseMimeType: 'application/json', maxOutputTokens: 4000 });
    expect(p.config?.systemInstruction).toContain('Formato de salida');
    expect(JSON.stringify(p)).not.toContain('Fernández'); // el apellido no viaja
    expect(JSON.stringify(p)).not.toContain('g-key');
    expect(r.suggestions.map((s) => s.tone)).toEqual(['cercano', 'directo', 'breve']);
    expect(r.usage).toEqual({ input_tokens: 500, output_tokens: 120 });
  });

  it('usa el modelo configurado y el por defecto es Gemini Flash Lite', async () => {
    expect(GEMINI_DEFAULT_MODEL).toBe('gemini-3.5-flash-lite');
    const { ai, calls } = fakeAi(gen(JSON.stringify(OUTPUT)));
    await ask(createGeminiClient({ apiKey: 'k', model: 'gemini-4-hydrogen', ai }));
    expect(calls[0]![0].model).toBe('gemini-4-hydrogen');
  });

  it('tolera ```json en la respuesta', async () => {
    const { ai } = fakeAi(gen('```json\n' + JSON.stringify(OUTPUT) + '\n```'));
    expect((await ask(createGeminiClient({ apiKey: 'k', ai }))).parsed).toEqual(OUTPUT);
  });

  it('MAX_TOKENS → max_tokens; bloqueo de seguridad → refusal', async () => {
    const len = fakeAi(gen('{', { candidates: [{ finishReason: 'MAX_TOKENS' }] }));
    expect((await ask(createGeminiClient({ apiKey: 'k', ai: len.ai }))).stopReason).toBe('max_tokens');
    const safety = fakeAi({ candidates: [{ finishReason: 'SAFETY' }] });
    expect((await ask(createGeminiClient({ apiKey: 'k', ai: safety.ai }))).stopReason).toBe('refusal');
    const blocked = fakeAi({ promptFeedback: { blockReason: 'PROHIBITED_CONTENT' } });
    expect((await ask(createGeminiClient({ apiKey: 'k', ai: blocked.ai }))).stopReason).toBe('refusal');
  });

  it('mapea los errores HTTP a códigos propios y guarda el detalle para el log', async () => {
    const run = async (err: Error) => {
      try { await ask(createGeminiClient({ apiKey: 'k', ai: fakeAi(err).ai })); return null; } catch (e) { return e as AiError; }
    };
    expect((await run(apiError(429)))?.code).toBe('busy');
    expect((await run(apiError(500)))?.code).toBe('busy');
    expect((await run(apiError(503)))?.code).toBe('busy');
    expect((await run(apiError(401)))?.code).toBe('upstream');
    expect((await run(apiError(403)))?.code).toBe('upstream');
    expect((await run(apiError(400, 'API key not valid. Please pass a valid API key.')))?.code).toBe('upstream');
    const notFound = await run(apiError(404, 'models/xyz is not found for API version v1beta'));
    expect(notFound?.code).toBe('upstream');
    expect(notFound?.detail).toContain('404');
    expect(notFound?.detail).toContain('models/xyz is not found');
  });

  it('red caída o tiempo agotado → upstream', async () => {
    const { ai } = fakeAi(new TypeError('fetch failed'));
    await expect(ask(createGeminiClient({ apiKey: 'k', ai }))).rejects.toMatchObject({ code: 'upstream' });
  });

  it('respuesta sin JSON válido → suggestMessages informa "invalid"', async () => {
    const { ai } = fakeAi(gen('No puedo ayudarte con eso.'));
    await expect(suggestMessages(createGeminiClient({ apiKey: 'k', ai }), req, '2026-10-04')).rejects.toMatchObject({ code: 'invalid' });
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
