// Filas de las tablas de Supabase → modelo de dominio. Inversa de toRows.

import { blankPerson, type Family, type LifeEvent, type MediaLink, type ParentLink, type ParsedDate, type Person, type RawNode, type Sex, type TreeData } from '../model/types';
import type { Rows } from './toRows';
import type { Row } from './plan';

const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const raw = (v: unknown): RawNode[] | undefined => (Array.isArray(v) && v.length ? (v as RawNode[]) : undefined);
const byPosition = (a: Row, b: Row) =>
  (a.position as number) - (b.position as number) || (text(a.id) < text(b.id) ? -1 : 1);

function eventOf(r: Row): LifeEvent {
  const e: LifeEvent = { type: text(r.type) };
  if (r.date_parsed) e.date = r.date_parsed as ParsedDate;
  if (r.place) e.place = text(r.place);
  if (r.cause) e.cause = text(r.cause);
  if (r.note) e.note = text(r.note);
  const extra = raw(r.extra);
  if (extra) e.extra = extra;
  return e;
}

function mediaOf(r: Row): MediaLink {
  const m: MediaLink = { file: text(r.file) };
  if (r.title) m.title = text(r.title);
  if (r.format) m.format = text(r.format);
  if (r.note) m.note = text(r.note);
  if (r.is_primary) m.primary = true;
  const extra = raw(r.extra);
  if (extra) m.extra = extra;
  if (r.storage_path) m.storagePath = text(r.storage_path);
  return m;
}

function groupBy(rows: Row[], col: string): Map<string, Row[]> {
  const out = new Map<string, Row[]>();
  for (const r of rows) {
    const k = r[col] as string | null;
    if (k == null) continue;
    const list = out.get(k);
    if (list) list.push(r);
    else out.set(k, [r]);
  }
  for (const list of out.values()) list.sort(byPosition);
  return out;
}

/** Los registros vivos (sin deleted_at) de un conjunto de filas. Los vínculos quedan como vienen: ver `relink`. */
export function recordsFromRows(rows: Rows): Pick<TreeData, 'people' | 'families'> {
  const people = new Map<string, Person>();
  const families = new Map<string, Family>();
  const personEvents = groupBy(rows.events, 'person_id');
  const familyEvents = groupBy(rows.events, 'family_id');
  const media = groupBy(rows.media, 'person_id');
  const childrenOf = groupBy(rows.family_children, 'family_id');
  const parentsOf = groupBy(rows.family_children, 'person_id');

  for (const r of rows.persons) {
    if (r.deleted_at != null) continue;
    const p = blankPerson(r.id as string, r.rin as number);
    p.sex = (r.sex as Sex) ?? 'U';
    p.givenNames = text(r.given_names);
    p.surname = text(r.surname);
    p.surname2 = text(r.surname2);
    p.suffix = text(r.suffix);
    p.title = text(r.title);
    p.nickname = text(r.nickname);
    p.altNames = (r.alt_names as Person['altNames'] | null) ?? [];
    p.notes = text(r.notes);
    p.spouseFamilies = [...((r.spouse_order as string[] | null) ?? [])];
    p.events = (personEvents.get(p.id) ?? []).map(eventOf);
    p.media = (media.get(p.id) ?? []).map(mediaOf);
    p.parents = (parentsOf.get(p.id) ?? [])
      .sort((a, b) => (text(a.family_id) < text(b.family_id) ? -1 : 1))
      .map((c) => {
        const link: ParentLink = { familyId: c.family_id as string };
        if (c.pedigree) link.pedigree = c.pedigree as string;
        if (c.is_primary) link.primary = true;
        return link;
      });
    if (r.changed_at) p.changedAt = text(r.changed_at);
    const extra = raw(r.extra);
    if (extra) p.extra = extra;
    people.set(p.id, p);
  }

  for (const r of rows.families) {
    if (r.deleted_at != null) continue;
    const f: Family = {
      id: r.id as string,
      mrin: r.mrin as number,
      childIds: (childrenOf.get(r.id as string) ?? []).map((c) => c.person_id as string),
      events: (familyEvents.get(r.id as string) ?? []).map(eventOf),
      notes: text(r.notes),
    };
    if (r.husband_id) f.husbandId = r.husband_id as string;
    if (r.wife_id) f.wifeId = r.wife_id as string;
    if (r.changed_at) f.changedAt = text(r.changed_at);
    const extra = raw(r.extra);
    if (extra) f.extra = extra;
    families.set(f.id, f);
  }
  return { people, families };
}

