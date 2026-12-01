import { phoneDigits } from './contact-link';
import type { Contact, NewDoc, TeamMember } from './types';

/** Datos del nuevo integrante a partir de un prospecto que entró al equipo. Entra como nodo sombra, reclutado directo. */
export function memberFromContact(c: Contact, today: string): NewDoc<'team_members'> {
  return {
    name: c.name,
    status: 'shadow',
    sponsorId: null,
    monthlyVolume: 0,
    startDate: today,
    checklist: [],
    phone: c.phone || undefined,
    social: c.social || undefined,
    email: c.email || undefined,
    notes: c.notes || undefined,
    nextAction: c.nextAction || undefined,
    nextActionDate: c.nextActionDate || '',
    followUpsCount: 0,
    lastActionDate: new Date().toISOString(),
  };
}

/** Integrante que ya corresponde a este prospecto (mismo teléfono o mismo nombre), para no duplicarlo. */
export function findExistingMember(team: TeamMember[], c: Pick<Contact, 'name' | 'phone'>): TeamMember | undefined {
  const phone = phoneDigits(c.phone);
  const name = c.name.trim().toLowerCase();
  return team.find((m) => (phone !== '' && phoneDigits(m.phone) === phone) || m.name.trim().toLowerCase() === name);
}
