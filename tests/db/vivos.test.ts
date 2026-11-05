import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asUser, freshDb, type Q } from './setup';

const OWNER = '00000000-0000-0000-0000-00000000000a';
const EDITOR = '00000000-0000-0000-0000-00000000000b';
const VIEWER = '00000000-0000-0000-0000-00000000000c';
const T1 = '10000000-0000-0000-0000-000000000001';
const BIG = '10000000-0000-0000-0000-000000000002';

const Y = new Date().getFullYear();
const sort = (yearsAgo: number) => (Y - yearsAgo) * 10000;

type Ev = [type: string, yearsAgo: number | null];

const CASES: { id: string; events: Ev[]; living: boolean }[] = [
  { id: 'nacido-hace-100', events: [['BIRT', 100]], living: true },
  { id: 'nacido-hace-109', events: [['BIRT', 109]], living: true },
  { id: 'nacido-hace-110', events: [['BIRT', 110]], living: false },
  { id: 'nacido-hace-120', events: [['BIRT', 120]], living: false },
  { id: 'bautizo-hace-100', events: [['CHR', 100]], living: true },
  { id: 'nacimiento-manda-sobre-bautizo', events: [['BIRT', 100], ['CHR', 120]], living: true },
  { id: 'nacimiento-sin-fecha-y-bautizo', events: [['BIRT', null], ['CHR', 100]], living: true },
  { id: 'defuncion-sin-fecha', events: [['BIRT', 100], ['DEAT', null]], living: false },
  { id: 'defuncion-con-fecha', events: [['BIRT', 100], ['DEAT', 10]], living: false },
  { id: 'solo-entierro', events: [['BURI', null]], living: false },
  { id: 'sin-fechas', events: [], living: false },
  { id: 'nacimiento-sin-fecha', events: [['BIRT', null]], living: false },
  { id: 'padre-sin-fechas', events: [], living: false },
  { id: 'hijo-reciente', events: [['BIRT', 20]], living: true },
  { id: 'hijo-de-vivo-sin-fechas', events: [], living: false },
];

const EXPECTED = Object.fromEntries(CASES.map((c) => [c.id, c.living]));

const SEED = `
  insert into auth.users (id) values ('${OWNER}'), ('${EDITOR}'), ('${VIEWER}');
  insert into public.trees (id, name) values ('${T1}', 'Familia'), ('${BIG}', 'Grande');
  insert into public.tree_members (tree_id, user_id, role) values
    ('${T1}', '${OWNER}', 'owner'), ('${T1}', '${EDITOR}', 'editor'), ('${T1}', '${VIEWER}', 'viewer'),
    ('${BIG}', '${OWNER}', 'owner');
  insert into public.persons (tree_id, id, rin, given_names) values
    ${CASES.map((c, i) => `('${T1}', '${c.id}', ${i + 1}, 'Nombre ${c.id}')`).join(',\n    ')};
  insert into public.events (tree_id, person_id, type, date_text, date_sort) values
    ${CASES.flatMap((c) => c.events.map(([type, ago]) => `('${T1}', '${c.id}', '${type}', '${ago === null ? '' : Y - ago}', ${ago === null ? 'null' : sort(ago)})`)).join(',\n    ')};
  insert into public.families (tree_id, id, mrin, husband_id) values
    ('${T1}', 'f-padre', 1, 'padre-sin-fechas'),
    ('${T1}', 'f-vivo', 2, 'nacido-hace-100');
  insert into public.family_children (tree_id, family_id, person_id) values
    ('${T1}', 'f-padre', 'hijo-reciente'),
    ('${T1}', 'f-vivo', 'hijo-de-vivo-sin-fechas');
`;

let db: PGlite;

const as = <T>(uid: string, fn: (q: Q) => Promise<T>) => asUser(db, uid, fn);

async function livingMap(q: (sql: string) => Promise<Record<string, unknown>[]>, tree = T1) {
  const rows = await q(`select id, is_living from public.persons where tree_id = '${tree}'`);
  return Object.fromEntries(rows.map((r) => [r.id as string, r.is_living as boolean]));
}

const superQ = async (sql: string) => (await db.query(sql)).rows as Record<string, unknown>[];

const isLiving = async (q: Q, id: string) =>
  (await q(`select is_living from public.persons where tree_id = '${T1}' and id = '${id}'`))[0]!.is_living;

beforeAll(async () => {
  db = await freshDb();
  await db.exec(SEED);
}, 60_000);

afterAll(async () => {
  await db.close();
});

