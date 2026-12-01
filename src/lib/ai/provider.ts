import { createAnthropicClient, DEFAULT_MODEL as ANTHROPIC_DEFAULT_MODEL } from './anthropic';
import { createGatewayClient, GATEWAY_DEFAULT_MODEL } from './gateway';
import type { ModelClient } from './suggest';

/**
 * Elige el proveedor de IA según el entorno del servidor:
 *  - AI_PROVIDER=gateway | anthropic fuerza uno;
 *  - si no, gana el gateway de Vercel cuando hay AI_GATEWAY_API_KEY, y si no, Anthropic con ANTHROPIC_API_KEY;
 *  - sin ninguna clave devuelve null y la función queda desactivada.
 * AI_MODEL cambia el modelo del proveedor elegido (ids `proveedor/modelo` en el gateway, ids de Claude en Anthropic).
 */

export type ProviderName = 'gateway' | 'anthropic';

export interface Provider {
  name: ProviderName;
  model: string;
  client: ModelClient;
}

type Env = Record<string, string | undefined>;

export function createProviderFromEnv(env: Env, fetchImpl?: typeof fetch): Provider | null {
  const gatewayKey = env.AI_GATEWAY_API_KEY?.trim();
  const anthropicKey = env.ANTHROPIC_API_KEY?.trim();
  const forced = env.AI_PROVIDER?.trim().toLowerCase();
  const model = env.AI_MODEL?.trim();

  const useGateway = forced === 'gateway' ? Boolean(gatewayKey) : forced === 'anthropic' ? false : Boolean(gatewayKey);
  if (useGateway && gatewayKey) {
    const m = model || GATEWAY_DEFAULT_MODEL;
    return { name: 'gateway', model: m, client: createGatewayClient({ apiKey: gatewayKey, model: m, fetchImpl }) };
  }
  if (anthropicKey && forced !== 'gateway') {
    const m = model || ANTHROPIC_DEFAULT_MODEL;
    return { name: 'anthropic', model: m, client: createAnthropicClient({ apiKey: anthropicKey, model: m }) };
  }
  return null;
}
