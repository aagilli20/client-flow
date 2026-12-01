import { isValidEmail, isValidPhone } from '@/lib/contact-link';
import { daysBetween, todayStr } from '@/lib/dates';
import type { Contact, TeamMember } from '@/lib/types';
import type { Channel, SuggestRequest } from './schema';

/** Datos de una persona listos para el diálogo "Sugerir mensaje". */
export interface SuggestPerson {
  /** Datos que viajan a la IA (sin canal ni respuesta, que se eligen en el diálogo). */
  base: Omit<SuggestRequest, 'channel' | 'lastReply'>;
  /** Canales de contacto que la persona tiene cargados. */
  phone?: string;
  social?: string;
  email?: string;
}

const daysSince = (iso: string, today: string) => Math.max(0, daysBetween(iso.slice(0, 10), today));

export function personFromContact(c: Contact, today = todayStr()): SuggestPerson {
  return {
    phone: c.phone,
    social: c.social,
    email: c.email,
    base: {
      kind: 'prospect',
      name: c.name,
      category: c.category,
      temperature: c.temperature,
      stage: c.stage,
      result: c.result,
      notes: c.notes,
      nextAction: c.nextAction,
      followUpsCount: c.followUpsCount,
      daysSinceLastContact: daysSince(c.lastActionDate ?? c.createdAt, today),
    },
  };
}

export function personFromMember(m: TeamMember, today = todayStr()): SuggestPerson {
  return {
    phone: m.phone,
    social: m.social,
    email: m.email,
    base: {
      kind: 'member',
      name: m.name,
      status: m.status,
      notes: m.notes,
      nextAction: m.nextAction,
      followUpsCount: m.followUpsCount ?? 0,
      daysSinceLastContact: daysSince(m.lastActionDate ?? m.createdAt, today),
    },
  };
}

/** Canales utilizables según los datos de contacto; si no hay ninguno se ofrecen todos (se copia el texto). */
export function availableChannels(p: Pick<SuggestPerson, 'phone' | 'social' | 'email'>): Channel[] {
  const out: Channel[] = [];
  if (p.phone && isValidPhone(p.phone)) out.push('whatsapp');
  if (p.social) out.push('instagram');
  if (p.email && isValidEmail(p.email)) out.push('email');
  return out.length > 0 ? out : ['whatsapp', 'instagram', 'email'];
}
