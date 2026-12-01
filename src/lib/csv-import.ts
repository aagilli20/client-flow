import { phoneDigits, splitContactMethod } from './contact-link';
import { todayStr } from './dates';
import {
  contactInputSchema,
  teamMemberInputSchema,
  CATEGORIES,
  MEMBER_STATUSES,
  RESULTS,
  STAGES,
  TEMPERATURES,
  type ContactInput,
  type TeamMemberInput,
} from './types';

/** Importación de prospectos y de socios desde CSV. Lógica pura (sin DOM) para poder testearla. */

export const MAX_IMPORT_ROWS = 500;
export const MAX_IMPORT_BYTES = 1_000_000;

export const CSV_TEMPLATE =
  'nombre,telefono,red_social,email,categoria,temperatura,etapa,resultado,proxima_accion,fecha_proximo_seguimiento,notas\n' +
  'Lucía Fernández,5493425482222,instagram.com/lucia.fernandez,lucia@example.com,negocio,caliente,propuesta,abierto,Enviar propuesta,2026-10-20,Muy interesada\n' +
  'Martín Rossi,,instagram.com/martinrossi,,producto,tibio,seguimiento,abierto,,,\n';

export const MEMBERS_CSV_TEMPLATE =
  'nombre,telefono,red_social,email,estado,sponsor,volumen,fecha_inicio,proxima_accion,fecha_proximo_seguimiento,notas\n' +
  'Paula Domínguez,5493425482222,instagram.com/paula.dominguez,paula@example.com,con cuenta,,420,2026-06-01,Revisar el cierre del mes,2026-10-20,Líder del equipo\n' +
  'Lautaro Quiroga,,instagram.com/lautaro.q,,nodo sombra,Paula Domínguez,260,2026-07-11,,,\n';

/** Parser CSV (RFC 4180): comillas, comillas escapadas "" y saltos de línea dentro de campos. */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, '');
  const firstLine = src.split(/\r?\n/, 1)[0] ?? '';
  const count = (c: string) => firstLine.split(c).length - 1;
  const delim = count(';') > count(',') && count(';') >= count('\t') ? ';' : count('\t') > count(',') ? '\t' : ',';

  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delim) { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(field); field = '';
      rows.push(row); row = [];
    } else field += ch;
  }
  if (field !== '' || row.length > 0) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

const norm = (s: string) =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

/** Encabezados del formato anterior (un solo campo): se reparte en teléfono / red social / email. */
const LEGACY_METHOD = ['medio_de_contacto', 'medio_contacto', 'medio', 'contacto'];

// Alias de encabezados comunes a prospectos y socios.
const COMMON_HEADERS = {
  name: ['nombre', 'name', 'prospecto', 'socio', 'integrante', 'nombre_y_apellido', 'apellido_y_nombre'],
  phone: ['telefono', 'tel', 'celular', 'whatsapp', 'movil', 'phone'],
  social: ['red_social', 'redes_sociales', 'red', 'social', 'instagram', 'ig', 'link', 'facebook'],
  email: ['email', 'e_mail', 'mail', 'correo', 'correo_electronico'],
  notes: ['notas', 'nota', 'notes', 'observaciones', 'comentarios'],
  nextAction: ['proxima_accion', 'next_action', 'accion'],
  nextActionDate: ['fecha_proximo_seguimiento', 'proximo_seguimiento', 'fecha_seguimiento', 'fecha_proxima_accion', 'fecha'],
};

const CONTACT_HEADERS: Record<keyof ContactInput, string[]> = {
  ...COMMON_HEADERS,
  category: ['categoria', 'category', 'tipo'],
  temperature: ['temperatura', 'temperature'],
  stage: ['etapa', 'stage'],
  result: ['resultado', 'result', 'estado'],
};

const MEMBER_HEADERS = {
  ...COMMON_HEADERS,
  // en la plantilla de socios "fecha" suele ser la de inicio, así que no se toma como fecha de seguimiento
  nextActionDate: COMMON_HEADERS.nextActionDate.filter((h) => h !== 'fecha'),
  status: ['estado', 'status', 'tipo'],
  sponsor: ['sponsor', 'patrocinador', 'invitado_por', 'referente', 'lider', 'reclutado_por'],
  monthlyVolume: ['volumen', 'volumen_mensual', 'volumen_del_mes', 'vol'],
  startDate: ['fecha_inicio', 'fecha_de_inicio', 'inicio', 'desde', 'fecha_ingreso', 'ingreso', 'fecha'],
} as const;

