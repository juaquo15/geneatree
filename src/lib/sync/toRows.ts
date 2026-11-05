// Modelo de dominio → filas de las tablas de Supabase (ver supabase/migrations).
// Función pura: la usan el script de migración y, más adelante, la sincronización.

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

export function toRows(treeId: string, data: TreeData): Rows {
  const rows: Rows = { persons: [], families: [], family_children: [], events: [], media: [] };

  for (const p of data.people.values()) {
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
    });
    p.events.forEach((e, i) => rows.events.push(eventRow(treeId, { person_id: p.id }, i, e)));
    for (const m of p.media) {
      rows.media.push({
        tree_id: treeId,
        person_id: p.id,
        file: m.file,
        title: m.title ?? '',
        format: m.format ?? null,
        note: m.note ?? '',
        is_primary: m.primary ?? false,
      });
    }
  }

  for (const f of data.families.values()) {
    rows.families.push({
      tree_id: treeId,
      id: f.id,
      mrin: f.mrin,
      husband_id: f.husbandId ?? null,
      wife_id: f.wifeId ?? null,
      notes: f.notes,
      extra: f.extra ?? null,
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
