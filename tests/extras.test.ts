import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { exportGedcom } from '../src/lib/gedcom/export';
import { importGedcom } from '../src/lib/gedcom/import';
import { findDuplicates, phonetic } from '../src/lib/model/duplicates';
import { applyState, EditTx, invert, linkSpouse, mergePeople } from '../src/lib/model/edit';
import { ancestors, descendants } from '../src/lib/model/kin';
import { renamePlaces, similarPlaces } from '../src/lib/model/places';
import type { TreeData } from '../src/lib/model/types';
import { matchFiles } from '../src/lib/store/photos';
import { mergeRecord } from '../src/lib/sync/merge';

const fixture = readFileSync(new URL('./fixtures/familia-ficticia.ged', import.meta.url), 'utf8');
const ged = (...lines: string[]) => importGedcom(['0 HEAD', '1 CHAR UTF-8', ...lines, '0 TRLR', ''].join('\n'));

function expectLinked(t: TreeData) {
  for (const f of t.families.values()) {
    for (const id of [f.husbandId, f.wifeId]) if (id) expect(t.people.get(id)?.spouseFamilies).toContain(f.id);
    for (const c of f.childIds) expect(t.people.get(c)?.parents.map((l) => l.familyId)).toContain(f.id);
  }
  for (const p of t.people.values()) {
    for (const id of p.spouseFamilies) expect([t.families.get(id)?.husbandId, t.families.get(id)?.wifeId]).toContain(p.id);
    for (const l of p.parents) expect(t.families.get(l.familyId)?.childIds).toContain(p.id);
  }
}

describe('clave fonética', () => {
  it.each([
    ['Vásquez', 'Bazques'],
    ['González', 'Gonsales'],
    ['Hernández', 'Ernandes'],
    ['Jiménez', 'Gimenez'],
    ['Llanos', 'Yanos'],
    ['Cevallos', 'Zeballos'],
    ['Echeverría', 'Hecheberria'],
  ])('%s suena como %s', (a, b) => expect(phonetic(a)).toBe(phonetic(b)));
  it.each([['Soto', 'Rojas'], ['Muñoz', 'Mora'], ['Guerra', 'Jara'], ['Chávez', 'Cabeza']])('%s no suena como %s', (a, b) =>
    expect(phonetic(a)).not.toBe(phonetic(b)),
  );
});

describe('personas repetidas', () => {
  const twins = () =>
    ged(
      '0 @I1@ INDI', '1 NAME Rosa /Soto/', '1 SEX F', '1 BIRT', '2 DATE 1850', '1 NOTE uno', '1 FAMS @F1@',
      '0 @I2@ INDI', '1 NAME Rosa Elena /Soto/', '1 SEX F', '1 BIRT', '2 DATE 1850', '1 DEAT', '2 DATE 1900', '1 NOTE dos', '1 FAMC @F2@',
      '0 @I3@ INDI', '1 NAME Luis /Rojas/', '1 SEX M', '1 FAMS @F1@',
      '0 @I4@ INDI', '1 NAME Juan /Soto/', '1 SEX M', '1 FAMS @F2@',
      '0 @I5@ INDI', '1 NAME Rosa /Soto/', '1 SEX F', '1 BIRT', '2 DATE 1700',
      '0 @F1@ FAM', '1 HUSB @I3@', '1 WIFE @I1@',
      '0 @F2@ FAM', '1 HUSB @I4@', '1 CHIL @I2@',
    );

  it('no propone a quien nació en otra época', () => {
    for (const d of findDuplicates(twins())) expect([d.a.id, d.b.id]).not.toContain('i5');
  });

  it('unir conserva datos, notas y familias de ambas, y se deshace por completo', () => {
    const t = twins();
    const before = exportGedcom(t, { now: new Date(0) });
    const tx = new EditTx(t, 'unir');
    mergePeople(tx, 'i1', 'i2');
    const change = tx.commit();
    const p = t.people.get('i1')!;
    expect(t.people.has('i2')).toBe(false);
    expect(p.notes).toBe('uno\n\ndos');
    expect(p.events.map((e) => e.type)).toEqual(['BIRT', 'DEAT']);
    expect(p.altNames).toContainEqual({ type: '_AKA', value: 'Rosa Elena Soto' });
    expect(p.parents.map((l) => l.familyId)).toEqual(['f2']);
    expectLinked(t);
    applyState(t, invert(change, 'deshacer').after);
    expect(exportGedcom(t, { now: new Date(0) })).toBe(before);
  });

  it('se niega a unir cónyuges, o padre e hijo', () => {
    const t = twins();
    expect(() => mergePeople(new EditTx(t, 'x'), 'i4', 'i2')).toThrow();
    const u = ged('0 @I1@ INDI', '1 NAME A /B/', '0 @I2@ INDI', '1 NAME A /B/');
    const tx = new EditTx(u, 'casar');
    linkSpouse(tx, 'i1', 'i2');
    tx.commit();
    expect(() => mergePeople(new EditTx(u, 'x'), 'i1', 'i2')).toThrow(/cónyuges/);
  });

  it('no une a un abuelo con su nieto del mismo nombre', () => {
    const t = ged(
      '0 @I1@ INDI', '1 NAME Juan /Soto/', '1 SEX M', '1 FAMS @F1@',
      '0 @I2@ INDI', '1 NAME Pedro /Soto/', '1 SEX M', '1 FAMC @F1@', '1 FAMS @F2@',
      '0 @I3@ INDI', '1 NAME Juan /Soto/', '1 SEX M', '1 FAMC @F2@',
      '0 @F1@ FAM', '1 HUSB @I1@', '1 CHIL @I2@',
      '0 @F2@ FAM', '1 HUSB @I2@', '1 CHIL @I3@',
    );
    for (const [a, b] of [['i1', 'i3'], ['i3', 'i1']] as const) {
      expect(() => mergePeople(new EditTx(t, 'x'), a, b)).toThrow(/antepasad/);
    }
  });
});

