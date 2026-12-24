// Posibles personas repetidas y búsqueda por sonido.

import type { Person, TreeData } from './types';
import { fold } from './format';
import { event, father, mother } from './tree';

/** Clave fonética para el español: ignora h, une b/v, c/s/z, g/j, ll/y, y quita vocales no iniciales. */
export function phonetic(word: string): string {
  const s = fold(word)
    .replace(/[^a-z]/g, '')
    .replace(/ch/g, 'X')
    .replace(/h/g, '')
    .replace(/ll/g, 'y')
    .replace(/qu(?=[ei])/g, 'k')
    .replace(/gu(?=[ei])/g, 'G')
    .replace(/g(?=[ei])/g, 'j')
    .replace(/c(?=[ei])/g, 's')
    .replace(/[cq]/g, 'k')
    .replace(/[zx]/g, 's')
    .replace(/[vw]/g, 'b')
    .replace(/G/g, 'g')
    .replace(/^i(?=[aeou])/, 'y')
    .replace(/(.)\1+/g, '$1');
  return s.slice(0, 1) + s.slice(1).replace(/[aeiou]/g, '').replace(/(?<=.)y$/, '');
}

const year = (p: Person, ...types: string[]) => {
  for (const t of types) {
    const d = event(p, t)?.date;
    if (d?.ok && d.year) return d.year;
  }
  return undefined;
};

export interface DuplicatePair {
  a: Person;
  b: Person;
  score: number;
  reasons: string[];
}

const MAX_BLOCK = 400;

/** Pares con el mismo nombre (por sonido) y datos compatibles, los más parecidos primero. */
export function findDuplicates(t: TreeData, limit = 200): DuplicatePair[] {
  const blocks = new Map<string, Person[]>();
  for (const p of t.people.values()) {
    const given = p.givenNames.trim().split(/\s+/)[0] ?? '';
    if (!given || !p.surname) continue;
    const key = `${phonetic(p.surname)}|${phonetic(given)}`;
    const list = blocks.get(key);
    if (list) list.push(p);
    else blocks.set(key, [p]);
  }
  const out: DuplicatePair[] = [];
  for (const block of blocks.values()) {
    if (block.length < 2) continue;
    const list = block.slice(0, MAX_BLOCK);
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const pair = compare(t, list[i]!, list[j]!);
        if (pair) out.push(pair);
      }
    }
  }
  return out.sort((x, y) => y.score - x.score || x.a.rin - y.a.rin).slice(0, limit);
}

function compare(t: TreeData, a: Person, b: Person): DuplicatePair | undefined {
  if (a.sex !== b.sex && a.sex !== 'U' && b.sex !== 'U') return undefined;
  const reasons: string[] = [];
  let score = 0;
  if (fold(a.givenNames) === fold(b.givenNames)) {
    score += 2;
    reasons.push('mismos nombres');
  }
  if (a.surname2 && b.surname2) {
    if (phonetic(a.surname2) !== phonetic(b.surname2)) return undefined;
    score += 2;
    reasons.push('mismo apellido materno');
  }
  for (const [label, types] of [['nacimiento', ['BIRT', 'CHR']], ['defunción', ['DEAT', 'BURI']]] as const) {
    const x = year(a, ...types);
    const y = year(b, ...types);
    if (x === undefined || y === undefined) continue;
    if (Math.abs(x - y) > 3) return undefined;
    score += x === y ? 3 : 1;
    reasons.push(x === y ? `mismo año de ${label}` : `${label} en años cercanos`);
  }
  for (const [label, get] of [['padre', father], ['madre', mother]] as const) {
    const x = get(t, a);
    const y = get(t, b);
    if (!x || !y) continue;
    if (x.id === y.id) {
      score += 3;
      reasons.push(`mismo ${label}`.replace('mismo madre', 'misma madre'));
    } else if (fold(`${x.givenNames} ${x.surname}`) === fold(`${y.givenNames} ${y.surname}`)) {
      score += 2;
      reasons.push(`${label} con el mismo nombre`);
    }
  }
  const spouses = (p: Person) =>
    p.spouseFamilies.flatMap((id) => {
      const f = t.families.get(id);
      const s = f && t.people.get((f.husbandId === p.id ? f.wifeId : f.husbandId) ?? '');
      return s ? [fold(`${s.givenNames} ${s.surname}`)] : [];
    });
  const mine = spouses(a);
  if (spouses(b).some((s) => s && mine.includes(s))) {
    score += 3;
    reasons.push('cónyuge con el mismo nombre');
  }
  return score >= 5 ? { a, b, score, reasons } : undefined;
}
