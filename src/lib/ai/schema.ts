import * as z from 'zod/v4';
import { CATEGORIES, MEMBER_STATUSES, RESULTS, STAGES, TEMPERATURES } from '@/lib/types';

/**
 * Contrato de la función "Sugerir mensaje". Se usa `zod/v4` porque es lo que entiende
 * `zodOutputFormat` del SDK de Anthropic (el resto de la app usa zod 3).
 */

export const CHANNELS = ['whatsapp', 'instagram', 'email'] as const;
export type Channel = (typeof CHANNELS)[number];

export const TONES = ['cercano', 'directo', 'breve'] as const;
export type Tone = (typeof TONES)[number];

export const TONE_LABELS: Record<Tone, string> = { cercano: 'Cercano', directo: 'Directo', breve: 'Breve' };
export const CHANNEL_LABELS: Record<Channel, string> = { whatsapp: 'WhatsApp', instagram: 'Instagram', email: 'Email' };

export const MAX_MESSAGE_CHARS = 350;

/** Lo que manda el navegador: solo lo necesario para redactar (sin teléfono, email ni usuario de red). */
export const suggestRequestSchema = z.object({
  kind: z.enum(['prospect', 'member']),
  name: z.string().trim().min(1).max(80),
  channel: z.enum(CHANNELS),
  category: z.enum(CATEGORIES).optional(),
  temperature: z.enum(TEMPERATURES).optional(),
  stage: z.enum(STAGES).optional(),
  result: z.enum(RESULTS).optional(),
  status: z.enum(MEMBER_STATUSES).optional(),
  notes: z.string().max(1000).optional(),
  nextAction: z.string().max(120).optional(),
  followUpsCount: z.number().int().min(0).max(1000).optional(),
  /** Días desde el último contacto (lo calcula el cliente). */
  daysSinceLastContact: z.number().int().min(0).max(5000).optional(),
  /** Lo que respondió la persona (opcional): sirve para contestar objeciones. */
  lastReply: z.string().max(600).optional(),
});
export type SuggestRequest = z.infer<typeof suggestRequestSchema>;

/** Salida estructurada que se le pide al modelo. */
export const suggestOutputSchema = z.object({
  suggestions: z.array(z.object({ tone: z.enum(TONES), text: z.string() })),
});
export type SuggestOutput = z.infer<typeof suggestOutputSchema>;

export interface Suggestion {
  tone: Tone;
  text: string;
}
