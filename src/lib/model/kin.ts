// Recorridos por parentesco para los reportes.

import type { Family, Person, TreeData } from './types';
import { children, father, mother, spouseFamilies, spouseIn } from './tree';

export interface Ancestor {
  /** Numeración Sosa: 1 la persona, 2n su padre, 2n+1 su madre. */
  sosa: number;
  person: Person;
}

/** Antepasados por generación (la primera es la propia persona). Quien se repite aparece cada vez. */
export function ancestors(t: TreeData, root: Person, generations: number): Ancestor[][] {
  const out: Ancestor[][] = [[{ sosa: 1, person: root }]];
  while (out.length < generations) {
    const next: Ancestor[] = [];
    for (const { sosa, person } of out.at(-1)!) {
      const f = father(t, person);
      const m = mother(t, person);
      if (f) next.push({ sosa: sosa * 2, person: f });
      if (m) next.push({ sosa: sosa * 2 + 1, person: m });
    }
    if (!next.length) break;
    out.push(next);
  }
  return out;
}

export interface Descendant {
  /** 1.2.3: tercer hijo del segundo hijo. */
  number: string;
  depth: number;
  person: Person;
  unions: { family: Family; spouse: Person | undefined }[];
  /** Ya salió antes (primos casados, o un error que forma un ciclo): no se repite su descendencia. */
  repeated: boolean;
}

export function descendants(t: TreeData, root: Person, generations: number, limit = 2000): { list: Descendant[]; truncated: boolean } {
  const list: Descendant[] = [];
  const seen = new Set<string>();
  let truncated = false;
  const visit = (person: Person, number: string, depth: number) => {
    if (list.length >= limit) {
      truncated = true;
      return;
    }
    const repeated = seen.has(person.id);
    seen.add(person.id);
    const unions = spouseFamilies(t, person).map((family) => ({ family, spouse: spouseIn(t, family, person) }));
    list.push({ number, depth, person, unions: repeated ? [] : unions, repeated });
    if (repeated || depth + 1 >= generations) return;
    let n = 0;
    for (const u of unions) for (const c of children(t, u.family)) visit(c, `${number}.${++n}`, depth + 1);
  };
  visit(root, '1', 0);
  return { list, truncated };
}
