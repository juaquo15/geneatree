import { isDeepStrictEqual } from 'node:util';
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { exportGedcom } from '../src/lib/gedcom/export';
import { importGedcom } from '../src/lib/gedcom/import';
import { parseDate } from '../src/lib/gedcom/dates';
import { newId } from '../src/lib/model/edit';
import type { Family, Person, TreeData } from '../src/lib/model/types';

const read = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
// Datos reales, fuera de git: se corre con GED_PATH=ruta/al/archivo.ged y se omite si falta.
const realPath = process.env.GED_PATH;

const sortedValues = <T extends { id: string }>(m: Map<string, T>) =>
  [...m.values()].sort((a, b) => (a.id < b.id ? -1 : 1));

function roundTrip(tree: TreeData) {
  const text = exportGedcom(tree, { now: new Date(2026, 10, 5) });
  return { text, back: importGedcom(text) };
}

function expectSame(a: TreeData, b: TreeData) {
  expect(sortedValues(b.people)).toEqual(sortedValues(a.people));
  expect(sortedValues(b.families)).toEqual(sortedValues(a.families));
}

const person = (rin: number, over: Partial<Person> = {}): Person => ({
  id: `i${rin}`,
  rin,
  sex: 'U',
  givenNames: '',
  surname: '',
  surname2: '',
  suffix: '',
  title: '',
  nickname: '',
  altNames: [],
  events: [],
  notes: '',
  media: [],
  parents: [],
  spouseFamilies: [],
  ...over,
});
const treeOf = (people: Person[], families: Family[] = []): TreeData => ({
  people: new Map(people.map((p) => [p.id, p])),
  families: new Map(families.map((f) => [f.id, f])),
  warnings: [],
  preservedTags: new Map(),
});

