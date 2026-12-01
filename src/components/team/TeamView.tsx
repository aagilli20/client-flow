'use client';

import React, { useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { CalendarClock, ChevronDown, MessageCircle, Pencil, Plus, Sparkles, Trash2, Upload, UserPlus, UserCheck } from 'lucide-react';
import { ConfirmDialog, EmptyState, ErrorState, Field, FormSheet, PageHeader, ProgressBar, Skeleton, Spinner } from '@/components/app/shared';
import { ChannelLinks, GoButton } from '@/components/app/channels';
import ImportDialog, { nameKey } from '@/components/app/ImportDialog';
import SuggestMessageDialog from '@/components/app/SuggestMessageDialog';
import { useToast } from '@/components/app/Toast';
import { errorText, useCollection, useRepo } from '@/contexts/DataContext';
import { personFromMember } from '@/lib/ai/person';
import { emailLink, phoneDigits, phoneLink, socialLink } from '@/lib/contact-link';
import { MEMBERS_CSV_TEMPLATE, parseMembersCsv, type MemberImport } from '@/lib/csv-import';
import { formatDay, relativeDay, todayStr } from '@/lib/dates';
import { buildTeamTree, descendantIds, isMemberStalled, type TeamNode } from '@/lib/metrics';
import {
  CHECKLIST,
  LABELS,
  MEMBER_STATUSES,
  teamMemberInputSchema,
  type ChecklistKey,
  type TeamMember,
  type TeamMemberInput,
} from '@/lib/types';
import { cn } from '@/lib/utils';

const IMPORT_CHUNK = 20; // escrituras en paralelo al importar (evita saturar Firestore)
const memberKey = (m: MemberImport) => nameKey(m.name);

type Editing = { member?: TeamMember; sponsorId?: string | null } | null;

export default function TeamView() {
  const toast = useToast();
  const repo = useRepo();
  const { data, loading, error, reload, create, update, remove } = useCollection('team_members');
  const [editing, setEditing] = useState<Editing>(null);
  const [deleting, setDeleting] = useState<TeamMember | null>(null);
  const [importing, setImporting] = useState(false);
  const [suggesting, setSuggesting] = useState<TeamMember | null>(null);
  const suggestPerson = useMemo(() => (suggesting ? personFromMember(suggesting) : null), [suggesting]);
  const existingKeys = useMemo(() => data.map((m) => nameKey(m.name)), [data]);

  const tree = useMemo(() => buildTeamTree(data), [data]);
  const totalVolume = data.reduce((s, m) => s + m.monthlyVolume, 0);
  const shadows = data.filter((m) => m.status === 'shadow').length;
  const today = todayStr();
  const stalledCount = data.filter((m) => isMemberStalled(m, today)).length;
  const fail = (e: unknown) => toast.error(errorText(e));

  const toPayload = (v: TeamMemberInput) => ({
    ...v,
    phone: phoneDigits(v.phone) || undefined,
    social: v.social || undefined,
    email: v.email || undefined,
    notes: v.notes || undefined,
    nextAction: v.nextAction || undefined,
    nextActionDate: v.nextActionDate || '',
  });

  const save = async (v: TeamMemberInput) => {
    try {
      if (editing?.member) {
        await update(editing.member.id, toPayload(v));
        toast.success('Integrante actualizado');
      } else {
        await create({ ...toPayload(v), checklist: [], followUpsCount: 0, lastActionDate: new Date().toISOString() });
        toast.success('Integrante agregado');
      }
      setEditing(null);
    } catch (e) {
      fail(e);
    }
  };

  /**
   * Importa socios por CSV. El sponsor viene por nombre: se crean primero los que no tienen sponsor (o cuyo sponsor ya existe)
   * y luego, por niveles, los que dependen de ellos. Un sponsor que no se encuentra (o un ciclo) deja al socio como reclutado directo.
   */
  const importMembers = async (items: MemberImport[], onProgress: (done: number) => void) => {
    let done = 0;
    let withoutSponsor = 0;
    const idByName = new Map(data.map((m) => [nameKey(m.name), m.id]));
    let pending = [...items];
    try {
      while (pending.length > 0) {
        let batch = pending.filter((i) => !i.sponsorName || idByName.has(nameKey(i.sponsorName)));
        let forced = false;
        if (batch.length === 0) {
          const pendingNames = new Set(pending.map((i) => nameKey(i.name)));
          const unknown = pending.filter((i) => !pendingNames.has(nameKey(i.sponsorName)));
          batch = unknown.length > 0 ? unknown : [pending[0]!];
          forced = true;
        }
        pending = pending.filter((i) => !batch.includes(i));
        for (let i = 0; i < batch.length; i += IMPORT_CHUNK) {
          const chunk = batch.slice(i, i + IMPORT_CHUNK);
          await Promise.all(
            chunk.map(async ({ sponsorName, ...v }) => {
              const sponsorId = !forced && sponsorName ? (idByName.get(nameKey(sponsorName)) ?? null) : null;
              if (sponsorName && !sponsorId) withoutSponsor++;
              const doc = await create({ ...toPayload(v), sponsorId, checklist: [], followUpsCount: 0, lastActionDate: new Date().toISOString() });
              idByName.set(nameKey(v.name), doc.id);
            }),
          );
          done += chunk.length;
          onProgress(done);
        }
      }
      toast.success(
        `${done} ${done === 1 ? 'socio importado' : 'socios importados'}` +
          (withoutSponsor ? `. ${withoutSponsor} con sponsor no encontrado quedaron como reclutados directos.` : ''),
      );
    } catch (e) {
      // lo ya escrito queda guardado y visible: se informa cuántos entraron
      toast.error(`Se importaron ${done} de ${items.length}. ${errorText(e)}`);
      throw e;
    }
  };

  const followUp = async (m: TeamMember) => {
    try {
      await update(m.id, {
        followUpsCount: (m.followUpsCount ?? 0) + 1,
        lastActionDate: new Date().toISOString(),
        // el seguimiento cumple la acción agendada vencida
        ...(m.nextActionDate && m.nextActionDate <= today ? { nextActionDate: '', nextAction: undefined } : {}),
      });
      await repo.incrementActivity(today, 'followUps', 1);
      toast.success(`Seguimiento registrado con ${m.name}`);
    } catch (e) {
      fail(e);
    }
  };

  const toggleCheck = async (m: TeamMember, key: ChecklistKey) => {
    const next = m.checklist.includes(key) ? m.checklist.filter((k) => k !== key) : [...m.checklist, key];
    try {
      await update(m.id, { checklist: next });
    } catch (e) {
      fail(e);
    }
  };

  const confirmDelete = async () => {
    const m = deleting!;
    try {
      // Los descendientes directos pasan al sponsor del eliminado: el árbol nunca queda huérfano.
      await Promise.all(data.filter((x) => x.sponsorId === m.id).map((x) => update(x.id, { sponsorId: m.sponsorId })));
      await remove(m.id);
      toast.success('Integrante eliminado');
    } catch (e) {
      fail(e);
    }
  };

  return (
    <>
      <PageHeader
        title="Equipo"
        description="Tu genealogía: reclutas directos, su equipo y el progreso de cada uno."
        actions={
          <>
            <button className="btn-ghost" onClick={() => setImporting(true)}>
              <Upload className="h-4 w-4" /> Importar
            </button>
            <button className="btn-primary" onClick={() => setEditing({ sponsorId: null })}>
              <Plus className="h-4 w-4" /> Nuevo integrante
            </button>
          </>
        }
      />

      {!loading && !error && data.length > 0 && (
        <dl className="mb-6 grid grid-cols-3 gap-3">
          <Kpi label="Integrantes" value={data.length} />
          <Kpi label="Volumen del equipo" value={totalVolume.toLocaleString('es-AR')} />
          <Kpi label="Nodos sombra" value={shadows} />
        </dl>
      )}

      {!loading && !error && stalledCount > 0 && (
        <p className="mb-4 flex items-center gap-2 rounded-xl border border-yellow-200 bg-yellow-50 px-4 py-3 text-sm text-yellow-900">
          <CalendarClock className="h-4 w-4 shrink-0" />
          <span><strong>{stalledCount}</strong> {stalledCount === 1 ? 'integrante necesita' : 'integrantes necesitan'} seguimiento.</span>
        </p>
      )}

      {error ? (
        <ErrorState message={error} onRetry={reload} />
      ) : loading ? (
        <div className="space-y-3" aria-busy="true">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-20" />)}</div>
      ) : data.length === 0 ? (
        <EmptyState
          icon={UserCheck}
          title="Todavía no hay integrantes"
          description="Sumá a las personas de tu equipo. Si aún no tienen cuenta, creá un nodo sombra y gestionalo vos."
          action={<button className="btn-primary" onClick={() => setEditing({ sponsorId: null })}><Plus className="h-4 w-4" /> Nuevo integrante</button>}
        />
      ) : (
        <ul className="space-y-3">
          {tree.map((n) => (
            <Node key={n.member.id} node={n} depth={0} today={today} onAdd={(id) => setEditing({ sponsorId: id })} onEdit={(m) => setEditing({ member: m })} onDelete={setDeleting} onCheck={toggleCheck} onFollowUp={followUp} onSuggest={setSuggesting} />
          ))}
        </ul>
      )}

      <SuggestMessageDialog open={!!suggesting} onOpenChange={(o) => !o && setSuggesting(null)} person={suggestPerson} />

      <ImportDialog
        open={importing}
        onOpenChange={setImporting}
        title="Importar socios"
        singular="socio"
        plural="socios"
        columnsHelp="Columnas reconocidas: nombre, telefono, red_social, email, estado (nodo sombra / con cuenta), sponsor (nombre de otro socio; vacío = reclutado directo), volumen, fecha_inicio, proxima_accion, fecha_proximo_seguimiento (AAAA-MM-DD o DD/MM/AAAA) y notas. El sponsor puede estar en el mismo archivo. Lo que falte toma un valor por defecto. Los nombres que ya existen se omiten."
        templateName="plantilla-socios.csv"
        template={MEMBERS_CSV_TEMPLATE}
        parse={parseMembersCsv}
        keyOf={memberKey}
        existingKeys={existingKeys}
        onImport={importMembers}
      />

      <FormSheet open={editing !== null} onOpenChange={(o) => !o && setEditing(null)} title={editing?.member ? 'Editar integrante' : 'Nuevo integrante'}>
        {editing && <MemberForm key={editing.member?.id ?? `new-${editing.sponsorId}`} editing={editing} all={data} onSubmit={save} onCancel={() => setEditing(null)} />}
      </FormSheet>

      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title="¿Eliminar integrante?"
        description={`Se eliminará a ${deleting?.name ?? ''}. Las personas que dependen de esta persona pasarán a su sponsor.`}
        onConfirm={confirmDelete}
      />
    </>
  );
}

const Kpi = ({ label, value }: { label: string; value: React.ReactNode }) => (
  <div className="card p-4">
    <dd className="text-2xl font-bold tabular-nums tracking-tight">{value}</dd>
    <dt className="text-xs text-muted-foreground">{label}</dt>
  </div>
);

function Node({ node, depth, today, onAdd, onEdit, onDelete, onCheck, onFollowUp, onSuggest }: {
  node: TeamNode; depth: number; today: string;
  onAdd: (sponsorId: string) => void; onEdit: (m: TeamMember) => void; onDelete: (m: TeamMember) => void; onCheck: (m: TeamMember, k: ChecklistKey) => void; onFollowUp: (m: TeamMember) => void; onSuggest: (m: TeamMember) => void;
}) {
  const m = node.member;
  const done = m.checklist.length;
  const stalled = isMemberStalled(m, today);
  const overdue = !!m.nextActionDate && m.nextActionDate < today;
  return (
    <li>
      <div className="card p-4">
        <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
          <div className={cn('flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-xs font-bold', m.status === 'shadow' ? 'bg-muted text-muted-foreground' : 'bg-orange-100 text-orange-800')}>
            {m.name.split(' ').map((p) => p[0]).slice(0, 2).join('')}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="truncate font-semibold">{m.name}</h3>
              <span className={m.status === 'shadow' ? 'badge-gray' : 'badge-green'}>{LABELS.memberStatus[m.status]}</span>
              {stalled && <span className="badge-yellow">Sin seguimiento</span>}
            </div>
            <p className="text-xs text-muted-foreground">Desde {formatDay(m.startDate, true)} · Volumen {m.monthlyVolume.toLocaleString('es-AR')}</p>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            <button onClick={() => onFollowUp(m)} className="btn-ghost btn-sm" title="Registrar seguimiento de hoy"><MessageCircle className="h-3.5 w-3.5" /> Seguimiento</button>
            <button aria-label={`Sugerir mensaje para ${m.name}`} title="Sugerir mensaje con IA" onClick={() => onSuggest(m)} className="flex h-8 w-8 items-center justify-center rounded-lg text-orange-500 hover:bg-orange-50"><Sparkles className="h-4 w-4" /></button>
            <button onClick={() => onAdd(m.id)} className="btn-ghost btn-sm"><UserPlus className="h-3.5 w-3.5" /> Equipo</button>
            <ChannelLinks name={m.name} phone={m.phone} social={m.social} email={m.email} />
            <button aria-label={`Editar ${m.name}`} onClick={() => onEdit(m)} className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground"><Pencil className="h-4 w-4" /></button>
            <button aria-label={`Eliminar ${m.name}`} onClick={() => onDelete(m)} className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-red-50 hover:text-red-600"><Trash2 className="h-4 w-4" /></button>
          </div>
        </div>

        {(m.nextActionDate || m.nextAction || m.notes) && (
          <div className="mt-3 space-y-1 text-xs">
            {(m.nextActionDate || m.nextAction) && (
              <p className={cn('flex flex-wrap items-center gap-x-1.5 font-medium', overdue ? 'text-red-600' : 'text-foreground')}>
                <CalendarClock className="h-3.5 w-3.5" />
                {m.nextActionDate ? relativeDay(m.nextActionDate, today) : 'Sin fecha'}
                {m.nextAction && <span className="font-normal text-muted-foreground">· {m.nextAction}</span>}
              </p>
            )}
            {m.notes && <p className="line-clamp-2 text-muted-foreground">{m.notes}</p>}
          </div>
        )}

        <details className="group mt-3">
          <summary className="flex cursor-pointer list-none items-center gap-3 text-xs text-muted-foreground [&::-webkit-details-marker]:hidden">
            <ProgressBar percent={Math.round((done / CHECKLIST.length) * 100)} className="flex-1" />
            <span className="shrink-0 tabular-nums">{done}/{CHECKLIST.length} pasos</span>
            <ChevronDown className="h-4 w-4 shrink-0 transition-transform group-open:rotate-180" />
          </summary>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            {CHECKLIST.map((k) => (
              <label key={k} className="flex cursor-pointer items-center gap-2 text-sm">
                <input type="checkbox" checked={m.checklist.includes(k)} onChange={() => onCheck(m, k)} className="h-4 w-4 rounded border-input accent-orange-500" />
                {LABELS.checklist[k]}
              </label>
            ))}
          </div>
        </details>
      </div>

      {node.children.length > 0 && (
        <ul className="ml-4 mt-3 space-y-3 border-l-2 border-dashed pl-4 sm:ml-6 sm:pl-6">
          {node.children.map((c) => (
            <Node key={c.member.id} node={c} depth={depth + 1} today={today} onAdd={onAdd} onEdit={onEdit} onDelete={onDelete} onCheck={onCheck} onFollowUp={onFollowUp} onSuggest={onSuggest} />
          ))}
        </ul>
      )}
    </li>
  );
}

function MemberForm({ editing, all, onSubmit, onCancel }: { editing: NonNullable<Editing>; all: TeamMember[]; onSubmit: (v: TeamMemberInput) => Promise<void>; onCancel: () => void }) {
  const m = editing.member;
  const blocked = m ? descendantIds(all, m.id) : new Set<string>();
  const sponsors = all.filter((x) => !blocked.has(x.id));
  const {
    register,
    handleSubmit,
    watch,
    formState: { errors, isSubmitting },
  } = useForm<TeamMemberInput>({
    resolver: zodResolver(teamMemberInputSchema),
    defaultValues: {
      name: m?.name ?? '',
      status: m?.status ?? 'shadow',
      sponsorId: m ? m.sponsorId : (editing.sponsorId ?? null),
      monthlyVolume: m?.monthlyVolume ?? 0,
      startDate: m?.startDate ?? todayStr(),
      phone: m?.phone ?? '',
      social: m?.social ?? '',
      email: m?.email ?? '',
      notes: m?.notes ?? '',
      nextAction: m?.nextAction ?? '',
      nextActionDate: m?.nextActionDate ?? '',
    },
  });
  const phoneHref = phoneLink(watch('phone'));
  const socialHref = socialLink(watch('social'));
  const emailHref = emailLink(watch('email'));
  const cls = (e?: unknown) => `input-field ${e ? 'input-error' : ''}`;

  return (
    <form onSubmit={handleSubmit(onSubmit)} noValidate className="flex flex-col gap-4 pb-4">
      <Field label="Nombre" htmlFor="tm-name" error={errors.name?.message}>
        <input id="tm-name" autoFocus placeholder="Ej. Paula Domínguez" aria-invalid={!!errors.name} className={cls(errors.name)} {...register('name')} />
      </Field>
      <Field label="Estado" htmlFor="tm-status" hint="Un nodo sombra lo gestionás vos hasta que cree su propia cuenta.">
        <select id="tm-status" className="input-field" {...register('status')}>
          {MEMBER_STATUSES.map((s) => <option key={s} value={s}>{LABELS.memberStatus[s]}</option>)}
        </select>
      </Field>
      <Field label="Sponsor" htmlFor="tm-sponsor">
        <select id="tm-sponsor" className="input-field" {...register('sponsorId', { setValueAs: (v: string) => v || null })}>
          <option value="">Yo (reclutado directo)</option>
          {sponsors.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Volumen del mes" htmlFor="tm-vol" error={errors.monthlyVolume?.message}>
          <input id="tm-vol" type="number" inputMode="numeric" min={0} aria-invalid={!!errors.monthlyVolume} className={cls(errors.monthlyVolume)} {...register('monthlyVolume')} />
        </Field>
        <Field label="Fecha de inicio" htmlFor="tm-start" error={errors.startDate?.message}>
          <input id="tm-start" type="date" aria-invalid={!!errors.startDate} className={cls(errors.startDate)} {...register('startDate')} />
        </Field>
      </div>
      <Field label="Teléfono" htmlFor="tm-phone" error={errors.phone?.message} hint="Con código de país, sin espacios (5493425482222). El botón abre WhatsApp.">
        <div className="flex gap-2">
          <input id="tm-phone" type="tel" inputMode="tel" placeholder="5493425482222" aria-invalid={!!errors.phone} className={cls(errors.phone)} {...register('phone')} />
          <GoButton href={phoneHref} title="Abrir en WhatsApp" empty="Ingresá un teléfono válido" />
        </div>
      </Field>
      <Field label="Red social" htmlFor="tm-social" error={errors.social?.message} hint="Link o dominio (instagram.com/usuario).">
        <div className="flex gap-2">
          <input id="tm-social" placeholder="instagram.com/usuario" aria-invalid={!!errors.social} className={cls(errors.social)} {...register('social')} />
          <GoButton href={socialHref} title="Abrir enlace" empty="Ingresá un link válido (instagram.com/usuario)" />
        </div>
      </Field>
      <Field label="Email" htmlFor="tm-email" error={errors.email?.message}>
        <div className="flex gap-2">
          <input id="tm-email" type="email" inputMode="email" placeholder="nombre@dominio.com" aria-invalid={!!errors.email} className={cls(errors.email)} {...register('email')} />
          <GoButton href={emailHref} title="Escribir un email" empty="Ingresá un email válido" />
        </div>
      </Field>
      <Field label="Próxima acción" htmlFor="tm-next" error={errors.nextAction?.message}>
        <input id="tm-next" placeholder="Ej. Llamarla por el cierre del mes" className={cls(errors.nextAction)} {...register('nextAction')} />
      </Field>
      <Field label="Fecha del próximo seguimiento" htmlFor="tm-nextdate" error={errors.nextActionDate?.message}>
        <input id="tm-nextdate" type="date" className={cls(errors.nextActionDate)} {...register('nextActionDate')} />
      </Field>
      <Field label="Notas" htmlFor="tm-notes" error={errors.notes?.message}>
        <textarea id="tm-notes" rows={3} placeholder="Cómo va, qué necesita, acuerdos…" className={cls(errors.notes)} {...register('notes')} />
      </Field>
      <div className="mt-2 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <button type="button" onClick={onCancel} disabled={isSubmitting} className="btn-ghost">Cancelar</button>
        <button type="submit" disabled={isSubmitting} className="btn-primary">{isSubmitting && <Spinner />} {m ? 'Guardar cambios' : 'Agregar integrante'}</button>
      </div>
    </form>
  );
}
