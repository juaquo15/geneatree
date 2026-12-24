import { readFileSync } from 'node:fs';
import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { asUser, freshDb } from './setup';

// Ejecuta el SQL de docs/SUPABASE.md (paso 6) tal como está escrito.
const OLD = '00000000-0000-0000-0000-00000000000a';
const NEW = '00000000-0000-0000-0000-00000000000b';
const TREE = '10000000-0000-0000-0000-000000000001';
const doc = readFileSync(new URL('../../docs/SUPABASE.md', import.meta.url), 'utf8');
const sql = /## 6\.[\s\S]*?```sql\n([\s\S]*?)```/.exec(doc)![1]!;
const transfer = (to: string) => sql.replaceAll('ID-DEL-ARBOL', TREE).replaceAll('CORREO-ACTUAL', 'actual@example.com').replaceAll('CORREO-NUEVO', to);

let db: PGlite;
const members = async () => (await db.query(`select user_id, role::text from public.tree_members order by user_id`)).rows;

beforeAll(async () => {
  db = await freshDb();
  await db.exec(`
    alter table auth.users add email text;
    insert into auth.users values ('${OLD}', 'actual@example.com'), ('${NEW}', 'nuevo@example.com');
    insert into public.trees (id, name) values ('${TREE}', 'P');
    insert into public.tree_members (tree_id, user_id, role) values ('${TREE}', '${OLD}', 'owner');
    insert into public.persons (tree_id, id, rin) values ('${TREE}', 'i1', 1);
  `);
}, 60_000);
afterAll(() => db.close());

it('con un correo mal escrito no cambia nada', async () => {
  await db.exec(transfer('nuevoo@example.com')).catch(() => db.exec('rollback'));
  expect(await members()).toEqual([{ user_id: OLD, role: 'owner' }]);
});

it('traspasa: el nuevo es dueño y lee el historial; el anterior queda como editor', async () => {
  await db.exec(transfer('nuevo@example.com'));
  expect(await members()).toEqual([{ user_id: OLD, role: 'editor' }, { user_id: NEW, role: 'owner' }]);
  const log = (who: string) => asUser(db, who, (q) => q('select id from public.change_log'));
  expect((await log(NEW)).length).toBeGreaterThan(0);
  expect(await log(OLD)).toEqual([]);
  expect(await asUser(db, OLD, (q) => q(`update public.persons set notes = 'x' where id = 'i1' returning id`))).toHaveLength(1);
});
