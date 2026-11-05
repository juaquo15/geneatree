import type { LifeEvent, TreeData } from './types';
import { EVENT_LABELS, fullName } from './format';
import { getPerson } from './tree';

export interface UnparsedDate {
  kind: 'person' | 'family';
  id: string;
  who: string;
  event: string;
  text: string;
}

export function unparsedDates(t: TreeData): UnparsedDate[] {
  const out: UnparsedDate[] = [];
  const scan = (kind: UnparsedDate['kind'], id: string, events: LifeEvent[], who: () => string) => {
    for (const e of events) {
      if (e.date && !e.date.ok) out.push({ kind, id, who: who(), event: EVENT_LABELS[e.type] ?? e.type, text: e.date.text });
    }
  };
  for (const p of t.people.values()) scan('person', p.id, p.events, () => `${fullName(p)} (RIN ${p.rin})`);
  for (const f of t.families.values()) {
    const names = () => [getPerson(t, f.husbandId), getPerson(t, f.wifeId)].filter(Boolean).map((x) => fullName(x)).join(' y ');
    scan('family', f.id, f.events, () => `${names()} (MRIN ${f.mrin})`);
  }
  return out;
}