const VALUE_ALIASES: Record<string, Record<string, string>> = {
  category: { negocio: 'negocio', cliente: 'cliente', producto: 'cliente' },
  temperature: { frio: 'frio', fria: 'frio', tibio: 'tibio', tibia: 'tibio', templado: 'tibio', caliente: 'caliente' },
  stage: {
    conversacion: 'conversacion', conversacion_iniciada: 'conversacion', seguimiento: 'seguimiento', en_seguimiento: 'seguimiento',
    presentacion: 'presentacion', propuesta: 'propuesta',
  },
  result: {
    abierto: 'abierto', cliente: 'cliente', recurrente: 'recurrente', cliente_recurrente: 'recurrente', equipo: 'equipo',
    entro_al_equipo: 'equipo', despues: 'despues', ahora_no: 'despues', no: 'no',
  },
  status: {
    shadow: 'shadow', sombra: 'shadow', nodo_sombra: 'shadow', sin_cuenta: 'shadow',
    registered: 'registered', registrado: 'registered', con_cuenta: 'registered', cuenta: 'registered',
  },
};
const ALLOWED = { category: CATEGORIES, temperature: TEMPERATURES, stage: STAGES, result: RESULTS, status: MEMBER_STATUSES } as const;
const FIELD_LABEL: Record<string, string> = {
  name: 'nombre', phone: 'teléfono', social: 'red social', email: 'email', category: 'categoría', temperature: 'temperatura', stage: 'etapa',
  result: 'resultado', notes: 'notas', nextAction: 'próxima acción', nextActionDate: 'fecha de seguimiento',
  status: 'estado', sponsor: 'sponsor', monthlyVolume: 'volumen', startDate: 'fecha de inicio',
};

