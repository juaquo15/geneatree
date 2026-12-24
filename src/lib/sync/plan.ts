// Diferencia entre lo que hay en la base y lo que sale de toRows: solo se escribe
// lo que cambió, así reimportar no borra columnas que toRows no conoce
// (media.storage_path, persons.living_override) ni llena change_log.

import type { Rows } from './toRows';

export type Row = Record<string, unknown>;
export type Table = keyof Rows;

export interface TablePlan {
  /** Mueve un rin/mrin a un valor negativo libre antes de que otra fila lo tome. */
  park: Row[];
  insert: Row[];
  /** Filas completas (más `id` en events y media) para un upsert que solo pisa esas columnas. */
  update: Row[];
  /** Claves. En persons y families es retirar (deleted_at), no DELETE. */
  delete: Row[];
}
export type Plan = Record<Table, TablePlan>;

/** Orden seguro por claves foráneas. */
export const TABLES: readonly Table[] = ['persons', 'families', 'family_children', 'events', 'media'];

interface Spec {
  /** Clave natural; en events y media, la base solo tiene un uuid. */
  key: readonly string[];
  /** Columna con el uuid de la fila, para tablas sin clave natural en la base. */
  id?: 'id';
  /** Número único por árbol que hay que aparcar si otra fila lo reclama. */
  unique?: 'rin' | 'mrin';
  /** Se retira con deleted_at en vez de borrarse. */
  soft?: true;
  /** Si alguno de estos dueños se retira, la fila se conserva para poder recuperarlo. */
  owners?: readonly { col: string; table: 'persons' | 'families' }[];
}

const SPECS: Record<Table, Spec> = {
  persons: { key: ['tree_id', 'id'], unique: 'rin', soft: true },
  families: { key: ['tree_id', 'id'], unique: 'mrin', soft: true },
  family_children: {
    key: ['tree_id', 'family_id', 'person_id'],
    owners: [{ col: 'family_id', table: 'families' }, { col: 'person_id', table: 'persons' }],
  },
  events: {
    key: ['tree_id', 'person_id', 'family_id', 'position'],
    id: 'id',
    owners: [{ col: 'person_id', table: 'persons' }, { col: 'family_id', table: 'families' }],
  },
  media: {
    key: ['tree_id', 'person_id', 'file'],
    id: 'id',
    owners: [{ col: 'person_id', table: 'persons' }],
  },
};

export const conflictColumns = (table: Table): readonly string[] => {
  const spec = SPECS[table];
  return spec.id ? [spec.id] : spec.key;
};

/** JSON con las claves ordenadas: jsonb no conserva el orden de las claves. */
const canonical = (v: unknown): string =>
  JSON.stringify(v ?? null, (_, x) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, (x as Row)[k]]))
      : x,
  );

const pick = (row: Row, cols: readonly string[]): Row => Object.fromEntries(cols.map((c) => [c, row[c]]));

/** Clave de cada fila; con `id`, se agrega el número de aparición para emparejar duplicados. */
function keyed(rows: Row[], spec: Spec): Map<string, Row> {
  const seen = new Map<string, number>();
  const out = new Map<string, Row>();
  // Por posición, como los trae el GEDCOM; el uuid solo desempata.
  const ordered = spec.id
    ? [...rows].sort((a, b) => Number(a.position) - Number(b.position) || String(a[spec.id!]).localeCompare(String(b[spec.id!])))
    : rows;
  for (const row of ordered) {
    const base = canonical(spec.key.map((c) => row[c]));
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    out.set(spec.id ? `${base}#${n}` : base, row);
  }
  return out;
}

const ids = (rows: Row[]) => new Set(rows.map((r) => r.id as string));

/** Quiénes siguen en el árbol. Con filas parciales hay que indicarlo: `desired` no los trae a todos. */
export interface Kept {
  persons: { has(id: string): boolean };
  families: { has(id: string): boolean };
}

