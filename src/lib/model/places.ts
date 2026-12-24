// Lugares escritos de varias maneras ("Talca", "talca ", "Talca.").

import type { EditTx } from './edit';
import { fold } from './format';
import type { LifeEvent, TreeData } from './types';

export interface PlaceGroup {
  /** Variantes con su número de usos, la más usada primero. */
  variants: { text: string; count: number }[];
}

const normal = (s: string) => fold(s).replace(/[.,;()]/g, ' ').replace(/\s+/g, ' ').trim();

export function similarPlaces(t: TreeData): PlaceGroup[] {
  const counts = new Map<string, number>();
  const add = (events: LifeEvent[]) => {
    for (const e of events) if (e.place) counts.set(e.place, (counts.get(e.place) ?? 0) + 1);
  };
  for (const p of t.people.values()) add(p.events);
  for (const f of t.families.values()) add(f.events);
  const groups = new Map<string, { text: string; count: number }[]>();
  for (const [text, count] of counts) {
    const k = normal(text);
    if (!k) continue;
    const g = groups.get(k);
    if (g) g.push({ text, count });
    else groups.set(k, [{ text, count }]);
  }
  return [...groups.values()]
    .filter((g) => g.length > 1)
    .map((g) => ({ variants: g.sort((a, b) => b.count - a.count || (a.text < b.text ? -1 : 1)) }))
    .sort((a, b) => b.variants.reduce((n, v) => n + v.count, 0) - a.variants.reduce((n, v) => n + v.count, 0));
}

/** Reemplaza esas variantes por `to` en todo el árbol. */
export function renamePlaces(tx: EditTx, from: string[], to: string): void {
  const old = new Set(from);
  old.delete(to);
  const hit = (events: LifeEvent[]) => events.some((e) => e.place && old.has(e.place));
  const fix = (events: LifeEvent[]) => {
    for (const e of events) if (e.place && old.has(e.place)) e.place = to;
  };
  for (const p of [...tx.tree.people.values()]) if (hit(p.events)) fix(tx.person(p.id).events);
  for (const f of [...tx.tree.families.values()]) if (hit(f.events)) fix(tx.family(f.id).events);
}
