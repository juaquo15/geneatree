// GEDCOM → Supabase. Uso:
//   npx tsx --env-file=.env.local scripts/migrate.ts ruta/al/archivo.ged
//
// Entra con el correo y la contraseña del dueño (la clave service_role no se usa),
// así que todo pasa por RLS. Se puede repetir: personas y familias se actualizan por
// su id estable (_UID); eventos, medios y vínculos de hijos se reemplazan por completo.
// Las personas y familias que ya no están en el GEDCOM no se borran. Borrar e insertar
// eventos, medios e hijos no es atómico: si falla a medias, se vuelve a ejecutar.
// El árbol (tabla `trees` + fila de dueño en `tree_members`) debe existir ya.

import { readFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import { importGedcom } from '../src/lib/gedcom/import';
import { toRows } from '../src/lib/sync/toRows';

const need = (name: string): string => {
  const v = process.env[name];
  if (!v) throw new Error(`Falta ${name} (ver .env.example)`);
  return v;
};

const file = process.argv[2];
if (!file) throw new Error('Uso: migrate.ts archivo.ged');

const supabase = createClient(need('SUPABASE_URL'), need('SUPABASE_PUBLISHABLE_KEY'), {
  auth: { persistSession: false },
});
const treeId = need('TREE_ID');
const BATCH = 500;

const ok = <R extends { data: unknown; error: { message: string } | null }>(label: string, res: R): R['data'] => {
  if (res.error) throw new Error(`${label}: ${res.error.message}`);
  return res.data;
};

async function send(table: string, rows: Record<string, unknown>[], upsertOn?: string) {
  for (let i = 0; i < rows.length; i += BATCH) {
    const chunk = rows.slice(i, i + BATCH);
    const q = supabase.from(table);
    ok(table, await (upsertOn ? q.upsert(chunk, { onConflict: upsertOn }) : q.insert(chunk)));
    process.stdout.write(`\r${table}: ${Math.min(i + BATCH, rows.length)}/${rows.length}   `);
  }
  process.stdout.write(rows.length ? '\n' : `${table}: 0\n`);
}

const data = importGedcom(readFileSync(file, 'utf8'));
const rows = toRows(treeId, data);
console.log(
  `Leído: ${rows.persons.length} personas, ${rows.families.length} familias, ` +
    `${rows.events.length} eventos, ${data.warnings.length} avisos`,
);

ok('login', await supabase.auth.signInWithPassword({ email: need('MIGRATE_EMAIL'), password: need('MIGRATE_PASSWORD') }));

const tree = ok('árbol', await supabase.from('trees').select('id,name').eq('id', treeId).maybeSingle());
if (!tree) throw new Error(`No veo el árbol ${treeId}: ¿existe y soy su dueño?`);
console.log(`Árbol: ${tree.name}`);

await send('persons', rows.persons, 'tree_id,id');
await send('families', rows.families, 'tree_id,id');
for (const t of ['family_children', 'events', 'media']) {
  ok(`borrar ${t}`, await supabase.from(t).delete().eq('tree_id', treeId));
}
await send('family_children', rows.family_children);
await send('events', rows.events);
await send('media', rows.media);

ok('refresh_living', await supabase.rpc('refresh_living', { p_tree: treeId }));

const count = async (t: string) =>
  ((await supabase.from(t).select('*', { count: 'exact', head: true }).eq('tree_id', treeId)).count ?? -1);
console.log(
  `En Supabase: ${await count('persons')} personas, ${await count('families')} familias, ` +
    `${await count('events')} eventos, ${await count('family_children')} hijos, ${await count('media')} medios`,
);