function parseDate(v: string): string | null {
  const s = v.trim();
  if (!s) return '';
  let y: number, m: number, d: number;
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (match) [y, m, d] = [+match[1]!, +match[2]!, +match[3]!];
  else if ((match = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(s))) [d, m, y] = [+match[1]!, +match[2]!, +match[3]!];
  else return null;
  const dt = new Date(y, m - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** "1250", "1.250", "1.250,50", "1250.5" → string numérico para Zod; texto no numérico se deja tal cual para que falle la validación. */
function parseNumber(v: string): string {
  const s = v.trim().replace(/^\$\s*/, '');
  if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) return s.replace(/\./g, '').replace(',', '.');
  if (/^\d+,\d+$/.test(s)) return s.replace(',', '.');
  return s;
}

export interface ImportRow<T> {
  line: number; // número de línea en el archivo (1 = encabezado)
  input?: T;
  errors: string[];
}
export interface ImportParse<T> {
  rows: ImportRow<T>[];
  ignoredColumns: string[];
  fatal?: string;
}

/** Socio a importar: los datos del formulario más el nombre de su sponsor (se resuelve a un id al guardar). */
export type MemberImport = TeamMemberInput & { sponsorName: string };

type Fields = Record<string, readonly string[]>;

/** Detecta las columnas por encabezado y valida lo común a cualquier importación. */
function readTable(text: string, headers: Fields, withLegacy: boolean) {
  const table = parseCsv(text);
  if (table.length === 0) return { fatal: 'El archivo está vacío.' } as const;

  const header = table[0]!.map(norm);
  const colOf: Record<string, number> = {};
  const taken = new Set<number>();
  for (const field of Object.keys(headers)) {
    const idx = header.findIndex((h, i) => !taken.has(i) && headers[field]!.includes(h));
    if (idx >= 0) { colOf[field] = idx; taken.add(idx); }
  }
  const legacyCol = withLegacy ? header.findIndex((h) => LEGACY_METHOD.includes(h)) : -1;
  if (legacyCol >= 0) taken.add(legacyCol);
  const ignoredColumns = table[0]!.filter((_, i) => !taken.has(i) && header[i] !== '');

  const fail = (fatal: string) => ({ fatal, ignoredColumns }) as const;
  if (colOf.name === undefined) return fail('No encontré la columna "nombre" en el encabezado (primera fila).');
  if (table.length === 1) return fail('El archivo solo tiene encabezado, sin filas de datos.');
  if (table.length - 1 > MAX_IMPORT_ROWS) return fail(`El archivo tiene ${table.length - 1} filas; el máximo por importación es ${MAX_IMPORT_ROWS}.`);
  return { cells: table.slice(1), colOf, legacyCol, ignoredColumns } as const;
}

function zodErrors(error: { issues: { path: (string | number)[]; message: string }[] }, errors: string[]) {
  for (const issue of error.issues) {
    const key = String(issue.path[0] ?? '');
    if (!errors.some((e) => e.startsWith(FIELD_LABEL[key] ?? '\0'))) errors.push(`${FIELD_LABEL[key] ?? key}: ${issue.message}`);
  }
}

/** Mapea un valor con alias (ej. "Fría" → "frio"); devuelve '' si no hay valor y null (con error) si no es válido. */
function mapValue(field: 'category' | 'temperature' | 'stage' | 'result' | 'status', raw: string, errors: string[]): string {
  if (!raw) return '';
  const mapped = VALUE_ALIASES[field]![norm(raw)];
  if (mapped && (ALLOWED[field] as readonly string[]).includes(mapped)) return mapped;
  const options = field === 'status' ? 'nodo sombra, con cuenta' : (ALLOWED[field] as readonly string[]).join(', ');
  errors.push(`${FIELD_LABEL[field]} "${raw}" no es válido (usá: ${options})`);
  return '';
}

function normalizePhone(draft: Record<string, string>) {
  // normaliza a solo dígitos; si trae letras, queda como está y falla la validación
  if (draft.phone && /^\+?[\d\s().-]+$/.test(draft.phone)) draft.phone = phoneDigits(draft.phone);
}

export function parseContactsCsv(text: string): ImportParse<ContactInput> {
  const t = readTable(text, CONTACT_HEADERS, true);
  if ('fatal' in t) return { rows: [], ignoredColumns: t.ignoredColumns ?? [], fatal: t.fatal };
  const { cells, colOf, legacyCol } = t;

  const rows = cells.map((row, i): ImportRow<ContactInput> => {
    const get = (f: string) => (colOf[f] === undefined ? '' : (row[colOf[f]] ?? '').trim());
    const errors: string[] = [];
    const draft: Record<string, string> = {
      name: get('name'), phone: get('phone'), social: get('social'), email: get('email'), notes: get('notes'), nextAction: get('nextAction'),
      category: 'negocio', temperature: 'tibio', stage: 'conversacion', result: 'abierto', nextActionDate: '',
    };
    if (legacyCol >= 0) {
      const legacy = splitContactMethod(row[legacyCol] ?? '');
      for (const k of ['phone', 'social', 'email'] as const) draft[k] ||= legacy[k];
    }
    normalizePhone(draft);

    for (const f of ['category', 'temperature', 'stage', 'result'] as const) draft[f] = mapValue(f, get(f), errors) || draft[f]!;
    const rawDate = get('nextActionDate');
    if (rawDate) {
      const date = parseDate(rawDate);
      if (date === null) errors.push(`fecha "${rawDate}" no es válida (usá AAAA-MM-DD o DD/MM/AAAA)`);
      else draft.nextActionDate = date;
    }

    const parsed = contactInputSchema.safeParse(draft);
    if (!parsed.success) zodErrors(parsed.error, errors);
    return { line: i + 2, ...(errors.length === 0 && parsed.success ? { input: parsed.data } : {}), errors };
  });
  return { rows, ignoredColumns: t.ignoredColumns };
}

export function parseMembersCsv(text: string): ImportParse<MemberImport> {
  const t = readTable(text, MEMBER_HEADERS, true);
  if ('fatal' in t) return { rows: [], ignoredColumns: t.ignoredColumns ?? [], fatal: t.fatal };
  const { cells, colOf, legacyCol } = t;
  const today = todayStr();

  const rows = cells.map((row, i): ImportRow<MemberImport> => {
    const get = (f: string) => (colOf[f] === undefined ? '' : (row[colOf[f]] ?? '').trim());
    const errors: string[] = [];
    const draft: Record<string, string | null> = {
      name: get('name'), phone: get('phone'), social: get('social'), email: get('email'), notes: get('notes'), nextAction: get('nextAction'),
      status: 'shadow', sponsorId: null, monthlyVolume: parseNumber(get('monthlyVolume')) || '0', startDate: today, nextActionDate: '',
    };
    if (legacyCol >= 0) {
      const legacy = splitContactMethod(row[legacyCol] ?? '');
      for (const k of ['phone', 'social', 'email'] as const) draft[k] ||= legacy[k];
    }
    normalizePhone(draft as Record<string, string>);
    draft.status = mapValue('status', get('status'), errors) || 'shadow';

    for (const [field, label] of [['startDate', 'fecha de inicio'], ['nextActionDate', 'fecha de seguimiento']] as const) {
      const raw = get(field);
      if (!raw) continue;
      const date = parseDate(raw);
      if (date === null) errors.push(`${label} "${raw}" no es válida (usá AAAA-MM-DD o DD/MM/AAAA)`);
      else draft[field] = date;
    }

    const parsed = teamMemberInputSchema.safeParse(draft);
    if (!parsed.success) zodErrors(parsed.error, errors);
    // "yo" o vacío = reclutado directo; cualquier otro valor es el nombre del sponsor
    const sponsorRaw = get('sponsor');
    const sponsorName = ['', 'yo', 'directo', 'ninguno', '-'].includes(norm(sponsorRaw).replace(/_/g, '')) ? '' : sponsorRaw;
    return { line: i + 2, ...(errors.length === 0 && parsed.success ? { input: { ...parsed.data, sponsorName } } : {}), errors };
  });
  return { rows, ignoredColumns: t.ignoredColumns };
}
