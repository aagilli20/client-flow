import { describe, expect, it, vi } from 'vitest';
import { createGatewayClient, GATEWAY_DEFAULT_MODEL, GATEWAY_URL, parseSuggestJson } from '@/lib/ai/gateway';
import { createProviderFromEnv } from '@/lib/ai/provider';
import { suggestMessages } from '@/lib/ai/suggest';
import { handleSuggest } from '@/lib/ai/handler';
import { createLimiter } from '@/lib/ai/rate-limit';
import { AiError } from '@/lib/ai/suggest';

const OUTPUT = { suggestions: [{ tone: 'cercano', text: 'Hola Lu, ¿cómo andás?' }, { tone: 'directo', text: '¿Hablamos mañana?' }, { tone: 'breve', text: 'Hola, ¿charlamos?' }] };
const completion = (content: string, extra: Record<string, unknown> = {}) => ({
  id: 'x', object: 'chat.completion', model: 'google/gemini-2.5-flash-lite',
  choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 500, completion_tokens: 120, total_tokens: 620 },
  ...extra,
});
const reply = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const fetchSeq = (...responses: Response[]) => {
  const f = vi.fn(async () => responses.shift() ?? reply(500));
  return f as unknown as typeof fetch & { mock: { calls: [string, RequestInit][] } };
};
const req = { kind: 'prospect' as const, name: 'Lucía Fernández', channel: 'whatsapp' as const, notes: 'Muy interesada' };

describe('parseSuggestJson', () => {
  it('JSON plano, en bloque ```json y con texto alrededor', () => {
    const raw = JSON.stringify(OUTPUT);
    expect(parseSuggestJson(raw)).toEqual(OUTPUT);
    expect(parseSuggestJson('```json\n' + raw + '\n```')).toEqual(OUTPUT);
    expect(parseSuggestJson('Acá van las opciones:\n' + raw + '\nEspero que sirvan')).toEqual(OUTPUT);
  });
  it('null si no hay JSON, está roto o no cumple el esquema', () => {
    for (const v of [null, undefined, '', 'hola', '{roto', '{"suggestions":[{"tone":"gracioso","text":"x"}]}', '{"otra":1}']) expect(parseSuggestJson(v), String(v)).toBeNull();
  });
});