export function planSync(
  existing: Rows,
  desired: Rows,
  kept: Kept = { persons: ids(desired.persons), families: ids(desired.families) },
): Plan {
  const plan = {} as Plan;

  for (const table of TABLES) {
    const spec = SPECS[table];
    const want = spec.soft ? desired[table].map((r) => ({ ...r, deleted_at: null })) : desired[table];
    const have = keyed(existing[table], spec);
    const wantByKey = keyed(want, spec);
    const t: TablePlan = { park: [], insert: [], update: [], delete: [] };

    for (const [k, row] of wantByKey) {
      const old = have.get(k);
      if (!old) t.insert.push(row);
      else if (Object.keys(row).some((c) => canonical(row[c]) !== canonical(old[c])))
        t.update.push(spec.id ? { ...row, [spec.id]: old[spec.id] } : row);
    }

    for (const [k, old] of have) {
      if (wantByKey.has(k)) continue;
      if (spec.soft) {
        if (old.deleted_at == null) t.delete.push(pick(old, spec.key));
      } else if (spec.owners!.every(({ col, table: owner }) => old[col] == null || kept[owner].has(old[col] as string))) {
        t.delete.push(spec.id ? { [spec.id]: old[spec.id] } : pick(old, spec.key));
      }
    }

    if (spec.unique) t.park = parks(spec, spec.unique, have, wantByKey);
    plan[table] = t;
  }
  return plan;
}

/** Filas cuyo número actual lo reclama otra fila deseada: rin/mrin son únicos por árbol. */
function parks(spec: Spec, col: 'rin' | 'mrin', have: Map<string, Row>, want: Map<string, Row>): Row[] {
  const claimedBy = new Map<number, string>();
  for (const [k, row] of want) claimedBy.set(row[col] as number, k);
  let free = [...have.values()].reduce((min, r) => Math.min(min, r[col] as number), 0) - 1;
  const out: Row[] = [];
  for (const [k, old] of have) {
    const by = claimedBy.get(old[col] as number);
    if (by !== undefined && by !== k) out.push({ ...pick(old, spec.key), [col]: free-- });
  }
  return out;
}

export const countPlan = (plan: Plan): number =>
  TABLES.reduce((n, t) => n + plan[t].park.length + plan[t].insert.length + plan[t].update.length + plan[t].delete.length, 0);

/** Escritura en la base. Cada llamada es atómica por sí sola; el conjunto no. */
export interface Sink {
  insert(table: Table, rows: Row[]): Promise<void>;
  /** INSERT … ON CONFLICT DO UPDATE que solo cambia las columnas presentes en las filas. */
  upsert(table: Table, rows: Row[], conflict: readonly string[]): Promise<void>;
  /** UPDATE con los mismos valores para todas las claves. */
  patch(table: Table, keys: Row[], set: Row): Promise<void>;
  remove(table: Table, keys: Row[]): Promise<void>;
}

/** Filas por pedido. Con claves en la URL (patch, remove) el lote es menor. */
const BODY_BATCH = 500;
const KEY_BATCH = 100;

async function chunks(rows: Row[], size: number, fn: (chunk: Row[]) => Promise<void>) {
  for (let i = 0; i < rows.length; i += size) await fn(rows.slice(i, i + size));
}

/**
 * Aplica el plan en un orden seguro por claves foráneas: personas y familias antes que lo que
 * cuelga de ellas, y los retiros al final. Si se corta a medias, volver a planificar converge.
 */
export async function applyPlan(plan: Plan, sink: Sink, now: string): Promise<void> {
  for (const table of TABLES) {
    const t = plan[table];
    const spec = SPECS[table];
    if (spec.unique) {
      for (const row of t.park) await sink.patch(table, [pick(row, spec.key)], pick(row, [spec.unique]));
    }
    if (!spec.soft) await chunks(t.delete, KEY_BATCH, (c) => sink.remove(table, c));
    await chunks(t.update, BODY_BATCH, (c) => sink.upsert(table, c, conflictColumns(table)));
    await chunks(t.insert, BODY_BATCH, (c) => sink.insert(table, c));
  }
  for (const table of ['families', 'persons'] as const) {
    await chunks(plan[table].delete, KEY_BATCH, (c) => sink.patch(table, c, { deleted_at: now }));
  }
}
