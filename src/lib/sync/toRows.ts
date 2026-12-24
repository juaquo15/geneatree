// Modelo de dominio → filas de las tablas de Supabase (ver supabase/migrations).
// Incluye las columnas de supabase/migrations/20261125000000_campos_gedcom.sql (orden de matrimonios,
// CHAN y orden/tags de fotos), que hacen falta para exportar el GEDCOM sin pérdida.

import type { LifeEvent, TreeData } from '../model/types';

export interface Rows {
  persons: Record<string, unknown>[];
  families: Record<string, unknown>[];
  family_children: Record<string, unknown>[];
  events: Record<string, unknown>[];
  media: Record<string, unknown>[];
}

const eventRow = (treeId: string, owner: { person_id?: string; family_id?: string }, position: number, e: LifeEvent) => ({
  tree_id: treeId,
  person_id: owner.person_id ?? null,
  family_id: owner.family_id ?? null,
  position,
  type: e.type,
  date_text: e.date?.text ?? '',
  date_parsed: e.date ?? null,
  date_sort: e.date?.sort ?? null,
  place: e.place ?? '',
  cause: e.cause ?? '',
  note: e.note ?? '',
  extra: e.extra ?? null,
});

/** Con `only`, las filas de esas personas y familias (y lo que cuelga de ellas) en vez de todo el árbol. */
export function toRows(
  treeId: string,
  data: TreeData,
  only?: { people: Iterable<string>; families: Iterable<string> },
): Rows {
  const rows: Rows = { persons: [], families: [], family_children: [], events: [], media: [] };
  const pick = <T>(all: Map<string, T>, ids: Iterable<string> | undefined): Iterable<T> =>
    ids ? [...ids].map((id) => all.get(id)).filter((r): r is T & {} => r !== undefined) : all.values();

  for (const p of pick(data.people, only?.people)) {
    rows.persons.push({
      tree_id: treeId,
      id: p.id,
      rin: p.rin,
      sex: p.sex,
      given_names: p.givenNames,
      surname: p.surname,
      surname2: p.surname2,
      suffix: p.suffix,
      title: p.title,
      nickname: p.nickname,
      alt_names: p.altNames,
      notes: p.notes,
      extra: p.extra ?? null,
      spouse_order: p.spouseFamilies.filter((id) => data.families.has(id)),
      changed_at: p.changedAt ?? null,
    });
    p.events.forEach((e, i) => rows.events.push(eventRow(treeId, { person_id: p.id }, i, e)));
    p.media.forEach((m, position) => {
      rows.media.push({
        tree_id: treeId,
        person_id: p.id,
        position,
        file: m.file,
        title: m.title ?? '',
        format: m.format ?? null,
        note: m.note ?? '',
        is_primary: m.primary ?? false,
        extra: m.extra ?? null,
      });
    });
  }

  for (const f of pick(data.families, only?.families)) {
    rows.families.push({
      tree_id: treeId,
      id: f.id,
      mrin: f.mrin,
      husband_id: f.husbandId ?? null,
      wife_id: f.wifeId ?? null,
      notes: f.notes,
      extra: f.extra ?? null,
      changed_at: f.changedAt ?? null,
    });
    f.events.forEach((e, i) => rows.events.push(eventRow(treeId, { family_id: f.id }, i, e)));
    f.childIds.forEach((childId, position) => {
      const link = data.people.get(childId)?.parents.find((l) => l.familyId === f.id);
      rows.family_children.push({
        tree_id: treeId,
        family_id: f.id,
        person_id: childId,
        position,
        pedigree: link?.pedigree ?? null,
        is_primary: link?.primary ?? null,
      });
    });
  }

  return rows;
}