describe('reportes', () => {
  it('antepasados con numeración Sosa y descendientes numerados', () => {
    const t = importGedcom(fixture);
    const child = [...t.people.values()].find((p) => p.parents.length)!;
    const up = ancestors(t, child, 5);
    expect(up[0]).toEqual([{ sosa: 1, person: child }]);
    expect(up[1]!.map((a) => a.sosa)).toEqual(expect.arrayContaining([2]));
    const { list } = descendants(t, up[1]![0]!.person, 5);
    expect(list[0]!.number).toBe('1');
    expect(list.map((d) => d.person.id)).toContain(child.id);
  });
  it('un ciclo en los datos no cuelga los reportes', () => {
    const t = ged(
      '0 @I1@ INDI', '1 NAME A /X/', '1 SEX M', '1 FAMS @F1@', '1 FAMC @F2@',
      '0 @I2@ INDI', '1 NAME B /X/', '1 SEX M', '1 FAMS @F2@', '1 FAMC @F1@',
      '0 @F1@ FAM', '1 HUSB @I1@', '1 CHIL @I2@',
      '0 @F2@ FAM', '1 HUSB @I2@', '1 CHIL @I1@',
    );
    expect(descendants(t, t.people.get('i1')!, 50).list.length).toBeLessThan(5);
    expect(ancestors(t, t.people.get('i1')!, 10)).toHaveLength(10);
  });
});

it('unificar lugares agrupa por tildes, mayúsculas y puntuación, y no mezcla lugares distintos', () => {
  const t = ged(
    '0 @I1@ INDI', '1 NAME A /X/', '1 BIRT', '2 PLAC Curicó, Chile', '1 DEAT', '2 PLAC Curicó, Chile',
    '0 @I2@ INDI', '1 NAME B /X/', '1 BIRT', '2 PLAC curico Chile', '1 DEAT', '2 PLAC Talca',
  );
  const [g, ...rest] = similarPlaces(t);
  expect(rest).toEqual([]);
  expect(g!.variants).toEqual([{ text: 'Curicó, Chile', count: 2 }, { text: 'curico Chile', count: 1 }]);
  const tx = new EditTx(t, 'lugares');
  renamePlaces(tx, g!.variants.map((v) => v.text), 'Curicó, Chile');
  expect(tx.commit().after.people.map(([id]) => id)).toEqual(['i2']);
  expect(similarPlaces(t)).toEqual([]);
});

it('emparejar fotos: por nombre sin distinguir mayúsculas y, si se repite, por carpeta', () => {
  const files = ['genes/a/foto.jpg', 'genes/b/FOTO.JPG', 'genes/otra.jpg'].map((path) => ({ path, file: path }));
  const found = matchFiles(['C:\\PAF\\genes\\B\\Foto.jpg', 'D:\\x\\a\\foto.jpg', 'falta.jpg'], files);
  expect(Object.fromEntries(found)).toEqual({ 'C:\\PAF\\genes\\B\\Foto.jpg': 'genes/b/FOTO.JPG', 'D:\\x\\a\\foto.jpg': 'genes/a/foto.jpg' });
});

it('conflictos: borrar un evento aquí y cambiarle el nombre allá conserva ambas cosas', () => {
  const base = ged('0 @I1@ INDI', '1 NAME A /B/', '1 BIRT', '2 DATE 1900', '1 DEAT', '2 DATE 1950').people.get('i1')!;
  const local = { ...base, events: base.events.slice(1) };
  const remote = { ...base, givenNames: 'Remoto' };
  const m = mergeRecord(base, local, remote)!;
  expect(m.givenNames).toBe('Remoto');
  expect(m.events).toEqual(local.events);
});

describe('S-13 GEDCOM malicioso', () => {
  const within = (ms: number, fn: () => void) => {
    const t0 = performance.now();
    fn();
    expect(performance.now() - t0).toBeLessThan(ms);
  };
  it('niveles absurdos', () => {
    within(5000, () => importGedcom(['0 HEAD', '0 @I1@ INDI', '1 NAME A /B/', ...Array.from({ length: 50_000 }, (_, i) => `${i + 1} X y`), '0 TRLR'].join('\n')));
  });
  it('una línea de 20 MB', () => {
    within(5000, () => importGedcom(`0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n1 NOTE ${'x'.repeat(20e6)}\n0 TRLR`));
  });
  it('referencias circulares y a sí mismo', () => {
    const t = ged('0 @I1@ INDI', '1 NAME A /B/', '1 FAMC @F1@', '1 FAMS @F1@', '0 @F1@ FAM', '1 HUSB @I1@', '1 WIFE @I1@', '1 CHIL @I1@', '1 CHIL @I1@');
    within(1000, () => {
      exportGedcom(t);
      descendants(t, t.people.get('i1')!, 100);
      ancestors(t, t.people.get('i1')!, 10);
    });
  });
  it('nombres de propiedades especiales y bytes nulos', () => {
    const t = ged('0 @__proto__@ INDI', '1 NAME constructor /__proto__/', '1 __proto__ x', '0 @I2@ INDI', '1 NAME a\u0000b /c/');
    expect(t.people.size).toBe(2);
    expect(({} as Record<string, unknown>).x).toBeUndefined();
  });
});
