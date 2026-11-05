import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { importGedcom } from '../../src/lib/gedcom/import';
import { toRows, type Rows } from '../../src/lib/sync/toRows';

// El GEDCOM ficticio, pasado por toRows, debe entrar entero en el esquema real.

const MIGRATIONS = fileURLToPath(new URL('../../supabase/migrations/', import.meta.url));
const fixture = readFileSync(new URL('../fixtures/familia-ficticia.ged', import.meta.url), 'utf8');
const TREE = '10000000-0000-0000-0000-000000000001';

const PREAMBLE = `
  create schema auth;
  create table auth.users (id uuid primary key);
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create role anon nologin;
  create role authenticated nologin;
`;

let db: PGlite;
const data = importGedcom(fixture);
const rows = toRows(TREE, data);

async function insert(table: keyof Rows, list: Record<string, unknown>[]) {
  for (const r of list) {
    const cols = Object.keys(r);
    await db.query(
      `insert into public.${table} (${cols.join(',')}) values (${cols.map((_, i) => `$${i + 1}`).join(',')})`,
      cols.map((c) => (r[c] !== null && typeof r[c] === 'object' ? JSON.stringify(r[c]) : r[c])),
    );
  }
}

const count = async (table: string) =>
  Number(((await db.query(`select count(*) n from public.${table}`)).rows[0] as { n: string }).n);

beforeAll(async () => {
  db = new PGlite();
  await db.exec(PREAMBLE);
  for (const f of readdirSync(MIGRATIONS).filter((n) => n.endsWith('.sql')).sort()) {
    await db.exec(readFileSync(MIGRATIONS + f, 'utf8'));
  }
  await db.exec(`insert into public.trees (id, name) values ('${TREE}', 'Prueba')`);
  await insert('persons', rows.persons);
  await insert('families', rows.families);
  await insert('family_children', rows.family_children);
  await insert('events', rows.events);
  await insert('media', rows.media);
}, 60_000);

afterAll(async () => {
  await db.close();
});

describe('toRows → esquema', () => {
  it('conserva los conteos del modelo', async () => {
    expect(await count('persons')).toBe(data.people.size);
    expect(await count('families')).toBe(data.families.size);
    const events = [...data.people.values(), ...data.families.values()].reduce((n, x) => n + x.events.length, 0);
    expect(await count('events')).toBe(events);
    const children = [...data.families.values()].reduce((n, f) => n + f.childIds.length, 0);
    expect(await count('family_children')).toBe(children);
  });

  it('guarda el texto original de la fecha y su clave de orden', async () => {
    const birt = rows.events.find((e) => e.type === 'BIRT' && e.date_sort !== null)!;
    const { rows: got } = await db.query(
      `select date_text, date_sort from public.events where id = (select id from public.events where date_text = $1 limit 1)`,
      [birt.date_text],
    );
    expect(got[0]).toMatchObject({ date_text: birt.date_text, date_sort: birt.date_sort });
  });

  it('cada evento cuelga de una persona o de una familia, nunca de ambas', () => {
    for (const e of rows.events) expect((e.person_id === null) !== (e.family_id === null)).toBe(true);
  });
});
