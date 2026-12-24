import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asUser, freshDb } from './setup';

const [OWNER, EDITOR, VIEWER, STRANGER] = ['a', 'b', 'c', 'd'].map((x) => `00000000-0000-0000-0000-00000000000${x}`) as [string, string, string, string];
const T1 = '10000000-0000-0000-0000-000000000001';
const T2 = '10000000-0000-0000-0000-000000000002';
const DEAD = `${T1}/muerto.jpg`;
const LIVING = `${T1}/vivo.jpg`;
const BACKUP = `${T1}/2026-12-24.ged.gz`;

let db: PGlite;
beforeAll(async () => {
  db = await freshDb();
  await db.exec(`
    insert into auth.users (id) values ('${OWNER}'), ('${EDITOR}'), ('${VIEWER}'), ('${STRANGER}');
    insert into public.trees (id, name) values ('${T1}', 'Familia'), ('${T2}', 'Ajeno');
    insert into public.tree_members (tree_id, user_id, role) values
      ('${T1}', '${OWNER}', 'owner'), ('${T1}', '${EDITOR}', 'editor'), ('${T1}', '${VIEWER}', 'viewer'), ('${T2}', '${STRANGER}', 'owner');
    insert into public.persons (tree_id, id, rin) values ('${T1}', 'muerto', 1), ('${T1}', 'vivo', 2);
    insert into public.events (tree_id, person_id, type, date_sort) values ('${T1}', 'muerto', 'DEAT', 17600000), ('${T1}', 'vivo', 'BIRT', 19900000);
    insert into public.media (tree_id, person_id, file, storage_path) values ('${T1}', 'muerto', 'a.jpg', '${DEAD}'), ('${T1}', 'vivo', 'b.jpg', '${LIVING}');
    insert into storage.objects (bucket_id, name) values ('fotos', '${DEAD}'), ('fotos', '${LIVING}'), ('respaldos', '${BACKUP}'), ('fotos', 'suelto.jpg');
  `);
}, 60_000);
afterAll(() => db.close());

const names = (uid: string | null, role?: 'anon') =>
  asUser(db, uid, async (q) => (await q('select name from storage.objects order by name')).map((r) => r.name), role);
const add = (uid: string, bucket: string, name: string) =>
  asUser(db, uid, (q) => q('insert into storage.objects (bucket_id, name) values ($1, $2) returning name', [bucket, name]));

describe('S-11 fotos y respaldos privados', () => {
  it('los buckets no son públicos', async () => {
    expect((await db.query('select id from storage.buckets where public')).rows).toEqual([]);
  });
  it('el dueño ve todo lo de su árbol; el editor, las fotos pero no los respaldos', async () => {
    expect(await names(OWNER)).toEqual([BACKUP, DEAD, LIVING].sort());
    expect(await names(EDITOR)).toEqual([DEAD, LIVING].sort());
  });
  it('un lector no ve fotos de personas vivas ni respaldos', async () => {
    expect(await names(VIEWER)).toEqual([DEAD]);
  });
  it('otro usuario y el anónimo no ven nada', async () => {
    expect(await names(STRANGER)).toEqual([]);
    expect(await names(null, 'anon')).toEqual([]);
  });
  it('solo se escribe en el árbol propio y según el rol', async () => {
    expect(await add(EDITOR, 'fotos', `${T1}/nueva.jpg`)).toHaveLength(1);
    expect(await add(OWNER, 'respaldos', `${T1}/x.ged.gz`)).toHaveLength(1);
    await expect(add(EDITOR, 'respaldos', `${T1}/x.ged.gz`)).rejects.toThrow(/row-level security/);
    await expect(add(VIEWER, 'fotos', `${T1}/x.jpg`)).rejects.toThrow(/row-level security/);
    await expect(add(STRANGER, 'fotos', `${T1}/x.jpg`)).rejects.toThrow(/row-level security/);
    await expect(add(OWNER, 'fotos', 'sin-arbol.jpg')).rejects.toThrow(/row-level security/);
  });
});

it('entregar el árbol: hay un solo dueño, y la transferencia de docs/SUPABASE.md funciona', async () => {
  const add = `insert into public.tree_members (tree_id, user_id, role) values ('${T1}', '${STRANGER}', 'owner')`;
  await expect(db.exec(add)).rejects.toThrow(/one_owner/);
  await db.exec(`begin; update public.tree_members set role = 'editor' where tree_id = '${T1}' and user_id = '${OWNER}'; ${add}; commit;`);
  expect(await names(STRANGER)).toContain(BACKUP);
  expect(await names(OWNER)).not.toContain(BACKUP);
});