describe('createGatewayClient', () => {
  it('manda el pedido al endpoint con la clave, el modelo, el esquema y los mensajes', async () => {
    const f = fetchSeq(reply(200, completion(JSON.stringify(OUTPUT))));
    const client = createGatewayClient({ apiKey: 'gw-key', fetchImpl: f });
    const r = await suggestMessages(client, req, '2026-10-04');

    const [url, init] = f.mock.calls[0]!;
    const body = JSON.parse(init.body as string);
    expect(url).toBe(GATEWAY_URL);
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer gw-key');
    expect(body.model).toBe(GATEWAY_DEFAULT_MODEL);
    expect(body.messages.map((m: { role: string }) => m.role)).toEqual(['system', 'user']);
    expect(body.messages[0].content).toContain('Formato de salida');
    expect(body.response_format).toMatchObject({ type: 'json_schema', json_schema: { name: 'suggestions', strict: true } });
    expect(body.max_completion_tokens).toBe(4000);
    expect(body.temperature).toBeUndefined(); // los modelos de razonamiento la rechazan
    expect(body.top_p).toBeUndefined();
    expect(body.response_format.json_schema.schema.$schema).toBeUndefined();
    expect(body.response_format.json_schema.schema.properties.suggestions).toBeDefined();
    expect(JSON.stringify(body)).not.toContain('Fernández'); // el apellido no viaja
    expect(JSON.stringify(body)).not.toContain('gw-key'); // la clave solo va en el header
    expect(r.suggestions.map((s) => s.tone)).toEqual(['cercano', 'directo', 'breve']);
    expect(r.usage).toEqual({ input_tokens: 500, output_tokens: 120 });
  });

  it('usa el modelo configurado', async () => {
    const f = fetchSeq(reply(200, completion(JSON.stringify(OUTPUT))));
    await createGatewayClient({ apiKey: 'k', model: 'openai/gpt-4.1-nano', fetchImpl: f }).complete({ system: 's', user: 'u' });
    expect(JSON.parse(f.mock.calls[0]![1].body as string).model).toBe('openai/gpt-4.1-nano');
  });

  it('el modelo por defecto es el del ejemplo de Vercel (Gemini Flash Lite)', () => {
    expect(GATEWAY_DEFAULT_MODEL).toBe('google/gemini-2.5-flash-lite');
  });

  it('si el modelo rechaza un parámetro (400) reintenta una vez con el pedido mínimo', async () => {
    const f = fetchSeq(reply(400, { error: { message: 'response_format not supported' } }), reply(200, completion('```json\n' + JSON.stringify(OUTPUT) + '\n```')));
    const r = await createGatewayClient({ apiKey: 'k', fetchImpl: f }).complete({ system: 's', user: 'u' });
    expect(f.mock.calls).toHaveLength(2);
    const retry = JSON.parse(f.mock.calls[1]![1].body as string);
    expect(Object.keys(retry).sort()).toEqual(['messages', 'model']); // sin response_format, max tokens ni temperature
    expect(r.parsed).toEqual(OUTPUT);
  });

  it('finish_reason length → max_tokens y content_filter → refusal', async () => {
    const len = fetchSeq(reply(200, completion('{', { choices: [{ message: { content: '{' }, finish_reason: 'length' }] })));
    expect((await createGatewayClient({ apiKey: 'k', fetchImpl: len }).complete({ system: 's', user: 'u' })).stopReason).toBe('max_tokens');
    const cf = fetchSeq(reply(200, completion('', { choices: [{ message: { content: null }, finish_reason: 'content_filter' }] })));
    expect((await createGatewayClient({ apiKey: 'k', fetchImpl: cf }).complete({ system: 's', user: 'u' })).stopReason).toBe('refusal');
  });

  it('mapea los errores HTTP documentados a códigos propios', async () => {
    const code = async (status: number) => {
      const c = createGatewayClient({ apiKey: 'k', fetchImpl: fetchSeq(reply(status, { error: { message: 'x' } })) });
      try { await c.complete({ system: 's', user: 'u' }); return 'ok'; } catch (e) { return (e as AiError).code; }
    };
    expect(await code(402)).toBe('quota');
    expect(await code(429)).toBe('busy');
    expect(await code(500)).toBe('busy');
    expect(await code(401)).toBe('upstream');
    expect(await code(403)).toBe('upstream');
    expect(await code(404)).toBe('upstream');
  });

  it('red caída o tiempo agotado → upstream', async () => {
    const boom = vi.fn(async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch;
    await expect(createGatewayClient({ apiKey: 'k', fetchImpl: boom }).complete({ system: 's', user: 'u' })).rejects.toMatchObject({ code: 'upstream' });
  });

  it('respuesta sin JSON válido → suggestMessages informa "invalid"', async () => {
    const f = fetchSeq(reply(200, completion('No puedo ayudarte con eso.')));
    await expect(suggestMessages(createGatewayClient({ apiKey: 'k', fetchImpl: f }), req, '2026-10-04')).rejects.toMatchObject({ code: 'invalid' });
  });
});

describe('createProviderFromEnv', () => {
  it('sin claves → null (función desactivada)', () => {
    expect(createProviderFromEnv({})).toBeNull();
    expect(createProviderFromEnv({ AI_GATEWAY_API_KEY: '  ', ANTHROPIC_API_KEY: '' })).toBeNull();
  });
  it('gateway por defecto con su modelo; AI_MODEL lo cambia', () => {
    expect(createProviderFromEnv({ AI_GATEWAY_API_KEY: 'k' })).toMatchObject({ name: 'gateway', model: GATEWAY_DEFAULT_MODEL });
    expect(createProviderFromEnv({ AI_GATEWAY_API_KEY: 'k', AI_MODEL: 'openai/gpt-5-nano' })).toMatchObject({ name: 'gateway', model: 'openai/gpt-5-nano' });
  });
  it('anthropic cuando solo hay esa clave', () => {
    expect(createProviderFromEnv({ ANTHROPIC_API_KEY: 'k' })).toMatchObject({ name: 'anthropic', model: 'claude-opus-5-5' });
  });
  it('si hay las dos, gana el gateway salvo que AI_PROVIDER diga otra cosa', () => {
    const both = { AI_GATEWAY_API_KEY: 'g', ANTHROPIC_API_KEY: 'a' };
    expect(createProviderFromEnv(both)?.name).toBe('gateway');
    expect(createProviderFromEnv({ ...both, AI_PROVIDER: 'anthropic' })?.name).toBe('anthropic');
    expect(createProviderFromEnv({ ...both, AI_PROVIDER: 'gateway' })?.name).toBe('gateway');
  });
  it('un proveedor forzado sin su clave no cae silenciosamente en el otro', () => {
    expect(createProviderFromEnv({ ANTHROPIC_API_KEY: 'a', AI_PROVIDER: 'gateway' })).toBeNull();
    expect(createProviderFromEnv({ AI_GATEWAY_API_KEY: 'g', AI_PROVIDER: 'anthropic' })).toBeNull();
  });
});

describe('crédito agotado en el handler', () => {
  it('quota → 503 con código "quota" y un mensaje claro', async () => {
    const r = await handleSuggest(
      { authorization: 'Bearer good', body: req },
      {
        verifyToken: async () => 'u1', firebaseConfigured: true, allowDemo: false, limiter: createLimiter([{ max: 10, windowMs: 1000 }]),
        suggest: async () => { throw new AiError('quota', 'Se agotó el crédito de IA.'); },
      },
    );
    expect(r.status).toBe(503);
    expect(r.body).toMatchObject({ error: 'quota', message: 'Se agotó el crédito de IA.' });
  });
});
