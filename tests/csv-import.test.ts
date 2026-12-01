import { describe, expect, it } from 'vitest';
import { CSV_TEMPLATE, MAX_IMPORT_ROWS, MEMBERS_CSV_TEMPLATE, parseContactsCsv, parseCsv, parseMembersCsv } from '@/lib/csv-import';

describe('parseCsv', () => {
  it('campos con comillas, comas, comillas escapadas y saltos de línea', () => {
    const t = 'a,b\n"Pérez, Ana","dijo ""hola""\nchau"\n';
    expect(parseCsv(t)).toEqual([['a', 'b'], ['Pérez, Ana', 'dijo "hola"\nchau']]);
  });
  it('detecta ; (Excel es-AR), quita BOM y CRLF, ignora líneas vacías', () => {
    expect(parseCsv('﻿nombre;medio\r\nAna;123\r\n\r\n')).toEqual([['nombre', 'medio'], ['Ana', '123']]);
  });
});

describe('parseContactsCsv', () => {
  it('la plantilla descargable es válida', () => {
    const r = parseContactsCsv(CSV_TEMPLATE);
    expect(r.fatal).toBeUndefined();
    expect(r.rows).toHaveLength(2);
    expect(r.rows.every((x) => x.input)).toBe(true);
    expect(r.rows[1]!.input!.category).toBe('cliente'); // "producto" → cliente
  });

  it('teléfono, red social y email en columnas separadas', () => {
    const r = parseContactsCsv('nombre,telefono,red_social,email\nAna,+54 9 342 548-2222,instagram.com/ana,ana@example.com\nBeto,12,,beto@mal');
    expect(r.rows[0]!.input).toMatchObject({ phone: '5493425482222', social: 'instagram.com/ana', email: 'ana@example.com' });
    expect(r.rows[1]!.input).toBeUndefined();
    expect(r.rows[1]!.errors.join(' ')).toMatch(/teléfono|email/);
  });

  it('formato anterior medio_de_contacto se reparte solo', () => {
    const r = parseContactsCsv('nombre,medio_de_contacto\nAna,5493425482222 / instagram.com/ana\nBeto,beto@example.com');
    expect(r.rows[0]!.input).toMatchObject({ phone: '5493425482222', social: 'instagram.com/ana' });
    expect(r.rows[1]!.input).toMatchObject({ email: 'beto@example.com' });
    expect(r.ignoredColumns).toEqual([]);
  });

  it('solo nombre es obligatorio y el resto toma valores por defecto', () => {
    const r = parseContactsCsv('Nombre\nAna Pérez');
    expect(r.rows[0]!.input).toMatchObject({ name: 'Ana Pérez', category: 'negocio', temperature: 'tibio', stage: 'conversacion', result: 'abierto', nextActionDate: '' });
  });

  it('encabezados con tildes/mayúsculas y valores con etiquetas visibles', () => {
    const r = parseContactsCsv('Nombre,Categoría,Temperatura,Etapa,Resultado\nAna,Producto,Fría,En seguimiento,Ahora no');
    expect(r.rows[0]!.input).toMatchObject({ category: 'cliente', temperature: 'frio', stage: 'seguimiento', result: 'despues' });
  });

  it('fechas DD/MM/AAAA se normalizan y las inválidas se reportan', () => {
    const r = parseContactsCsv('nombre,fecha_proximo_seguimiento\nAna,05/11/2026\nBeto,31/02/2026\nCata,mañana');
    expect(r.rows[0]!.input!.nextActionDate).toBe('2026-11-05');
    expect(r.rows[1]!.errors[0]).toContain('fecha');
    expect(r.rows[2]!.input).toBeUndefined();
  });

  it('filas inválidas llevan su número de línea y no frenan a las válidas', () => {
    const r = parseContactsCsv('nombre,temperatura\nAna,caliente\nB,tibio\nCarla,hirviendo');
    expect(r.rows.map((x) => !!x.input)).toEqual([true, false, false]);
    expect(r.rows[1]!.line).toBe(3);
    expect(r.rows[2]!.errors[0]).toContain('hirviendo');
  });

  it('errores fatales: vacío, sin columna nombre, sin filas, demasiadas filas', () => {
    expect(parseContactsCsv('').fatal).toBeTruthy();
    expect(parseContactsCsv('telefono\n123').fatal).toContain('nombre');
    expect(parseContactsCsv('nombre').fatal).toBeTruthy();
    expect(parseContactsCsv('nombre\n' + Array.from({ length: MAX_IMPORT_ROWS + 1 }, (_, i) => `P${i}`).join('\n')).fatal).toContain(String(MAX_IMPORT_ROWS));
  });

  it('informa columnas ignoradas', () => {
    expect(parseContactsCsv('nombre,color_favorito\nAna,rojo').ignoredColumns).toEqual(['color_favorito']);
  });
});

