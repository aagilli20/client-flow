import { describe, expect, it } from 'vitest';
import { isMemberStalled } from '@/lib/metrics';
import { buildSeed } from '@/lib/seed-data';
import { teamMemberInputSchema, type Contact, type TeamMember } from '@/lib/types';
import { findExistingMember, memberFromContact } from '@/lib/team';

const TODAY = '2026-10-04';
const member = (over: Partial<TeamMember>): TeamMember => ({
  id: 'm1', userId: 'u', name: 'Paula Domínguez', status: 'shadow', sponsorId: null, monthlyVolume: 0, startDate: '2026-01-01',
  checklist: [], createdAt: '2026-01-01T10:00:00.000Z', updatedAt: '2026-01-01T10:00:00.000Z', ...over,
});
const contact = (over: Partial<Contact>): Contact => ({
  id: 'c1', userId: 'u', name: 'Lucía Fernández', category: 'negocio', temperature: 'caliente', stage: 'propuesta', result: 'abierto',
  followUpsCount: 3, createdAt: '2026-09-01T10:00:00.000Z', updatedAt: '2026-09-01T10:00:00.000Z', ...over,
});

describe('integrantes sin seguimiento', () => {
  it('acción agendada vencida => sin seguimiento; de hoy o futura no', () => {
    expect(isMemberStalled(member({ nextActionDate: '2026-10-03', lastActionDate: '2026-10-03T10:00:00.000Z' }), TODAY)).toBe(true);
    expect(isMemberStalled(member({ nextActionDate: TODAY }), TODAY)).toBe(false);
    expect(isMemberStalled(member({ nextActionDate: '2026-10-20' }), TODAY)).toBe(false);
  });
  it('sin agenda: solo tras más de 21 días sin movimiento', () => {
    expect(isMemberStalled(member({ lastActionDate: '2026-09-20T10:00:00.000Z' }), TODAY)).toBe(false);
    expect(isMemberStalled(member({ lastActionDate: '2026-09-01T10:00:00.000Z' }), TODAY)).toBe(true);
  });
  it('sin lastActionDate usa la fecha de alta', () => {
    expect(isMemberStalled(member({ createdAt: '2026-10-01T10:00:00.000Z' }), TODAY)).toBe(false);
    expect(isMemberStalled(member({ createdAt: '2026-06-01T10:00:00.000Z' }), TODAY)).toBe(true);
  });
});

describe('pasar un prospecto a Equipo', () => {
  it('conserva contacto, notas y próxima acción; entra como nodo sombra directo', () => {
    const m = memberFromContact(
      contact({ phone: '5493425482222', social: 'instagram.com/lucia', email: 'lucia@example.com', notes: 'Muy interesada', nextAction: 'Llamar', nextActionDate: '2026-10-20' }),
      TODAY,
    );
    expect(m).toMatchObject({
      name: 'Lucía Fernández', status: 'shadow', sponsorId: null, monthlyVolume: 0, startDate: TODAY, checklist: [],
      phone: '5493425482222', social: 'instagram.com/lucia', email: 'lucia@example.com', notes: 'Muy interesada',
      nextAction: 'Llamar', nextActionDate: '2026-10-20', followUpsCount: 0,
    });
    expect(teamMemberInputSchema.safeParse(m).success).toBe(true);
  });
  it('detecta al integrante existente por teléfono o por nombre (sin distinguir mayúsculas)', () => {
    const team = [member({ id: 'a', name: 'Paula Domínguez', phone: '5493425482222' }), member({ id: 'b', name: 'Tomás Villalba' })];
    expect(findExistingMember(team, { name: 'Otra Persona', phone: '+54 9 342 548-2222' })?.id).toBe('a');
    expect(findExistingMember(team, { name: 'tomás villalba' })?.id).toBe('b');
    expect(findExistingMember(team, { name: 'Nadie Nuevo', phone: '5491100000000' })).toBeUndefined();
  });
});

describe('seed de socios', () => {
  const { team_members } = buildSeed('u', new Date(2026, 9, 4, 12));
  it('los integrantes cumplen el esquema y hay casos sin seguimiento y con seguimiento al día', () => {
    for (const m of team_members) expect(teamMemberInputSchema.safeParse(m).success, m.name).toBe(true);
    const stalled = team_members.filter((m) => isMemberStalled(m, TODAY));
    expect(stalled.length).toBeGreaterThan(0);
    expect(stalled.length).toBeLessThan(team_members.length);
  });
});
