import { describe, expect, it } from 'vitest';
import { countPlan, planSync } from '../src/lib/sync/plan';
import type { Rows } from '../src/lib/sync/toRows';

const T = 't1';

const person = (id: string, rin: number, given = id) => ({
  tree_id: T, id, rin, sex: 'U', given_names: given, surname: '', surname2: '', suffix: '', title: '',
  nickname: '', alt_names: [], notes: '', extra: null,
});
const family = (id: string, mrin: number, husband_id: string | null = null) => ({
  tree_id: T, id, mrin, husband_id, wife_id: null, notes: '', extra: null,
});
const child = (family_id: string, person_id: string, position = 0) => ({
  tree_id: T, family_id, person_id, position, pedigree: null, is_primary: null,
});
const event = (owner: { person_id?: string; family_id?: string }, position: number, place = '') => ({
  tree_id: T, person_id: owner.person_id ?? null, family_id: owner.family_id ?? null, position,
  type: 'BIRT', date_text: '1 ENE 1900', date_parsed: { text: '1 ENE 1900', sort: 19000101, kind: 'exact' },
  date_sort: 19000101, place, cause: '', note: '', extra: null,
});
const media = (person_id: string, file: string, title = '') => ({
  tree_id: T, person_id, file, title, format: null, note: '', is_primary: false,
});

const rows = (r: Partial<Rows> = {}): Rows => ({
  persons: [], families: [], family_children: [], events: [], media: [], ...r,
});

// Lo que devuelve la base: las columnas propias además de las que toRows llena.
const stored = (desired: Rows): Rows => {
  let n = 0;
  const uuid = () => `00000000-0000-0000-0000-${String(++n).padStart(12, '0')}`;
  return {
    persons: desired.persons.map((p) => ({ ...p, deleted_at: null, is_living: false, updated_at: '2026-01-01T00:00:00+00:00' })),
    families: desired.families.map((f) => ({ ...f, deleted_at: null, updated_at: '2026-01-01T00:00:00+00:00' })),
    family_children: desired.family_children.map((c) => ({ ...c })),
    events: desired.events.map((e) => ({ ...e, id: uuid() })),
    media: desired.media.map((m) => ({ ...m, id: uuid(), storage_path: null })),
  };
};

const base = rows({
  persons: [person('a', 1), person('b', 2), person('c', 3)],
  families: [family('f', 1, 'a')],
  family_children: [child('f', 'b'), child('f', 'c', 1)],
  events: [event({ person_id: 'a' }, 0), event({ person_id: 'a' }, 1), event({ family_id: 'f' }, 0)],
  media: [media('a', 'foto.jpg')],
});

