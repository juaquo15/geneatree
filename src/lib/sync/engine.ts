// Sincronización: trae lo que cambió en la nube y envía lo editado aquí. No sabe de
// Supabase ni de IndexedDB: recibe un `Remote` y devuelve qué registros locales cambiaron.

import type { Family, Person, TreeData } from '../model/types';
import type { Change } from '../model/edit';
import { recordsFromRows, relink } from './fromRows';
import { mergeRecord } from './merge';
import { applyPlan, countPlan, planSync } from './plan';
import type { Remote } from './remote';
import { toRows, type Rows } from './toRows';

/** Un registro editado aquí que la nube todavía no tiene. */
export interface OutboxEntry {
  /** `p:<id>` o `f:<id>`. */
  key: string;
  kind: 'person' | 'family';
  id: string;
  /** Última versión común con la nube; null si el registro nació aquí. */
  base: Person | Family | null;
  /** Edición más reciente: si cambia durante un envío, sigue pendiente. */
  rev: string;
}
export type Outbox = Map<string, OutboxEntry>;

export interface Touched {
  people: Set<string>;
  families: Set<string>;
}
const touched = (): Touched => ({ people: new Set(), families: new Set() });
const absorb = (into: Touched, more: { people: Iterable<string>; families: Iterable<string> }) => {
  for (const id of more.people) into.people.add(id);
  for (const id of more.families) into.families.add(id);
};

/** Anota una edición en la bandeja de salida y devuelve las entradas nuevas o cambiadas. */
export function track(outbox: Outbox, change: Change): OutboxEntry[] {
  const out: OutboxEntry[] = [];
  const add = (kind: OutboxEntry['kind'], list: [string, Person | Family | null][]) => {
    for (const [id, before] of list) {
      const key = `${kind[0]}:${id}`;
      const old = outbox.get(key);
      const entry: OutboxEntry = { key, kind, id, base: old ? old.base : before, rev: change.id };
      outbox.set(key, entry);
      out.push(entry);
    }
  };
  add('person', change.before.people);
  add('family', change.before.families);
  return out;
}

const idsOf = (outbox: Outbox, kind: OutboxEntry['kind']) => [...outbox.values()].filter((e) => e.kind === kind).map((e) => e.id);

/** Combina lo pendiente con las versiones remotas y lo deja en `tree`. */
function mergePending(tree: TreeData, local: TreeData, remote: Pick<TreeData, 'people' | 'families'>, outbox: Outbox, done: Touched) {
  const one = <T extends Person | Family>(e: OutboxEntry, into: Map<string, T>, mine: Map<string, T>, theirs: Map<string, T>, ids: Set<string>) => {
    const merged = mergeRecord(e.base as T | null, mine.get(e.id), theirs.get(e.id));
    if (merged) into.set(e.id, merged);
    else into.delete(e.id);
    ids.add(e.id);
  };
  for (const e of outbox.values()) {
    if (e.kind === 'person') one(e, tree.people, local.people, remote.people, done.people);
    else one(e, tree.families, local.families, remote.families, done.families);
  }
}

/** Árbol completo desde la nube, con lo pendiente de `local` encima. */
export function rebuild(rows: Rows, local: TreeData | undefined, outbox: Outbox): TreeData {
  const remote = recordsFromRows(rows);
  const tree: TreeData = { people: new Map(remote.people), families: new Map(remote.families), warnings: [], preservedTags: new Map() };
  if (local) mergePending(tree, local, remote, outbox, touched());
  relink(tree);
  return tree;
}

/** Con más cambios que estos conviene bajar todo de nuevo. */
const MAX_LOG = 5000;

export type PullResult = { kind: 'none' } | { kind: 'full' } | { kind: 'partial'; cursor: number; touched: Touched };

/** Trae los registros que cambiaron en la nube después de `cursor`. Lo pendiente de enviar no se toca. */
export async function pull(remote: Remote, tree: () => TreeData, outbox: Outbox, cursor: number): Promise<PullResult> {
  const log = await remote.logSince(cursor, MAX_LOG);
  if (!log.length) return { kind: 'none' };
  if (log.length >= MAX_LOG) return { kind: 'full' };
  const ids = touched();
  for (const e of log) {
    if (e.personId) ids.people.add(e.personId);
    if (e.familyId) ids.families.add(e.familyId);
  }
  const rows = await remote.readSome([...ids.people], [...ids.families]);
  const theirs = recordsFromRows(rows);
  const t = tree();
  const done = touched();
  for (const id of ids.people) {
    if (outbox.has(`p:${id}`)) continue;
    const p = theirs.people.get(id);
    if (p) t.people.set(id, p);
    else t.people.delete(id);
    done.people.add(id);
  }
  for (const id of ids.families) {
    if (outbox.has(`f:${id}`)) continue;
    const old = t.families.get(id);
    for (const m of [old?.husbandId, old?.wifeId, ...(old?.childIds ?? [])]) if (m) done.people.add(m);
    const f = theirs.families.get(id);
    if (f) t.families.set(id, f);
    else t.families.delete(id);
    done.families.add(id);
  }
  absorb(done, relink(t, done));
  return { kind: 'partial', cursor: log.at(-1)!.id, touched: done };
}