const sameList = (a: readonly unknown[], b: readonly unknown[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * Deja los vínculos en los dos sentidos: la familia manda (husband, wife, childIds) y
 * parents/spouseFamilies se ajustan a ella. En la base quedan enlaces hacia retirados
 * (para poder restaurarlos); aquí se omiten. Reemplaza los objetos que cambia y
 * devuelve sus ids.
 */
export function relink(
  tree: Pick<TreeData, 'people' | 'families'>,
  scope: { people: Iterable<string>; families: Iterable<string> } = { people: tree.people.keys(), families: tree.families.keys() },
): { people: Set<string>; families: Set<string> } {
  const { people, families } = tree;
  const changed = { people: new Set<string>(), families: new Set<string>() };
  const check = new Set(scope.people);
  const spouseIn = new Map<string, Family[]>();
  const childIn = new Map<string, Family[]>();
  const note = (m: Map<string, Family[]>, id: string, f: Family) => {
    const l = m.get(id);
    if (l) l.push(f);
    else m.set(id, [f]);
    check.add(id);
  };

  const famIds = new Set(scope.families);
  for (const id of check) {
    const p = people.get(id);
    if (!p) continue;
    for (const f of p.spouseFamilies) famIds.add(f);
    for (const l of p.parents) famIds.add(l.familyId);
  }

  for (const id of famIds) {
    let f = families.get(id);
    if (!f) continue;
    const childIds = f.childIds.filter((c, i, all) => people.has(c) && all.indexOf(c) === i);
    const noHusband = f.husbandId !== undefined && !people.has(f.husbandId);
    const noWife = f.wifeId !== undefined && !people.has(f.wifeId);
    if (noHusband || noWife || childIds.length !== f.childIds.length) {
      f = { ...f, childIds };
      if (noHusband) delete f.husbandId;
      if (noWife) delete f.wifeId;
      families.set(id, f);
      changed.families.add(id);
    }
    if (f.husbandId) note(spouseIn, f.husbandId, f);
    if (f.wifeId && f.wifeId !== f.husbandId) note(spouseIn, f.wifeId, f);
    for (const c of f.childIds) note(childIn, c, f);
  }

  const mrinOrder = (a: Family, b: Family) => a.mrin - b.mrin;
  for (const id of check) {
    const p = people.get(id);
    if (!p) continue;
    const spouseFamilies = p.spouseFamilies.filter((fid, i, all) => {
      const f = families.get(fid);
      return !!f && (f.husbandId === id || f.wifeId === id) && all.indexOf(fid) === i;
    });
    for (const f of (spouseIn.get(id) ?? []).sort(mrinOrder)) if (!spouseFamilies.includes(f.id)) spouseFamilies.push(f.id);
    const parents = p.parents.filter(
      (l, i, all) => families.get(l.familyId)?.childIds.includes(id) && all.findIndex((x) => x.familyId === l.familyId) === i,
    );
    for (const f of (childIn.get(id) ?? []).sort(mrinOrder)) {
      if (!parents.some((l) => l.familyId === f.id)) parents.push({ familyId: f.id });
    }
    if (!sameList(spouseFamilies, p.spouseFamilies) || !sameList(parents, p.parents)) {
      people.set(id, { ...p, spouseFamilies, parents });
      changed.people.add(id);
    }
  }
  return changed;
}

export function fromRows(rows: Rows): TreeData {
  const tree: TreeData = { ...recordsFromRows(rows), warnings: [], preservedTags: new Map() };
  relink(tree);
  return tree;
}
