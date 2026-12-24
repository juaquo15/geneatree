// Acceso a las tablas de Supabase. Todo pasa por RLS con la sesión del usuario.

import type { SupabaseClient } from '@supabase/supabase-js';
import { conflictColumns, TABLES, type Row, type Sink, type Table } from './plan';
import type { Rows } from './toRows';

export type Role = 'owner' | 'editor' | 'viewer';

export interface LogEntry {
  id: number;
  table: Table;
  personId?: string;
  familyId?: string;
}

export interface NumberHolder {
  id: string;
  number: number;
  deleted: boolean;
}

export interface Remote extends Sink {
  /** Todas las filas del árbol. */
  readAll(onProgress?: (rows: number) => void): Promise<Rows>;
  /** Filas de esas personas y familias, con lo que cuelga de ellas. */
  readSome(people: string[], families: string[]): Promise<Rows>;
  /** Último id de `change_log`; 0 si este usuario no puede leerlo. */
  logHead(): Promise<number>;
  logSince(cursor: number, limit: number): Promise<LogEntry[]>;
  /** Quién ocupa esos rin/mrin (incluidos los retirados). */
  holders(table: 'persons' | 'families', numbers: number[]): Promise<NumberHolder[]>;
  /** Mayor y menor rin/mrin del árbol. */
  range(table: 'persons' | 'families'): Promise<{ min: number; max: number }>;
}

const PAGE = 1000;
const KEYS = 100;
const PARALLEL = 6;
export const emptyRows = (): Rows => ({ persons: [], families: [], family_children: [], events: [], media: [] });
const numberColumn = { persons: 'rin', families: 'mrin' } as const;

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

async function pool(jobs: (() => Promise<void>)[], size = PARALLEL): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, jobs.length) }, async () => {
      while (next < jobs.length) await jobs[next++]!();
    }),
  );
}

export class RemoteError extends Error {
  constructor(
    label: string,
    message: string,
    /** 0 si no hubo respuesta: sin red o servidor caído. */
    readonly status: number,
  ) {
    super(`${label}: ${message}`);
  }
}

type Res<T> = { data: T | null; error: { message: string } | null; status: number };
const ok = <T>(label: string, res: Res<T>): T => {
  if (res.error) throw new RemoteError(label, res.error.message, res.status);
  return res.data as T;
};

// La columna que ordena la lectura completa. family_children no tiene id propio: por familia.
const SCAN: Record<Table, string> = { persons: 'id', families: 'id', family_children: 'family_id', events: 'id', media: 'id' };
const LANES = '0123456789abcdef';
/** Primer valor de la clave que empieza con ese dígito; las columnas uuid exigen un uuid completo. */
const laneStart = (table: Table, digit: string) => (table === 'events' ? `${digit}0000000-0000-0000-0000-000000000000` : digit);

