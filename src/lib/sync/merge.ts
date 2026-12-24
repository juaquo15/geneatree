// Conflictos: si la nube cambió algo mientras aquí había cambios sin enviar, se combina
// campo por campo contra la última versión común. Donde los dos tocaron el mismo campo gana
// lo escrito aquí; el valor pisado queda en `change_log` (lo guarda el trigger de la base).

import type { Family, LifeEvent, MediaLink, Person } from '../model/types';

const stable = (v: unknown): string =>
  JSON.stringify(v ?? null, (_, x) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).filter(([, y]) => y !== undefined && y !== false).sort(([a], [b]) => (a < b ? -1 : 1)))
      : x,
  );
const same = (a: unknown, b: unknown) => stable(a) === stable(b);

/** Listas de ids: se conserva el orden local y se aplican las altas y bajas remotas. */
function mergeIds(base: string[], local: string[], remote: string[]): string[] {
  if (same(base, local)) return remote;
  const out = local.filter((id) => remote.includes(id) || !base.includes(id));
  for (const id of remote) if (!base.includes(id) && !out.includes(id)) out.push(id);
  return out;
}

/** Listas sin id propio (eventos, fotos): cada elemento se identifica por su clave y número de aparición. */
function mergeItems<T>(key: (x: T) => string, base: T[], local: T[], remote: T[]): T[] {
  const index = (list: T[]) => {
    const seen = new Map<string, number>();
    const out = new Map<string, T>();
    for (const x of list) {
      const n = seen.get(key(x)) ?? 0;
      seen.set(key(x), n + 1);
      out.set(`${key(x)}#${n}`, x);
    }
    return out;
  };
  const b = index(base);
  const l = index(local);
  const r = index(remote);
  const out: T[] = [];
  for (const k of new Set([...l.keys(), ...r.keys()])) {
    const chosen = same(l.get(k), b.get(k)) ? r.get(k) : l.get(k);
    if (chosen !== undefined) out.push(chosen);
  }
  return out;
}

export function mergeRecord<T extends Person | Family>(base: T | null, local: T | undefined, remote: T | undefined): T | undefined {
  if (!local) return undefined;
  if (!remote || !base) return local;
  const [b, l, r] = [base, local, remote] as unknown as Record<string, unknown>[] as [
    Record<string, unknown>,
    Record<string, unknown>,
    Record<string, unknown>,
  ];
  const out: Record<string, unknown> = {};
  for (const k of new Set([...Object.keys(l), ...Object.keys(r)])) {
    let v: unknown;
    if (k === 'changedAt') v = l[k];
    else if (k === 'childIds' || k === 'spouseFamilies') v = mergeIds(b[k] as string[], l[k] as string[], r[k] as string[]);
    else if (k === 'events') v = mergeItems<LifeEvent>((e) => e.type, base.events, local.events, remote.events);
    else if (k === 'media')
      v = mergeItems<MediaLink>((m) => m.file, (base as Person).media, (local as Person).media, (remote as Person).media);
    else v = same(l[k], b[k]) ? r[k] : l[k];
    if (v !== undefined) out[k] = v;
  }
  return out as unknown as T;
}
