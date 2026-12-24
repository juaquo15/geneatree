// Búsqueda en nombres, lugares y notas. El texto sin tildes se calcula una vez por persona:
// las ediciones reemplazan el objeto, así que la caché no queda vieja.

import { fold, foldKeep, fullName } from './format';
import { phonetic } from './duplicates';
import type { Person } from './types';

export interface Hit {
  p: Person;
  where: 'Nombre' | 'Lugar' | 'Nota' | 'Suena parecido';
  text: string;
  at: number;
  len: number;
}

interface Entry {
  name: string;
  fname: string;
  places: string;
  fplaces: string;
  fnotes: string;
  sounds?: Set<string>;
}

const cache = new WeakMap<Person, Entry>();

function entry(p: Person): Entry {
  let e = cache.get(p);
  if (!e) {
    const name = fullName(p);
    const places = [...new Set(p.events.map((x) => x.place).filter(Boolean))].join(' · ');
    e = { name, fname: foldKeep(name), places, fplaces: foldKeep(places), fnotes: foldKeep(p.notes) };
    cache.set(p, e);
  }
  return e;
}

const words = (s: string) => fold(s).split(/[^a-zñ]+/).filter(Boolean);

export function search(people: Iterable<Person>, query: string, opts: { max: number; bySound?: boolean }): Hit[] {
  const q = foldKeep(query.trim());
  if (q.length < 2) return [];
  const out: Hit[] = [];
  const similar: Hit[] = [];
  const sounds = opts.bySound ? words(query).map(phonetic).filter(Boolean) : [];
  for (const p of people) {
    if (out.length >= opts.max) break;
    const e = entry(p);
    let at: number;
    if ((at = e.fname.indexOf(q)) >= 0) out.push({ p, where: 'Nombre', text: e.name, at, len: q.length });
    else if ((at = e.fplaces.indexOf(q)) >= 0) out.push({ p, where: 'Lugar', text: e.places, at, len: q.length });
    else if ((at = e.fnotes.indexOf(q)) >= 0) out.push({ p, where: 'Nota', text: p.notes, at, len: q.length });
    else if (sounds.length && similar.length < opts.max) {
      e.sounds ??= new Set(words(e.name).map(phonetic));
      if (sounds.every((s) => e.sounds!.has(s))) similar.push({ p, where: 'Suena parecido', text: e.name, at: 0, len: 0 });
    }
  }
  return [...out, ...similar].slice(0, opts.max);
}

/** Prepara el índice en ratos libres para que la primera búsqueda sea inmediata. */
export function warmSearch(people: Iterable<Person>): void {
  if (typeof requestIdleCallback === 'undefined') return;
  const it = people[Symbol.iterator]();
  const step = (deadline: IdleDeadline) => {
    do {
      for (let i = 0; i < 50; i++) {
        const { value, done } = it.next();
        if (done) return;
        entry(value);
      }
    } while (deadline.timeRemaining() > 2);
    requestIdleCallback(step);
  };
  requestIdleCallback(step);
}