describe('planSync', () => {
  it('no cambia nada si la base ya coincide', () => {
    expect(countPlan(planSync(stored(base), base))).toBe(0);
  });

  it('una base vacía recibe todo como inserción', () => {
    const plan = planSync(rows(), base);
    expect(plan.persons.insert).toHaveLength(3);
    expect(plan.families.insert).toHaveLength(1);
    expect(plan.family_children.insert).toHaveLength(2);
    expect(plan.events.insert).toHaveLength(3);
    expect(plan.media.insert).toHaveLength(1);
    expect(countPlan(plan)).toBe(10);
  });

  it('jsonb con otro orden de claves no es un cambio', () => {
    const db = stored(base);
    db.events[0]!.date_parsed = { kind: 'exact', sort: 19000101, text: '1 ENE 1900' };
    expect(countPlan(planSync(db, base))).toBe(0);
  });

  it('actualiza solo la persona que cambió y reactiva su deleted_at', () => {
    const db = stored(base);
    db.persons[1]!.deleted_at = '2026-02-01T00:00:00+00:00';
    const desired = rows({ ...base, persons: [person('a', 1, 'Ana'), person('b', 2), person('c', 3)] });
    const plan = planSync(db, desired);
    expect(plan.persons.update).toEqual([
      { ...person('a', 1, 'Ana'), deleted_at: null },
      { ...person('b', 2), deleted_at: null },
    ]);
    expect(countPlan(plan)).toBe(2);
  });

  it('retira con soft delete a la persona y la familia ausentes, sin tocar lo que cuelga de ellas', () => {
    const desired = rows({
      persons: [person('a', 1), person('b', 2)],
      families: [],
      family_children: [],
      events: [event({ person_id: 'a' }, 0), event({ person_id: 'a' }, 1)],
      media: [media('a', 'foto.jpg')],
    });
    const plan = planSync(stored(base), desired);
    expect(plan.persons.delete).toEqual([{ tree_id: T, id: 'c' }]);
    expect(plan.families.delete).toEqual([{ tree_id: T, id: 'f' }]);
    expect(plan.family_children.delete).toEqual([]);
    expect(plan.events.delete).toEqual([]);
    expect(countPlan(plan)).toBe(2);
  });

  it('una persona ya retirada y todavía ausente no genera cambios', () => {
    const db = stored(base);
    db.persons[2]!.deleted_at = '2026-02-01T00:00:00+00:00';
    const desired = rows({ ...base, persons: [person('a', 1), person('b', 2)], family_children: [child('f', 'b')] });
    expect(countPlan(planSync(db, desired))).toBe(0);
  });

  it('borra vínculos, eventos y medios que ya no están entre dueños vigentes', () => {
    const db = stored(base);
    const desired = rows({
      ...base,
      family_children: [child('f', 'b')],
      events: [event({ person_id: 'a' }, 0), event({ family_id: 'f' }, 0)],
      media: [],
    });
    const plan = planSync(db, desired);
    expect(plan.family_children.delete).toEqual([{ tree_id: T, family_id: 'f', person_id: 'c' }]);
    expect(plan.events.delete).toEqual([{ id: db.events[1]!.id }]);
    expect(plan.media.delete).toEqual([{ id: db.media[0]!.id }]);
    expect(countPlan(plan)).toBe(3);
  });

  it('actualiza un evento por (dueño, posición) conservando su id', () => {
    const db = stored(base);
    const desired = rows({ ...base, events: [event({ person_id: 'a' }, 0, 'Lima'), ...base.events.slice(1)] });
    const plan = planSync(db, desired);
    expect(plan.events.update).toEqual([{ ...event({ person_id: 'a' }, 0, 'Lima'), id: db.events[0]!.id }]);
    expect(countPlan(plan)).toBe(1);
  });

  it('borra eventos duplicados por (dueño, posición) que dejó una ejecución anterior', () => {
    const db = stored(base);
    db.events.push({ ...base.events[0]!, id: 'dup' });
    const plan = planSync(db, base);
    expect(plan.events.delete).toEqual([{ id: 'dup' }]);
    expect(countPlan(plan)).toBe(1);
  });

  it('un medio cambiado se actualiza por (persona, archivo) sin enviar storage_path', () => {
    const db = stored(base);
    db.media[0]!.storage_path = 'arbol/a/foto.jpg';
    const desired = rows({ ...base, media: [media('a', 'foto.jpg', 'Retrato')] });
    const plan = planSync(db, desired);
    expect(plan.media.update).toEqual([{ ...media('a', 'foto.jpg', 'Retrato'), id: db.media[0]!.id }]);
    expect(plan.media.update[0]).not.toHaveProperty('storage_path');
    expect(countPlan(plan)).toBe(1);
  });

  it('cambia la posición de un hijo sin borrar ni reinsertar el vínculo', () => {
    const desired = rows({ ...base, family_children: [child('f', 'c'), child('f', 'b', 1)] });
    const plan = planSync(stored(base), desired);
    expect(plan.family_children.update).toEqual([child('f', 'c'), child('f', 'b', 1)]);
    expect(countPlan(plan)).toBe(2);
  });

  it('aparca el RIN de un retirado cuando una persona nueva lo reclama', () => {
    const desired = rows({ ...base, persons: [person('a', 1), person('b', 2), person('d', 3)], family_children: [child('f', 'b')] });
    const plan = planSync(stored(base), desired);
    expect(plan.persons.park).toEqual([{ tree_id: T, id: 'c', rin: -1 }]);
    expect(plan.persons.insert).toEqual([{ ...person('d', 3), deleted_at: null }]);
    expect(plan.persons.delete).toEqual([{ tree_id: T, id: 'c' }]);
  });

  it('aparca ambos RIN cuando dos personas los intercambian', () => {
    const desired = rows({ ...base, persons: [person('a', 1), person('b', 3), person('c', 2)] });
    const plan = planSync(stored(base), desired);
    expect(plan.persons.park.map((r) => r.id).sort()).toEqual(['b', 'c']);
    expect(new Set(plan.persons.park.map((r) => r.rin)).size).toBe(2);
    expect(plan.persons.update.map((r) => [r.id, r.rin])).toEqual([['b', 3], ['c', 2]]);
  });

  it('aplicar el plan lleva a un estado que ya no tiene cambios', () => {
    const desired = rows({
      persons: [person('a', 1, 'Ana'), person('d', 4)],
      families: [family('f', 1, 'd')],
      family_children: [child('f', 'a')],
      events: [event({ person_id: 'd' }, 0)],
      media: [media('a', 'otra.jpg')],
    });
    const db = stored(base);
    const plan = planSync(db, desired);
    const after = stored(desired);
    for (const p of db.persons) {
      if (plan.persons.delete.some((k) => k.id === p.id)) after.persons.push({ ...p, deleted_at: '2026-03-01' });
    }
    expect(countPlan(planSync(after, desired))).toBe(0);
  });
});

it('dos fotos con el mismo archivo se emparejan por posición, no por su uuid', () => {
  const none = { persons: [], families: [], family_children: [], events: [] };
  const photo = (position: number, title: string, id?: string) => ({ tree_id: 't', person_id: 'p', file: 'a.jpg', position, title, ...(id && { id }) });
  const base = { ...none, media: [photo(1, 'dos', 'aaa'), photo(0, 'uno', 'bbb')] } as unknown as Rows;
  const want = { ...none, media: [photo(0, 'uno'), photo(1, 'dos')] } as unknown as Rows;
  expect(countPlan(planSync(base, want, { persons: new Set(['p']), families: new Set() }))).toBe(0);
});
