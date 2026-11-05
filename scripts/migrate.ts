// GEDCOM → Supabase. Uso:
//   npx tsx --env-file=.env.local scripts/migrate.ts ruta/al/archivo.ged [--dry]
//
// Entra con el correo y la contraseña del dueño (la clave service_role no se usa),
// así que todo pasa por RLS. Lee lo que ya hay en el árbol, lo compara con el GEDCOM
// (src/lib/sync/plan.ts) y escribe solo las diferencias: repetirlo sin cambios no
// escribe nada. Las personas y familias que ya no están en el GEDCOM se retiran con
// deleted_at (con sus eventos, medios e hijos intactos) y vuelven si reaparecen.
// media.storage_path y living_override no se tocan. No es una sola transacción:
// si se corta a medias, volver a ejecutarlo termina el trabajo.
// --dry (o --dry-run) solo muestra cuántos cambios haría.
// El árbol (tabla `trees` + fila de dueño en `tree_members`) debe existir ya.

import { readFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import { importGedcom } from '../src/lib/gedcom/import';
import { applyPlan, conflictColumns, countPlan, planSync, TABLES, type Row, type Sink, type Table } from '../src/lib/sync/plan';
import { toRows, type Rows } from '../src/lib/sync/toRows';

const need = (name: string): string => {
  const v = process.env[name];
  if (!v) throw new Error(`Falta ${name} (ver .env.example)`);
  return v;
};

const args = process.argv.slice(2);
const dry = args.some((a) => a === '--dry' || a === '--dry-run');
const file = args.find((a) => !a.startsWith('--'));
if (!file) throw new Error('Uso: migrate.ts archivo.ged [--dry]');

const supabase = createClient(need('SUPABASE_URL'), need('SUPABASE_PUBLISHABLE_KEY'), {
  auth: { persistSession: false },
});
const treeId = need('TREE_ID');
const PAGE = 1000;

const ok = <R extends { data: unknown; error: { message: string } | null }>(label: string, res: R): R['data'] => {
  if (res.error) throw new Error(`${label}: ${res.error.message}`);
  return res.data;
};

// Hasta una página vacía: el servidor puede devolver menos filas que PAGE por pedido.
async function readAll(table: Table): Promise<Row[]> {
  const out: Row[] = [];
  for (;;) {
    let q = supabase.from(table).select('*').eq('tree_id', treeId);
    for (const c of conflictColumns(table)) q = q.order(c);
    const page = ok(table, await q.range(out.length, out.length + PAGE - 1)) as Row[];
    if (!page.length) return out;
    out.push(...page);
    process.stdout.write(`\rLeyendo ${table}: ${out.length}   `);
  }
}

/** Agrupa las claves por todas sus columnas menos la última, que va en un `in`. */
function byPrefix(keys: Row[]): { prefix: [string, unknown][]; col: string; values: unknown[] }[] {
  const groups = new Map<string, { prefix: [string, unknown][]; col: string; values: unknown[] }>();
  for (const key of keys) {
    const entries = Object.entries(key);
    const [col, value] = entries.pop()!;
    const id = JSON.stringify(entries);
    const g = groups.get(id) ?? { prefix: entries, col, values: [] };
    g.values.push(value);
    groups.set(id, g);
  }
  return [...groups.values()];
}

let written = 0;
let total = 0;
const progress = (n: number) => process.stdout.write(`\rEscribiendo: ${(written += n)}/${total}   `);

const sink: Sink = {
  async insert(table, rows) {
    ok(table, await supabase.from(table).insert(rows));
    progress(rows.length);
  },
  async upsert(table, rows, conflict) {
    ok(table, await supabase.from(table).upsert(rows, { onConflict: conflict.join(',') }));
    progress(rows.length);
  },
  async patch(table, keys, set) {
    for (const { prefix, col, values } of byPrefix(keys)) {
      let q = supabase.from(table).update(set);
      for (const [c, v] of prefix) q = q.eq(c, v as string);
      ok(table, await q.in(col, values as string[]));
    }
    progress(keys.length);
  },
  async remove(table, keys) {
    for (const { prefix, col, values } of byPrefix(keys)) {
      let q = supabase.from(table).delete();
      for (const [c, v] of prefix) q = q.eq(c, v as string);
      ok(table, await q.in(col, values as string[]));
    }
    progress(keys.length);
  },
};

const data = importGedcom(readFileSync(file, 'utf8'));
const desired = toRows(treeId, data);
console.log(
  `Leído: ${desired.persons.length} personas, ${desired.families.length} familias, ` +
    `${desired.events.length} eventos, ${data.warnings.length} avisos`,
);

ok('login', await supabase.auth.signInWithPassword({ email: need('MIGRATE_EMAIL'), password: need('MIGRATE_PASSWORD') }));

const tree = ok('árbol', await supabase.from('trees').select('id,name').eq('id', treeId).maybeSingle());
if (!tree) throw new Error(`No veo el árbol ${treeId}: ¿existe y soy su dueño?`);
console.log(`Árbol: ${tree.name}`);

const existing = {} as Rows;
for (const t of TABLES) existing[t] = await readAll(t);
process.stdout.write('\n');

const plan = planSync(existing, desired);
total = countPlan(plan);
for (const t of TABLES) {
  const p = plan[t];
  const removed = t === 'persons' || t === 'families' ? 'retirar' : 'borrar';
  console.log(
    `${t.padEnd(16)} insertar ${p.insert.length}, actualizar ${p.update.length}, ${removed} ${p.delete.length}` +
      (p.park.length ? `, aparcar número ${p.park.length}` : ''),
  );
}

if (dry) {
  console.log(`--dry: ${total} cambios sin escribir`);
  process.exit(0);
}

await applyPlan(plan, sink, new Date().toISOString());
process.stdout.write(total ? '\n' : 'Sin cambios\n');

ok('refresh_living', await supabase.rpc('refresh_living', { p_tree: treeId }));

const count = async (t: string, retired = false) => {
  let q = supabase.from(t).select('*', { count: 'exact', head: true }).eq('tree_id', treeId);
  if (t === 'persons' || t === 'families') q = retired ? q.not('deleted_at', 'is', null) : q.is('deleted_at', null);
  return (await q).count ?? -1;
};
console.log(
  `En Supabase: ${await count('persons')} personas (${await count('persons', true)} retiradas), ` +
    `${await count('families')} familias (${await count('families', true)} retiradas), ` +
    `${await count('events')} eventos, ${await count('family_children')} hijos, ${await count('media')} medios`,
);
