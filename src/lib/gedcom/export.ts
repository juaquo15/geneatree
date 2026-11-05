// Modelo → GEDCOM 5.5. La prueba de ida y vuelta compara el modelo, no el texto.

import type { LifeEvent, MediaLink, Person, RawNode, TreeData } from '../model/types';
import { FAMILY_EVENTS, PERSON_EVENTS } from './import';

export interface GedLine {
  level: number;
  xref?: string;
  tag: string;
  value: string;
}

const MAX_LINE = 240;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// El importer lee el valor de la propia línea de estos tags como nota del evento.
const ATTRIBUTE_TAGS = new Set(['OCCU', 'EDUC', 'RELI', 'TITL', 'NATI', 'RESI', 'MILI']);

/** Parte `text` en trozos de a lo sumo `size` unidades sin cortar un par sustituto. */
function chunk(text: string, size: number): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < text.length) {
    let end = Math.min(i + size, text.length);
    const last = text.charCodeAt(end - 1);
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--;
    out.push(text.slice(i, end));
    i = end;
  }
  return out;
}

/** Único lugar que conoce CONT/CONC: saltos de línea → CONT, líneas largas → CONC. */
function pushLine(out: string[], { level, xref, tag, value }: GedLine): void {
  const emit = (prefix: string, text: string) => {
    const [first = '', ...more] = chunk(text, Math.max(40, MAX_LINE - prefix.length - 1));
    out.push(first ? `${prefix} ${first}` : prefix);
    for (const m of more) out.push(`${level + 1} CONC ${m}`);
  };
  const [first = '', ...rest] = value.replace(/\r\n|\r/g, '\n').split('\n');
  emit(`${level}${xref ? ` ${xref}` : ''} ${tag}`, first);
  for (const line of rest) emit(`${level + 1} CONT`, line);
}

function pushNode(out: string[], n: RawNode, level: number): void {
  pushLine(out, { level, xref: n.xref, tag: n.tag, value: n.value });
  for (const c of n.children) pushNode(out, c, level + 1);
}

type Kid = RawNode | false | undefined;
const node = (tag: string, value: string, kids: Kid[] = [], extra: RawNode[] = [], xref?: string): RawNode => {
  const n: RawNode = { tag, value, children: [...kids.filter((k): k is RawNode => !!k), ...extra] };
  if (xref) n.xref = xref;
  return n;
};
const opt = (tag: string, value: string | undefined): Kid => value !== undefined && node(tag, value);
const nonEmpty = (tag: string, value: string): Kid => value !== '' && node(tag, value);

function eventNode(ev: LifeEvent, valid: Set<string>): RawNode {
  const tag = valid.has(ev.type) ? ev.type : 'EVEN';
  const onLine = ATTRIBUTE_TAGS.has(tag) && !!ev.note && ev.note !== 'Y';
  const value = tag === 'EVEN' ? (ev.type === 'EVEN' ? '' : ev.type) : onLine ? ev.note! : '';
  return node(
    tag,
    value,
    [ev.date && node('DATE', ev.date.text), opt('PLAC', ev.place), opt('CAUS', ev.cause), !onLine && opt('NOTE', ev.note)],
    ev.extra,
  );
}

function mediaNode(m: MediaLink): RawNode {
  return node(
    'OBJE',
    '',
    [
      opt('FORM', m.format),
      node('FILE', m.file),
      opt('TITL', m.title),
      opt('NOTE', m.note),
      m.primary !== undefined && node('_PRIM', m.primary ? 'Y' : 'N'),
    ],
    m.extra,
  );
}