export interface PushResult {
  /** Entradas confirmadas: se borran de la bandeja si su `rev` no cambió. */
  sent: OutboxEntry[];
  /** Lo que quedó en la nube, para rehacer la base de lo que se editó durante el envío. */
  pushed: Pick<TreeData, 'people' | 'families'>;
  /** Registros locales que cambiaron al combinar o renumerar. */
  touched: Touched;
  writes: number;
}

type Numbered = 'persons' | 'families';

/**
 * rin y mrin son únicos en el árbol, incluidos los retirados. Si lo que se va a enviar choca
 * con un retirado, este cede su número; si choca con alguien vigente, lo local toma uno nuevo.
 */
async function resolveNumbers(remote: Remote, treeId: string, tree: TreeData, ids: Touched, changed: Touched) {
  const one = async <T extends Person | Family>(table: Numbered, store: Map<string, T>, list: Set<string>, get: (r: T) => number, set: (r: T, n: number) => T, mark: Set<string>) => {
    const mine = [...list].map((id) => store.get(id)).filter((r): r is T => !!r);
    if (!mine.length) return;
    const holders = new Map((await remote.holders(table, mine.map(get))).map((h) => [h.number, h]));
    const clashes = mine.filter((r) => holders.has(get(r)) && holders.get(get(r))!.id !== r.id);
    if (!clashes.length) return;
    let { min, max } = await remote.range(table);
    for (const r of store.values()) max = Math.max(max, get(r));
    min = Math.min(min, 0);
    const col = table === 'persons' ? 'rin' : 'mrin';
    for (const r of clashes) {
      const h = holders.get(get(r))!;
      if (h.deleted) await remote.patch(table, [{ tree_id: treeId, id: h.id }], { [col]: --min });
      else {
        const current = store.get(r.id);
        if (current) store.set(r.id, set(current, ++max));
        mark.add(r.id);
      }
    }
  };
  await one<Person>('persons', tree.people, ids.people, (p) => p.rin, (p, rin) => ({ ...p, rin }), changed.people);
  await one<Family>('families', tree.families, ids.families, (f) => f.mrin, (f, mrin) => ({ ...f, mrin }), changed.families);
}

const snapshotOf = (tree: TreeData, ids: Touched): Pick<TreeData, 'people' | 'families'> => {
  const pick = <T>(m: Map<string, T>, keys: Set<string>) =>
    new Map([...keys].filter((id) => m.has(id)).map((id) => [id, structuredClone(m.get(id)!)]));
  return { people: pick(tree.people, ids.people), families: pick(tree.families, ids.families) };
};

/**
 * Envía lo pendiente. Lee las filas actuales, combina y escribe solo diferencias, así que
 * repetirlo tras un corte termina el trabajo sin duplicar nada.
 */
export async function push(remote: Remote, treeId: string, tree: () => TreeData, outbox: Outbox, now: string): Promise<PushResult> {
  const changed = touched();
  const ids: Touched = { people: new Set(idsOf(outbox, 'person')), families: new Set(idsOf(outbox, 'family')) };
  await resolveNumbers(remote, treeId, tree(), ids, changed);

  let rows: Rows;
  // Si se edita otro registro durante la lectura, puede faltar su fila: se vuelve a leer.
  for (;;) {
    ids.people = new Set(idsOf(outbox, 'person'));
    ids.families = new Set(idsOf(outbox, 'family'));
    const size = outbox.size;
    rows = await remote.readSome([...ids.people], [...ids.families]);
    if (outbox.size === size) break;
  }

  // Desde aquí hasta `plan` no hay esperas: el árbol no cambia bajo los pies.
  const t = tree();
  const sent = [...outbox.values()];
  const theirs = recordsFromRows(rows);
  mergePending(t, t, theirs, outbox, changed);
  absorb(changed, relink(t, ids));
  // readSome trae también las filas de hijo de las personas; aquí solo cuentan las familias enviadas.
  const scoped: Rows = { ...rows, family_children: rows.family_children.filter((r) => ids.families.has(r.family_id as string)) };
  const plan = planSync(scoped, toRows(treeId, t, ids), { persons: t.people, families: t.families });
  const pushed = snapshotOf(t, ids);
  const writes = countPlan(plan);
  await applyPlan(plan, remote, now);
  return { sent, pushed, touched: changed, writes };
}

/** Cierra un envío: lo confirmado sale de la bandeja; lo editado mientras tanto queda con base nueva. */
export function settle(outbox: Outbox, r: PushResult): { removed: string[]; kept: OutboxEntry[] } {
  const removed: string[] = [];
  const kept: OutboxEntry[] = [];
  for (const e of r.sent) {
    const now = outbox.get(e.key);
    if (!now) continue;
    if (now.rev === e.rev) {
      outbox.delete(e.key);
      removed.push(e.key);
    } else {
      const base = (e.kind === 'person' ? r.pushed.people : r.pushed.families).get(e.id) ?? null;
      const next = { ...now, base };
      outbox.set(e.key, next);
      kept.push(next);
    }
  }
  return { removed, kept };
}