describe('regla de vivos', () => {
  it('los eventos dejan a cada persona según la regla, sin esperar a refresh_living', async () => {
    expect(await livingMap(superQ)).toEqual(EXPECTED);
  });

  it('refresh_living llega al mismo resultado desde cualquier estado', async () => {
    await as(OWNER, async (q) => {
      await q(`set local role postgres`);
      await q(`update public.persons set is_living = not is_living where tree_id = '${T1}'`);
      await q(`set local role authenticated`);
      await q(`select public.refresh_living('${T1}')`);
      expect(await livingMap(q)).toEqual(EXPECTED);
    });
  });

  it('un lector ve sin enmascarar a quien no tiene fechas', async () => {
    await as(VIEWER, async (q) => {
      const rows = await q(`select id, masked, given_names from public.persons_visible where id in ('sin-fechas', 'padre-sin-fechas', 'nacido-hace-100') order by id`);
      expect(rows).toEqual([
        { id: 'nacido-hace-100', masked: true, given_names: 'Persona viva' },
        { id: 'padre-sin-fechas', masked: false, given_names: 'Nombre padre-sin-fechas' },
        { id: 'sin-fechas', masked: false, given_names: 'Nombre sin-fechas' },
      ]);
    });
  });

  it('un lector no averigua por RPC quién vive según sus fechas', async () => {
    const rows = await as(VIEWER, (q) => q(`select public.living_by_dates('${T1}', 'nacido-hace-100') as v`));
    expect(rows).toEqual([{ v: false }]);
  });

  it('una persona nueva de un editor, sin fechas, no queda viva aunque lo pida', async () => {
    await as(EDITOR, async (q) => {
      await q(`insert into public.persons (tree_id, id, rin, is_living) values ('${T1}', 'nueva', 900, true)`);
      expect(await isLiving(q, 'nueva')).toBe(false);
    });
  });

  it('una persona nueva de un editor pasa a viva al registrar un nacimiento reciente', async () => {
    await as(EDITOR, async (q) => {
      await q(`insert into public.persons (tree_id, id, rin) values ('${T1}', 'nueva', 900)`);
      await q(`insert into public.events (tree_id, person_id, type, date_sort) values ('${T1}', 'nueva', 'BIRT', ${sort(5)})`);
      expect(await isLiving(q, 'nueva')).toBe(true);
    });
  });

  it('el override del dueño manda sobre las fechas, en los dos sentidos', async () => {
    await as(OWNER, async (q) => {
      await q(`update public.persons set living_override = true where id = 'nacido-hace-120'`);
      await q(`update public.persons set living_override = false where id = 'nacido-hace-100'`);
      expect(await isLiving(q, 'nacido-hace-120')).toBe(true);
      expect(await isLiving(q, 'nacido-hace-100')).toBe(false);
      await q(`select public.refresh_living('${T1}')`);
      expect(await isLiving(q, 'nacido-hace-120')).toBe(true);
      expect(await isLiving(q, 'nacido-hace-100')).toBe(false);
    });
  });

  it('quitar el override recalcula por fechas', async () => {
    await as(OWNER, async (q) => {
      await q(`update public.persons set living_override = true where id = 'sin-fechas'`);
      await q(`update public.persons set living_override = false where id = 'nacido-hace-100'`);
      await q(`update public.persons set living_override = null where id in ('sin-fechas', 'nacido-hace-100')`);
      expect(await isLiving(q, 'sin-fechas')).toBe(false);
      expect(await isLiving(q, 'nacido-hace-100')).toBe(true);
    });
  });

  it('con override, registrar una defunción no lo pisa', async () => {
    await as(OWNER, async (q) => {
      await q(`update public.persons set living_override = true where id = 'nacido-hace-100'`);
      await q(`insert into public.events (tree_id, person_id, type) values ('${T1}', 'nacido-hace-100', 'DEAT')`);
      expect(await isLiving(q, 'nacido-hace-100')).toBe(true);
    });
  });
});

describe('refresh_living con un árbol grande', () => {
  const N = 30_000;
  // i % 3 = 0: sin eventos; 1: nacido en 1900 + i % 130; 2: nacido en 2000 y fallecido.
  const expectedLiving = Array.from({ length: N }, (_, k) => k + 1).filter(
    (i) => i % 3 === 1 && 1900 + (i % 130) > Y - 110,
  ).length;

  beforeAll(async () => {
    await db.exec(`
      set session_replication_role = replica;
      insert into public.persons (tree_id, id, rin, is_living)
        select '${BIG}', 'p' || i, i, i % 2 = 0 from generate_series(1, ${N}) i;
      insert into public.events (tree_id, person_id, type, date_sort)
        select '${BIG}'::uuid, 'p' || i, 'BIRT', (1900 + i % 130) * 10000 from generate_series(1, ${N}) i where i % 3 = 1
        union all
        select '${BIG}', 'p' || i, 'BIRT', 20000000 from generate_series(1, ${N}) i where i % 3 = 2
        union all
        select '${BIG}', 'p' || i, 'DEAT', null from generate_series(1, ${N}) i where i % 3 = 2;
      insert into public.families (tree_id, id, mrin, husband_id, wife_id)
        select '${BIG}', 'f' || i, i, 'p' || (3 * i - 1), 'p' || (3 * i - 2) from generate_series(1, ${N / 3}) i;
      insert into public.family_children (tree_id, family_id, person_id)
        select '${BIG}', 'f' || i, 'p' || (3 * i) from generate_series(1, ${N / 3 - 1}) i;
      set session_replication_role = origin;
    `);
  }, 120_000);

  it(`recalcula ${N} personas en pocos segundos`, async () => {
    const ms = await as(OWNER, async (q) => {
      const t0 = performance.now();
      await q(`select public.refresh_living('${BIG}')`);
      const elapsed = performance.now() - t0;
      const [row] = await q(`select count(*) filter (where is_living)::int as n from public.persons where tree_id = '${BIG}'`);
      expect(row!.n).toBe(expectedLiving);
      return elapsed;
    });
    console.log(`refresh_living sobre ${N} personas: ${Math.round(ms)} ms`);
    expect(ms).toBeLessThan(4_000);
  }, 120_000);
});