export function supabaseRemote(client: SupabaseClient, treeId: string, role: Role = 'owner'): Remote {
  const source = (t: Table) => (role === 'viewer' ? `${t}_visible` : t);

  async function readTable(table: Table, add: (rows: Row[]) => void, lane?: number): Promise<void> {
    const col = SCAN[table];
    const from = lane ? laneStart(table, LANES[lane]!) : '';
    const to = lane !== undefined && lane < 15 ? laneStart(table, LANES[lane + 1]!) : undefined;
    // En family_children una página puede cortar una familia: se relee desde ella y se descarta lo repetido.
    const seen = table === 'family_children' ? new Set<string>() : undefined;
    let last: string | undefined;
    for (;;) {
      let q = client.from(source(table)).select('*').eq('tree_id', treeId);
      if (last !== undefined) q = seen ? q.gte(col, last) : q.gt(col, last);
      else if (from) q = q.gte(col, from);
      if (to) q = q.lt(col, to);
      q = q.order(col);
      if (seen) q = q.order('person_id');
      const page = ok(table, (await q.limit(PAGE)) as Res<Row[]>);
      const fresh = seen ? page.filter((r) => !seen.has(`${r.family_id}/${r.person_id}`)) : page;
      if (seen) for (const r of fresh) seen.add(`${r.family_id}/${r.person_id}`);
      // Hasta una página sin nada nuevo: el servidor puede devolver menos filas que las pedidas.
      if (!fresh.length) return;
      add(fresh);
      last = page.at(-1)![col] as string;
    }
  }

  const readBy = async (table: Table, col: string, ids: string[], into: Row[]) => {
    for (let i = 0; i < ids.length; i += KEYS) {
      const some = ids.slice(i, i + KEYS);
      let offset = 0;
      for (;;) {
        let q = client.from(source(table)).select('*').eq('tree_id', treeId).in(col, some);
        for (const c of conflictColumns(table)) q = q.order(c);
        const page = ok(table, (await q.range(offset, offset + PAGE - 1)) as Res<Row[]>);
        if (!page.length) break;
        into.push(...page);
        offset += page.length;
      }
    }
  };

  const filtered = <Q extends { eq(c: string, v: unknown): Q; in(c: string, v: unknown[]): Q }>(q: Q, g: ReturnType<typeof byPrefix>[number]): Q => {
    for (const [c, v] of g.prefix) q = q.eq(c, v);
    return q.in(g.col, g.values);
  };

  return {
    async readAll(onProgress) {
      const rows = emptyRows();
      let n = 0;
      const jobs: (() => Promise<void>)[] = [];
      for (const table of TABLES) {
        const add = (page: Row[]) => {
          for (const r of page) rows[table].push(r);
          onProgress?.((n += page.length));
        };
        // `media` es chica; el resto se reparte por el primer dígito de su clave.
        if (table === 'media') jobs.push(() => readTable(table, add));
        else for (let lane = 0; lane < 16; lane++) jobs.push(() => readTable(table, add, lane));
      }
      await pool(jobs);
      return rows;
    },

    async readSome(people, families) {
      const rows = emptyRows();
      const byPerson: Row[] = [];
      const byFamily: Row[] = [];
      await pool([
        () => readBy('persons', 'id', people, rows.persons),
        () => readBy('families', 'id', families, rows.families),
        () => readBy('events', 'person_id', people, rows.events),
        () => readBy('events', 'family_id', families, rows.events),
        () => readBy('media', 'person_id', people, rows.media),
        () => readBy('family_children', 'person_id', people, byPerson),
        () => readBy('family_children', 'family_id', families, byFamily),
      ]);
      const unique = new Map([...byFamily, ...byPerson].map((r) => [`${r.family_id}/${r.person_id}`, r]));
      rows.family_children.push(...unique.values());
      return rows;
    },

    async logHead() {
      const rows = ok(
        'change_log',
        (await client.from('change_log').select('id').eq('tree_id', treeId).order('id', { ascending: false }).limit(1)) as Res<{ id: number }[]>,
      );
      return rows[0]?.id ?? 0;
    },

    async logSince(cursor, limit) {
      const out: LogEntry[] = [];
      while (out.length < limit) {
        const page = ok(
          'change_log',
          (await client
            .from('change_log')
            .select('id,table_name,row_key,bp:before->>person_id,bf:before->>family_id,ap:after->>person_id,af:after->>family_id')
            .eq('tree_id', treeId)
            .gt('id', out.at(-1)?.id ?? cursor)
            .order('id')
            .limit(Math.min(PAGE, limit - out.length))) as unknown as Res<Record<string, string | number | null>[]>,
        );
        if (!page.length) break;
        for (const r of page) {
          const table = r.table_name as Table;
          const personId = table === 'persons' ? r.row_key : (r.ap ?? r.bp);
          const familyId = table === 'families' ? r.row_key : (r.af ?? r.bf);
          const e: LogEntry = { id: r.id as number, table };
          if (personId) e.personId = personId as string;
          if (familyId) e.familyId = familyId as string;
          out.push(e);
        }
      }
      return out;
    },

    async holders(table, numbers) {
      const col = numberColumn[table];
      const out: NumberHolder[] = [];
      for (let i = 0; i < numbers.length; i += KEYS) {
        const rows = ok(
          table,
          (await client.from(table).select(`id,${col},deleted_at`).eq('tree_id', treeId).in(col, numbers.slice(i, i + KEYS))) as unknown as Res<Row[]>,
        );
        out.push(...rows.map((r) => ({ id: r.id as string, number: r[col] as number, deleted: r.deleted_at != null })));
      }
      return out;
    },

    async range(table) {
      const col = numberColumn[table];
      const end = async (ascending: boolean) => {
        const rows = ok(
          table,
          (await client.from(table).select(col).eq('tree_id', treeId).order(col, { ascending }).limit(1)) as unknown as Res<Row[]>,
        );
        return (rows[0]?.[col] as number | undefined) ?? 0;
      };
      const [min, max] = await Promise.all([end(true), end(false)]);
      return { min, max };
    },

    async insert(table, rows) {
      ok(table, await client.from(table).insert(rows));
    },
    async upsert(table, rows, conflict) {
      ok(table, await client.from(table).upsert(rows, { onConflict: conflict.join(',') }));
    },
    async patch(table, keys, set) {
      for (const g of byPrefix(keys)) ok(table, await filtered(client.from(table).update(set) as never, g));
    },
    async remove(table, keys) {
      for (const g of byPrefix(keys)) ok(table, await filtered(client.from(table).delete() as never, g));
    },
  };
}