const noSlash = (s: string) => s.replace(/\//g, '');

function nameNodes(p: Person): RawNode[] {
  const lead = [p.title, p.givenNames].filter(Boolean).join(' ');
  const after = p.surname2 || p.suffix;
  const value = `${noSlash(lead)} /${noSlash(p.surname)}/${after ? ` ${noSlash(after)}` : ''}`.trim();
  const primary = node('NAME', value, [
    nonEmpty('NPFX', p.title),
    // Siempre: sin GIVN el importer recorta el título del nombre de pila.
    node('GIVN', p.givenNames),
    nonEmpty('SURN', p.surname),
    nonEmpty('NSFX', p.surname2),
    nonEmpty('NSFX', p.suffix),
    nonEmpty('NICK', p.nickname),
    ...p.altNames.filter((a) => a.type !== 'NAME').map((a) => node(a.type, a.value)),
  ]);
  const others = p.altNames.filter((a) => a.type === 'NAME').map((a) => node('NAME', noSlash(a.value)));
  return [primary, ...others];
}

function changedNode(changedAt: string | undefined): Kid {
  if (changedAt === undefined) return undefined;
  const m = /^(.*\S)\s+(\d{1,2}:\d{2}(?::\d{2})?)$/.exec(changedAt);
  return node('CHAN', '', [node('DATE', m ? m[1]! : changedAt, [m ? node('TIME', m[2]!) : undefined])]);
}

interface Xref {
  xref: string;
  num: number;
}

/** xref `@<prefix><n>@` por registro; si el número falta o se repite, toma uno libre. */
function assignXrefs(prefix: string, records: { id: string; num: number }[]): Map<string, Xref> {
  const used = new Set<number>();
  let next = records.reduce((m, r) => Math.max(m, r.num), 0);
  const out = new Map<string, Xref>();
  for (const r of [...records].sort((a, b) => a.num - b.num || (a.id < b.id ? -1 : 1))) {
    const num = r.num > 0 && !used.has(r.num) ? r.num : ++next;
    used.add(num);
    out.set(r.id, { xref: `@${prefix}${num}@`, num });
  }
  return out;
}

export function exportGedcom(tree: TreeData, opts: { now?: Date } = {}): string {
  const now = opts.now ?? new Date();
  const out: string[] = [];
  const top = (n: RawNode) => pushNode(out, n, 0);

  const personX = assignXrefs('I', [...tree.people.values()].map((p) => ({ id: p.id, num: p.rin })));
  const familyX = assignXrefs('F', [...tree.families.values()].map((f) => ({ id: f.id, num: f.mrin })));
  const pRef = (id: string) => personX.get(id)?.xref;
  const fRef = (id: string) => familyX.get(id)?.xref;
  // El importer pasa _UID a minúsculas; PAF lo escribe en mayúsculas.
  const uid = (id: string, x: Xref, prefix: string): Kid => id !== `${prefix}${x.num}` && node('_UID', id.toUpperCase());
  const ref = (tag: string, xref: string | undefined, kids: Kid[] = []): Kid => xref !== undefined && node(tag, xref, kids);

  top(
    node('HEAD', '', [
      node('SOUR', 'GeneaTree'),
      node('GEDC', '', [node('VERS', '5.5'), node('FORM', 'LINEAGE-LINKED')]),
      node('CHAR', 'UTF-8'),
      node('DATE', `${now.getDate()} ${MONTHS[now.getMonth()]} ${now.getFullYear()}`),
      node('SUBM', '@SUB1@'),
    ]),
  );
  top(node('SUBM', '', [node('NAME', 'GeneaTree')], [], '@SUB1@'));

  const byNum = <T extends { id: string }>(items: Iterable<T>, xs: Map<string, Xref>) =>
    [...items].sort((a, b) => xs.get(a.id)!.num - xs.get(b.id)!.num);

  for (const p of byNum(tree.people.values(), personX)) {
    top(
      node(
        'INDI',
        '',
        [
          ...nameNodes(p),
          node('SEX', p.sex),
          ...p.events.map((e) => eventNode(e, PERSON_EVENTS)),
          nonEmpty('NOTE', p.notes),
          ...p.media.map(mediaNode),
          ...p.parents.map((l) =>
            ref('FAMC', fRef(l.familyId), [l.pedigree ? node('PEDI', l.pedigree) : undefined, l.primary && node('_PRIMARY', 'Y')]),
          ),
          ...p.spouseFamilies.map((id) => ref('FAMS', fRef(id))),
          uid(p.id, personX.get(p.id)!, 'I'),
          changedNode(p.changedAt),
        ],
        p.extra,
        personX.get(p.id)!.xref,
      ),
    );
  }

  for (const f of byNum(tree.families.values(), familyX)) {
    top(
      node(
        'FAM',
        '',
        [
          f.husbandId ? ref('HUSB', pRef(f.husbandId)) : undefined,
          f.wifeId ? ref('WIFE', pRef(f.wifeId)) : undefined,
          ...f.childIds.map((id) => ref('CHIL', pRef(id))),
          ...f.events.map((e) => eventNode(e, FAMILY_EVENTS)),
          nonEmpty('NOTE', f.notes),
          uid(f.id, familyX.get(f.id)!, 'F'),
          changedNode(f.changedAt),
        ],
        f.extra,
        familyX.get(f.id)!.xref,
      ),
    );
  }

  top(node('TRLR', ''));
  return out.join('\r\n');
}