describe('parseMembersCsv', () => {
  it('la plantilla de socios es válida y trae el sponsor por nombre', () => {
    const r = parseMembersCsv(MEMBERS_CSV_TEMPLATE);
    expect(r.fatal).toBeUndefined();
    expect(r.rows).toHaveLength(2);
    expect(r.rows.every((x) => x.input)).toBe(true);
    expect(r.rows[0]!.input).toMatchObject({ name: 'Paula Domínguez', status: 'registered', sponsorName: '', monthlyVolume: 420, startDate: '2026-06-01', nextActionDate: '2026-10-20' });
    expect(r.rows[1]!.input).toMatchObject({ name: 'Lautaro Quiroga', status: 'shadow', sponsorName: 'Paula Domínguez', monthlyVolume: 260 });
  });

  it('solo nombre es obligatorio: queda nodo sombra, directo, volumen 0 y fecha de inicio de hoy', () => {
    const r = parseMembersCsv('Nombre\nAna Pérez');
    expect(r.rows[0]!.input).toMatchObject({ name: 'Ana Pérez', status: 'shadow', sponsorId: null, sponsorName: '', monthlyVolume: 0, nextActionDate: '' });
    expect(r.rows[0]!.input!.startDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('sponsor "yo"/"directo" es reclutado directo; teléfono, red y email se normalizan', () => {
    const r = parseMembersCsv('nombre,sponsor,telefono,red_social,email\nAna,Yo,+54 9 342 548-2222,instagram.com/ana,ana@example.com\nBeto,directo,,,');
    expect(r.rows[0]!.input).toMatchObject({ sponsorName: '', phone: '5493425482222', social: 'instagram.com/ana', email: 'ana@example.com' });
    expect(r.rows[1]!.input!.sponsorName).toBe('');
  });

  it('estado con etiquetas visibles y volumen con formato argentino', () => {
    const r = parseMembersCsv('nombre,estado,volumen\nAna,Con cuenta,"1.250,50"\nBeto,Nodo sombra,$ 300\nCata,inventado,abc');
    expect(r.rows[0]!.input).toMatchObject({ status: 'registered', monthlyVolume: 1250.5 });
    expect(r.rows[1]!.input).toMatchObject({ status: 'shadow', monthlyVolume: 300 });
    expect(r.rows[2]!.input).toBeUndefined();
    expect(r.rows[2]!.errors.join(' ')).toMatch(/estado/);
    expect(r.rows[2]!.errors.join(' ')).toMatch(/volumen/);
  });

  it('"fecha" es la fecha de inicio y la de seguimiento va en fecha_proximo_seguimiento', () => {
    const r = parseMembersCsv('nombre,fecha,fecha_proximo_seguimiento\nAna,05/03/2026,2026-11-01\nBeto,31/02/2026,');
    expect(r.rows[0]!.input).toMatchObject({ startDate: '2026-03-05', nextActionDate: '2026-11-01' });
    expect(r.rows[1]!.input).toBeUndefined();
    expect(r.rows[1]!.errors[0]).toContain('fecha de inicio');
  });

  it('errores fatales: sin columna nombre y demasiadas filas', () => {
    expect(parseMembersCsv('telefono\n123').fatal).toContain('nombre');
    expect(parseMembersCsv('nombre\n' + Array.from({ length: MAX_IMPORT_ROWS + 1 }, (_, i) => `S${i}`).join('\n')).fatal).toContain(String(MAX_IMPORT_ROWS));
  });
});
