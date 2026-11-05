import { readFileSync } from 'node:fs';
import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { importGedcom } from '../../src/lib/gedcom/import';
import { applyPlan, countPlan, planSync, TABLES, type Plan, type Sink } from '../../src/lib/sync/plan';
import { toRows, type Rows } from '../../src/lib/sync/toRows';
import { freshDb, type Q } from './setup';

// Reimportar contra el esquema real, como el dueño (rol `authenticated`, con RLS y triggers).

const OWNER = '00000000-0000-0000-0000-00000000000a';
const TREE = '10000000-0000-0000-0000-000000000001';
const fixture = readFileSync(new URL('../fixtures/familia-ficticia.ged', import.meta.url), 'utf8');
const withoutPedro = fixture.replace(/0 @I3@ INDI[\s\S]*?(?=0 @I4@)/, '').replace(/1 CHIL @I3@\r?\n/, '');
const PEDRO = [...importGedcom(fixture).people.values()].find((p) => p.givenNames === 'Pedro')!.id;

let db: PGlite;

const param = (v: unknown) => (v !== null && typeof v === 'object' ? JSON.stringify(v) : v);
const where = (key: Record<string, unknown>, from: number) =>
  Object.keys(key).map((c, i) => `${c} = $${from + i}`).join(' and ');

function sqlSink(q: Q): Sink {
  const values = (rows: Record<string, unknown>[], cols: string[]) =>
    rows.map((_, r) => `(${cols.map((_, c) => `$${r * cols.length + c + 1}`).join(',')})`).join(',');
  const params = (rows: Record<string, unknown>[], cols: string[]) => rows.flatMap((r) => cols.map((c) => param(r[c])));
  return {
    async insert(table, rows) {
      const cols = Object.keys(rows[0]!);
      await q(`insert into public.${table} (${cols}) values ${values(rows, cols)}`, params(rows, cols));
    },
    async upsert(table, rows, conflict) {
      const cols = Object.keys(rows[0]!);
      const set = cols.filter((c) => !conflict.includes(c)).map((c) => `${c} = excluded.${c}`);
      await q(
        `insert into public.${table} (${cols}) values ${values(rows, cols)} on conflict (${conflict}) do update set ${set}`,
        params(rows, cols),
      );
    },
    async patch(table, keys, set) {
      const cols = Object.keys(set);
      for (const key of keys) {
        await q(
          `update public.${table} set ${cols.map((c, i) => `${c} = $${i + 1}`)} where ${where(key, cols.length + 1)}`,
          [...cols.map((c) => param(set[c])), ...Object.values(key)],
        );
      }
    },
    async remove(table, keys) {
      for (const key of keys) await q(`delete from public.${table} where ${where(key, 1)}`, Object.values(key));
    },
  };
}

/** Como el dueño, en una transacción que se confirma. */
const asOwner = <T>(fn: (q: Q) => Promise<T>): Promise<T> =>
  db.transaction(async (tx) => {
    await tx.exec('set local role authenticated');
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [OWNER]);
    return fn(async (sql, params) => (await tx.query(sql, params)).rows as Record<string, unknown>[]);
  });

const read = async (q: Q): Promise<Rows> => {
  const out = {} as Rows;
  for (const t of TABLES) out[t] = await q(`select * from public.${t} where tree_id = $1`, [TREE]);
  return out;
};

// Cada llamada en su propia transacción, como cada pedido a PostgREST.
const ownerSink: Sink = {
  insert: (...a) => asOwner((q) => sqlSink(q).insert(...a)),
  upsert: (...a) => asOwner((q) => sqlSink(q).upsert(...a)),
  patch: (...a) => asOwner((q) => sqlSink(q).patch(...a)),
  remove: (...a) => asOwner((q) => sqlSink(q).remove(...a)),
};

async function sync(ged: string, sink: Sink = ownerSink): Promise<Plan> {
  const plan = planSync(await asOwner(read), toRows(TREE, importGedcom(ged)));
  await applyPlan(plan, sink, new Date().toISOString());
  await asOwner((q) => q('select public.refresh_living($1)', [TREE]));
  return plan;
}

const one = async (sql: string, params: unknown[] = []) => (await db.query(sql, params)).rows[0] as Record<string, unknown>;
const logCount = async () => Number((await one('select count(*)::int n from public.change_log')).n);

beforeAll(async () => {
  db = await freshDb();
  await db.exec(`
    insert into auth.users (id) values ('${OWNER}');
    insert into public.trees (id, name) values ('${TREE}', 'Prueba');
    insert into public.tree_members (tree_id, user_id, role) values ('${TREE}', '${OWNER}', 'owner');
  `);
}, 60_000);

afterAll(async () => {
  await db.close();
});

describe('reimportar un GEDCOM', () => {
  it('la primera vez inserta todo', async () => {
    const plan = await sync(fixture);
    expect(countPlan(plan)).toBeGreaterThan(0);
    expect((await one('select count(*)::int n from public.persons')).n).toBe(5);
    expect((await one('select count(*)::int n from public.family_children')).n).toBe(2);
  });

  it('la segunda vez no escribe nada ni agrega filas a change_log', async () => {
    const before = await logCount();
    expect(countPlan(await sync(fixture))).toBe(0);
    expect(await logCount()).toBe(before);
  });

  it('un medio que cambia de título conserva su storage_path', async () => {
    await db.query(`update public.media set storage_path = 'arbol/foto.jpg'`);
    const plan = await sync(fixture.replace('2 TITL Foto', '2 TITL Retrato'));
    expect(countPlan(plan)).toBe(1);
    expect(await one('select title, storage_path from public.media')).toEqual({ title: 'Retrato', storage_path: 'arbol/foto.jpg' });
    await sync(fixture);
  });

  it('una persona que ya no está queda retirada con deleted_at y conserva sus eventos', async () => {
    await sync(withoutPedro);
    const pedro = await one('select deleted_at from public.persons where id = $1', [PEDRO]);
    expect(pedro.deleted_at).not.toBeNull();
    expect((await one('select count(*)::int n from public.events where person_id = $1', [PEDRO])).n).toBe(1);
    const before = await logCount();
    expect(countPlan(await sync(withoutPedro))).toBe(0);
    expect(await logCount()).toBe(before);
  });

  it('una persona que reaparece se reactiva', async () => {
    const plan = await sync(fixture);
    expect(plan.persons.update.map((p) => p.id)).toEqual([PEDRO]);
    expect((await one('select deleted_at from public.persons where id = $1', [PEDRO])).deleted_at).toBeNull();
  });

  it('si una ejecución falla a medias, la siguiente converge', async () => {
    await asOwner((q) => q('delete from public.persons where tree_id = $1', [TREE]));
    let calls = 0;
    const cut = () => {
      if (++calls > 3) throw new Error('corte');
    };
    const flaky: Sink = {
      insert: async (...a) => (cut(), ownerSink.insert(...a)),
      upsert: async (...a) => (cut(), ownerSink.upsert(...a)),
      patch: async (...a) => (cut(), ownerSink.patch(...a)),
      remove: async (...a) => (cut(), ownerSink.remove(...a)),
    };
    await expect(sync(fixture, flaky)).rejects.toThrow('corte');
    await sync(fixture);
    expect(countPlan(await sync(fixture))).toBe(0);
    const want = toRows(TREE, importGedcom(fixture));
    expect((await one('select count(*)::int n from public.persons')).n).toBe(want.persons.length);
    expect((await one('select count(*)::int n from public.events')).n).toBe(want.events.length);
  });
});