describe('exportGedcom', () => {
  it.each(['familia-ficticia.ged', 'xss.ged'])('reimporta %s idéntico', (name) => {
    const tree = importGedcom(read(name));
    expectSame(tree, roundTrip(tree).back);
  });

  it('formato: CRLF, sin BOM, cabecera y TRLR', () => {
    const { text } = roundTrip(importGedcom(read('familia-ficticia.ged')));
    expect(text.charCodeAt(0)).not.toBe(0xfeff);
    expect(text.startsWith('0 HEAD\r\n1 SOUR GeneaTree\r\n')).toBe(true);
    expect(text).toContain('1 DATE 5 Nov 2026\r\n');
    expect(text.endsWith('0 TRLR')).toBe(true);
    expect(text.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
    expect(text).toContain('0 @I1@ INDI\r\n');
    expect(text).toContain('1 _UID AAAA0000000000000000000000000000AAAA');
  });

  it('notas con saltos y líneas de 600 caracteres usan CONT y CONC', () => {
    const long = 'ñ😀'.repeat(200);
    const p = person(1, { notes: `uno\n\ndos con "comillas"\n${long}\n`, givenNames: 'A' });
    const { text, back } = roundTrip(treeOf([p]));
    expect(text).toContain('2 CONT');
    expect(text).toContain('2 CONC');
    for (const line of text.split('\r\n')) expect(line.length).toBeLessThanOrEqual(245);
    expect(text).not.toMatch(/[\uD800-\uDBFF]\r\n|\r\n\d CONC [\uDC00-\uDFFF]/);
    expectSame(treeOf([p]), back);
  });

  it('apellido materno y sufijo real conviven', () => {
    const p = person(1, { givenNames: 'Juan', surname: 'Pérez', surname2: 'Soto', suffix: 'Jr.', title: 'Capitán' });
    expectSame(treeOf([p]), roundTrip(treeOf([p])).back);
  });

  it('título con nombre de pila que lo repite no se recorta', () => {
    const p = person(1, { givenNames: 'Capitán Juan', surname: 'X', title: 'Capitán' });
    expectSame(treeOf([p]), roundTrip(treeOf([p])).back);
  });

  it('tipo de evento propio, notas en atributos y en eventos normales', () => {
    const ev = (type: string, note?: string) => ({
      type,
      date: parseDate('Por 1900'),
      place: 'Lugar',
      cause: 'Causa',
      ...(note !== undefined ? { note } : {}),
    });
    const p = person(1, {
      events: [
        ev('Bautizo en casa', 'nota\ncon salto'),
        ev('OCCU', 'Agricultor\n\nOtro'),
        ev('RESI'),
        ev('BIRT', 'nota de nacimiento'),
        ev('EVEN'),
        ev('MARR', 'en persona'),
        { type: 'DEAT', extra: [{ tag: '_X', value: 'v', children: [] }] },
      ],
    });
    const f: Family = {
      id: 'f1',
      mrin: 1,
      childIds: [],
      events: [ev('MARR', 'nota'), ev('Evento raro', 'n'), ev('OCCU', 'tal')],
      notes: 'familia\nnota',
      changedAt: '3 Mar 2021 08:09:10',
    };
    const t = treeOf([p], [f]);
    const { text, back } = roundTrip(t);
    expect(text).toContain('1 OCCU Agricultor\r\n2 CONT\r\n2 CONT Otro');
    expect(text).toContain('1 EVEN Bautizo en casa');
    expectSame(t, back);
  });

  it('nombres alternativos', () => {
    const p = person(1, {
      givenNames: 'María',
      surname: 'Soto',
      nickname: 'Mary',
      altNames: [
        { type: '_AKA', value: 'Maruja' },
        { type: '_MARNM', value: 'María de Pérez' },
        { type: 'NAME', value: 'María Otra' },
      ],
    });
    expectSame(treeOf([p]), roundTrip(treeOf([p])).back);
  });

  it('media con primary true, false y sin definir', () => {
    const p = person(1, {
      media: [
        { file: 'a\\b.jpg', format: 'jpg', title: 'T', note: 'n\nm', primary: true },
        { file: 'c.jpg', primary: false },
        { file: 'd.jpg', extra: [{ tag: '_TYPE', value: 'PHOTO', children: [] }] },
      ],
    });
    const { text, back } = roundTrip(treeOf([p]));
    expect(text).toContain('2 _PRIM N');
    expectSame(treeOf([p]), back);
  });

  it('ids generados por la app sobreviven con y sin RIN repetido', () => {
    const a = newId();
    const b = newId();
    const fid = newId();
    const pa = person(1, { id: a, sex: 'M', spouseFamilies: [fid], changedAt: '1 Jan 2020' });
    const pb = person(2, { id: b, sex: 'F', parents: [{ familyId: fid, pedigree: 'adopted', primary: true }] });
    const f: Family = { id: fid, mrin: 7, husbandId: a, childIds: [b], events: [], notes: '' };
    const t = treeOf([pa, pb], [f]);
    const { text, back } = roundTrip(t);
    expect(text).toContain(`1 _UID ${a.toUpperCase()}`);
    expectSame(t, back);
  });

  it('ids tomados del xref sin _UID sobreviven la ida y vuelta', () => {
    const tree = importGedcom(
      ['0 HEAD', '0 @P1@ INDI', '1 NAME Ana /Uno/', '1 FAMS @FAM7@', '0 @FAM7@ FAM', '1 WIFE @P1@', '0 TRLR'].join('\r\n'),
    );
    expectSame(tree, roundTrip(tree).back);
  });

  it('persona sin nombre sigue teniendo NAME primario', () => {
    const p = person(1, { altNames: [{ type: 'NAME', value: 'Otro' }] });
    expectSame(treeOf([p]), roundTrip(treeOf([p])).back);
  });
});

describe.skipIf(!realPath || !existsSync(realPath))('tata.ged (datos reales)', () => {
  it('ida y vuelta sin diferencias', () => {
    const tree = importGedcom(readFileSync(realPath!, 'utf8'));
    const t0 = performance.now();
    const text = exportGedcom(tree);
    const t1 = performance.now();
    const back = importGedcom(text);
    const t2 = performance.now();
    console.log(
      `tata: ${tree.people.size} personas, ${tree.families.size} familias; ` +
        `exportar ${(t1 - t0).toFixed(0)} ms, reimportar ${(t2 - t1).toFixed(0)} ms, ${(text.length / 1e6).toFixed(1)} MB`,
    );
    const diff = (a: Map<string, { id: string }>, b: Map<string, { id: string }>) => {
      const bad: string[] = [];
      for (const [id, v] of a) if (!isDeepStrictEqual(v, b.get(id))) bad.push(id);
      return bad;
    };
    const badP = diff(tree.people, back.people);
    const badF = diff(tree.families, back.families);
    if (badP.length || badF.length) {
      console.log('personas distintas', badP.length, badP.slice(0, 3), 'familias', badF.length, badF.slice(0, 3));
      if (badP[0]) console.log(JSON.stringify(tree.people.get(badP[0])), '\n', JSON.stringify(back.people.get(badP[0])));
    }
    expect(back.people.size).toBe(tree.people.size);
    expect(back.families.size).toBe(tree.families.size);
    expect(badP.length).toBe(0);
    expect(badF.length).toBe(0);
  }, 120_000);
});
