import { blankPerson, type Family, type LifeEvent, type Person, type TreeData } from './types';
import { parseDate } from '../gedcom/dates';

interface Snapshot {
  people: [string, Person | null][];
  families: [string, Family | null][];
}

export interface Change {
  id: string;
  at: string;
  label: string;
  /** null = el registro no existía (antes) o fue eliminado (después). */
  before: Snapshot;
  after: Snapshot;
}

export function newId(): string {
  return crypto.randomUUID().replace(/-/g, '');
}

const same = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y);

/** Los registros de un tipo tocados por la transacción, con su "antes" y "después". */
class Touched<T extends { id: string; changedAt?: string }> {
  readonly before = new Map<string, T | null>();
  readonly after = new Map<string, T | null>();

  constructor(
    private readonly store: Map<string, T>,
    private readonly removedMsg: string,
    private readonly missingMsg: string,
  ) {}

  edit(id: string): T {
    if (this.after.has(id)) {
      const r = this.after.get(id);
      if (!r) throw new Error(`${this.removedMsg} ${id} eliminada en esta edición`);
      return r;
    }
    const orig = this.store.get(id);
    if (!orig) throw new Error(`No existe ${this.missingMsg} ${id}`);
    this.before.set(id, structuredClone(orig));
    const copy = structuredClone(orig);
    this.after.set(id, copy);
    return copy;
  }

  /** Lectura sin marcar como modificado (ve los cambios de esta transacción). */
  peek(id: string | undefined): T | undefined {
    if (!id) return undefined;
    if (this.after.has(id)) return this.after.get(id) ?? undefined;
    return this.store.get(id);
  }

  putNew(r: T) {
    this.before.set(r.id, null);
    this.after.set(r.id, r);
  }

  restore(r: T) {
    if (!this.before.has(r.id)) this.before.set(r.id, structuredClone(this.store.get(r.id) ?? null));
    this.after.set(r.id, structuredClone(r));
  }

  remove(id: string) {
    this.edit(id);
    this.after.set(id, null);
  }

  nextNumber(num: (r: T) => number): number {
    let max = 0;
    for (const r of this.store.values()) max = Math.max(max, num(r));
    for (const r of this.after.values()) if (r) max = Math.max(max, num(r));
    return max + 1;
  }

  /** Lo que se tocó pero quedó igual no es un cambio. */
  dropUnchanged() {
    for (const [id, r] of this.after) {
      if (same(r, this.before.get(id))) {
        this.after.delete(id);
        this.before.delete(id);
      }
    }
  }

  apply(now: string) {
    for (const [id, r] of this.after) {
      if (r) {
        r.changedAt = now;
        this.store.set(id, r);
      } else this.store.delete(id);
    }
  }
}

export class EditTx {
  private people: Touched<Person>;
  private families: Touched<Family>;

  constructor(
    readonly tree: TreeData,
    readonly label: string,
  ) {
    this.people = new Touched(tree.people, 'Persona', 'la persona');
    this.families = new Touched(tree.families, 'Familia', 'la familia');
  }

  person(id: string): Person {
    return this.people.edit(id);
  }

  family(id: string): Family {
    return this.families.edit(id);
  }

  peekPerson(id: string | undefined): Person | undefined {
    return this.people.peek(id);
  }

  peekFamily(id: string | undefined): Family | undefined {
    return this.families.peek(id);
  }

  putNewPerson(p: Person) {
    this.people.putNew(p);
  }

  putNewFamily(f: Family) {
    this.families.putNew(f);
  }

  restorePerson(p: Person) {
    this.people.restore(p);
  }

  restoreFamily(f: Family) {
    this.families.restore(f);
  }

  removePerson(id: string) {
    this.people.remove(id);
  }

  removeFamily(id: string) {
    this.families.remove(id);
  }

  nextRin(): number {
    return this.people.nextNumber((p) => p.rin);
  }

  nextMrin(): number {
    return this.families.nextNumber((f) => f.mrin);
  }

  commit(): Change {
    this.people.dropUnchanged();
    this.families.dropUnchanged();
    const now = new Date().toISOString();
    this.people.apply(now);
    this.families.apply(now);
    const after = <T>(m: Map<string, T | null>): [string, T | null][] =>
      [...m].map(([k, v]) => [k, v && structuredClone(v)]);
    return {
      id: newId(),
      at: now,
      label: this.label,
      before: { people: [...this.people.before], families: [...this.families.before] },
      after: { people: after(this.people.after), families: after(this.families.after) },
    };
  }
}

export function applyState(t: TreeData, s: Snapshot): void {
  for (const [id, p] of s.people) {
    if (p) t.people.set(id, structuredClone(p));
    else t.people.delete(id);
  }
  for (const [id, f] of s.families) {
    if (f) t.families.set(id, structuredClone(f));
    else t.families.delete(id);
  }
}

export function invert(c: Change, label: string): Change {
  return { id: newId(), at: new Date().toISOString(), label, before: c.after, after: c.before };
}

export function addPerson(tx: EditTx, { sex = 'U', givenNames = '' }: { sex?: Person['sex']; givenNames?: string } = {}): string {
  const p = blankPerson(newId(), tx.nextRin());
  p.sex = sex;
  p.givenNames = givenNames;
  tx.putNewPerson(p);
  return p.id;
}

function newFamily(tx: EditTx): Family {
  const f: Family = { id: newId(), mrin: tx.nextMrin(), childIds: [], events: [], notes: '' };
  tx.putNewFamily(f);
  return f;
}

export function setEvent(events: LifeEvent[], type: string, dateText: string, place: string): void {
  const i = events.findIndex((e) => e.type === type);
  const d = dateText.trim();
  const pl = place.trim();
  if (!d && !pl) {
    const old = events[i];
    if (!old) return;
    if (!old.note && !old.cause && !old.extra?.length) events.splice(i, 1);
    else {
      delete old.date;
      delete old.place;
    }
    return;
  }
  const ev: LifeEvent = i >= 0 ? events[i]! : { type };
  if (d) {
    if (ev.date?.text !== dateText) ev.date = parseDate(dateText);
  } else delete ev.date;
  if (pl) ev.place = pl;
  else delete ev.place;
  if (i < 0) events.push(ev);
}

function roleFor(p: Person): 'husbandId' | 'wifeId' {
  return p.sex === 'F' ? 'wifeId' : 'husbandId';
}

function linkChildTo(tx: EditTx, f: Family, childId: string) {
  if (!f.childIds.includes(childId)) f.childIds.push(childId);
  const c = tx.person(childId);
  if (!c.parents.some((l) => l.familyId === f.id)) c.parents.push({ familyId: f.id });
}

function setSpouse(tx: EditTx, f: Family, role: 'husbandId' | 'wifeId', personId: string) {
  if (f[role === 'husbandId' ? 'wifeId' : 'husbandId'] === personId) throw new Error('No se puede: es la misma persona que el otro padre o cónyuge');
  f[role] = personId;
  const p = tx.person(personId);
  if (!p.spouseFamilies.includes(f.id)) p.spouseFamilies.push(f.id);
}

/** Si alguno de `targets` está entre `from` o sus antepasados, sin contar los padres que da `skipFamily`. */
function climbsTo(tx: EditTx, from: (string | undefined)[], targets: Set<string>, skipFamily?: string): boolean {
  const seen = new Set(from.filter((id): id is string => !!id));
  // El Set crece mientras se recorre: así sube por todos los antepasados una sola vez.
  for (const id of seen) {
    if (targets.has(id)) return true;
    for (const l of tx.peekPerson(id)?.parents ?? []) {
      if (l.familyId === skipFamily) continue;
      const up = tx.peekFamily(l.familyId);
      for (const p of [up?.husbandId, up?.wifeId]) if (p) seen.add(p);
    }
  }
  return false;
}

/** Impide que alguien quede como antepasado de sí mismo con el vínculo que se está creando. */
function assertNoLoop(tx: EditTx, f: Family, parentIds: (string | undefined)[], childIds: string[]) {
  if (climbsTo(tx, parentIds, new Set(childIds), f.id)) {
    throw new Error('No se puede: esa persona quedaría como antepasada de sí misma');
  }
}

/**
 * Vincula a parentId como padre o madre de childId.
 * - familyId: usar esa familia (por ejemplo, el matrimonio elegido del padre).
 * - si no, se completa la familia de padres del hijo si el lugar está libre,
 *   o se crea una nueva.
 */
export function linkParent(
  tx: EditTx,
  childId: string,
  parentId: string,
  role: 'father' | 'mother',
  familyId?: string,
): string {
  const key = role === 'father' ? 'husbandId' : 'wifeId';
  let f: Family | undefined;
  if (familyId) {
    f = tx.family(familyId);
    if (f[key] && f[key] !== parentId) throw new Error('Esa familia ya tiene ' + (role === 'father' ? 'padre' : 'madre'));
  } else {
    const child = tx.peekPerson(childId)!;
    const current = child.parents.map((l) => tx.peekFamily(l.familyId)).find((x) => x && !x[key]);
    f = current ? tx.family(current.id) : newFamily(tx);
  }
  assertNoLoop(tx, f, [f.husbandId, f.wifeId, parentId], [childId]);
  assertNoLoop(tx, f, [parentId], f.childIds);
  setSpouse(tx, f, key, parentId);
  linkChildTo(tx, f, childId);
  return f.id;
}

/**
 * Une a dos personas como cónyuges. Con familyId se completa el lugar libre de esa
 * familia (p.ej. una familia con hijos pero sin el otro progenitor); si no, se crea
 * una familia nueva.
 */
export function linkSpouse(tx: EditTx, personId: string, spouseId: string, familyId?: string): string {
  const p = tx.peekPerson(personId)!;
  const s = tx.peekPerson(spouseId)!;
  if (familyId) {
    const f = tx.family(familyId);
    const free = !f.husbandId ? 'husbandId' : !f.wifeId ? 'wifeId' : undefined;
    if (!free) throw new Error('Esa familia ya tiene ambos cónyuges');
    assertNoLoop(tx, f, [spouseId], f.childIds);
    setSpouse(tx, f, free, spouseId);
    return f.id;
  }
  const f = newFamily(tx);
  const pr = roleFor(p);
  let sr = roleFor(s);
  if (pr === sr) sr = pr === 'husbandId' ? 'wifeId' : 'husbandId';
  setSpouse(tx, f, pr, personId);
  setSpouse(tx, f, sr, spouseId);
  return f.id;
}

/**
 * Agrega un hijo. Si se indica familyId se usa esa familia; si no, se crea una
 * familia con el padre o madre como único progenitor conocido.
 */
export function linkChild(tx: EditTx, childId: string, parentId: string, familyId?: string): string {
  const f = familyId ? tx.family(familyId) : newFamily(tx);
  if (!familyId) setSpouse(tx, f, roleFor(tx.peekPerson(parentId)!), parentId);
  assertNoLoop(tx, f, [f.husbandId, f.wifeId], [childId]);
  linkChildTo(tx, f, childId);
  return f.id;
}

function dropFamilyIfTrivial(tx: EditTx, familyId: string) {
  const f = tx.peekFamily(familyId);
  if (!f) return;
  const members = [f.husbandId, f.wifeId].filter(Boolean).length + f.childIds.length;
  const hasData = f.events.length > 0 || f.notes.trim() !== '' || (f.extra?.length ?? 0) > 0;
  if (members === 0 || (members === 1 && !hasData)) {
    for (const id of [f.husbandId, f.wifeId]) {
      if (id) {
        const p = tx.person(id);
        p.spouseFamilies = p.spouseFamilies.filter((x) => x !== familyId);
      }
    }
    for (const id of f.childIds) {
      const c = tx.person(id);
      c.parents = c.parents.filter((l) => l.familyId !== familyId);
    }
    tx.removeFamily(familyId);
  }
}

export function unlinkChild(tx: EditTx, familyId: string, childId: string) {
  const f = tx.family(familyId);
  f.childIds = f.childIds.filter((id) => id !== childId);
  const c = tx.person(childId);
  c.parents = c.parents.filter((l) => l.familyId !== familyId);
  dropFamilyIfTrivial(tx, familyId);
}

export function unlinkSpouse(tx: EditTx, familyId: string, personId: string) {
  const f = tx.family(familyId);
  if (f.husbandId === personId) delete f.husbandId;
  if (f.wifeId === personId) delete f.wifeId;
  const p = tx.person(personId);
  p.spouseFamilies = p.spouseFamilies.filter((id) => id !== familyId);
  dropFamilyIfTrivial(tx, familyId);
}

/** Elimina a una persona y todos sus vínculos. El Change resultante es la entrada de papelera. */
export function deletePerson(tx: EditTx, id: string) {
  const p = tx.peekPerson(id)!;
  for (const l of [...p.parents]) unlinkChild(tx, l.familyId, id);
  for (const famId of [...p.spouseFamilies]) {
    if (tx.peekFamily(famId)) unlinkSpouse(tx, famId, id);
  }
  tx.removePerson(id);
}

/**
 * Restaura a una persona eliminada (desde su Change de eliminación), volviendo a
 * enlazarla con las familias que aún existan. No pisa ediciones posteriores.
 */
export function restoreDeleted(tx: EditTx, deletion: Change): string | undefined {
  const entry = deletion.before.people.find(([id, p]) => p && deletion.after.people.some(([a, q]) => a === id && q === null));
  const person = entry?.[1];
  if (!person) return undefined;
  if (tx.peekPerson(person.id)) return person.id;
  const restored: Person = structuredClone(person);
  restored.parents = [];
  restored.spouseFamilies = [];
  tx.restorePerson(restored);
  // Los vínculos pudieron cambiar desde que se eliminó: el que cerraría un ciclo no se repone.
  const putChild = (f: Family, childId: string) => {
    if (!climbsTo(tx, [f.husbandId, f.wifeId], new Set([childId]), f.id)) linkChildTo(tx, f, childId);
  };
  for (const [famId, snap] of deletion.before.families) {
    if (!snap) continue;
    const current = tx.peekFamily(famId);
    const asChild = snap.childIds.includes(person.id);
    const asSpouse = snap.husbandId === person.id ? 'husbandId' : snap.wifeId === person.id ? 'wifeId' : undefined;
    if (!asChild && !asSpouse) continue;
    if (!current) {
      const bare: Family = { ...structuredClone(snap), childIds: [] };
      delete bare.husbandId;
      delete bare.wifeId;
      tx.restoreFamily(bare);
      const f = tx.family(famId);
      for (const role of ['husbandId', 'wifeId'] as const) {
        const id = snap[role];
        if (id && tx.peekPerson(id) && f.husbandId !== id) setSpouse(tx, f, role, id);
      }
      for (const c of snap.childIds) if (tx.peekPerson(c)) putChild(f, c);
    } else {
      const f = tx.family(famId);
      if (asChild) putChild(f, person.id);
      if (asSpouse && !f[asSpouse] && !climbsTo(tx, [person.id], new Set(f.childIds), f.id)) setSpouse(tx, f, asSpouse, person.id);
    }
  }
  return person.id;
}

export function moveChild(tx: EditTx, familyId: string, childId: string, delta: -1 | 1) {
  const f = tx.family(familyId);
  const i = f.childIds.indexOf(childId);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= f.childIds.length) return;
  [f.childIds[i], f.childIds[j]] = [f.childIds[j]!, f.childIds[i]!];
}

/** Ordena hijos por fecha de nacimiento (o bautizo); los sin fecha quedan al final en su orden. */
export function sortChildren(tx: EditTx, familyId: string) {
  const f = tx.family(familyId);
  const key = (id: string) => {
    const p = tx.peekPerson(id);
    const e = p?.events.find((x) => x.type === 'BIRT' && x.date?.sort) ?? p?.events.find((x) => x.type === 'CHR' && x.date?.sort);
    return e?.date?.sort ?? Number.MAX_SAFE_INTEGER;
  };
  f.childIds = f.childIds
    .map((id, i) => [id, key(id), i] as const)
    .sort((a, b) => a[1] - b[1] || a[2] - b[2])
    .map((x) => x[0]);
}

const sameEvent = (a: LifeEvent, b: LifeEvent) =>
  a.type === b.type && (a.date?.text ?? '') === (b.date?.text ?? '') && (a.place ?? '') === (b.place ?? '');

/**
 * Une dos registros de la misma persona: `keepId` conserva sus datos, se completa con los de
 * `dropId` y hereda sus familias. Lo que difiere no se pierde: eventos y nombre quedan agregados.
 */
export function mergePeople(tx: EditTx, keepId: string, dropId: string): void {
  if (keepId === dropId) throw new Error('Es la misma persona');
  const keep = tx.person(keepId);
  const drop = structuredClone(tx.person(dropId));
  if (keep.sex !== drop.sex && keep.sex !== 'U' && drop.sex !== 'U') throw new Error('Tienen distinto sexo');
  const familyIds = new Set([...drop.spouseFamilies, ...drop.parents.map((l) => l.familyId)]);
  for (const id of familyIds) {
    const f = tx.peekFamily(id);
    if (!f) continue;
    const parents = [f.husbandId, f.wifeId];
    if (parents.includes(keepId) && (parents.includes(dropId) || f.childIds.includes(dropId))) throw new Error('Son cónyuges o padre e hijo: no pueden ser la misma persona');
    if (f.childIds.includes(keepId) && parents.includes(dropId)) throw new Error('Son padre e hijo: no pueden ser la misma persona');
  }
  if (climbsTo(tx, [keepId], new Set([dropId])) || climbsTo(tx, [dropId], new Set([keepId]))) {
    throw new Error('Una es antepasada de la otra: no pueden ser la misma persona');
  }

  if (keep.sex === 'U') keep.sex = drop.sex;
  for (const k of ['givenNames', 'surname', 'surname2', 'suffix', 'title', 'nickname'] as const) keep[k] ||= drop[k];
  const name = (p: Person) => [p.givenNames, p.surname, p.surname2].filter(Boolean).join(' ');
  if (name(drop) && name(drop) !== name(keep) && !keep.altNames.some((n) => n.value === name(drop))) {
    keep.altNames.push({ type: '_AKA', value: name(drop) });
  }
  for (const n of drop.altNames) if (!keep.altNames.some((x) => x.type === n.type && x.value === n.value)) keep.altNames.push(n);
  for (const e of drop.events) {
    const twin = keep.events.find((x) => sameEvent(x, e));
    if (!twin) keep.events.push(e);
    else if (e.note && twin.note !== e.note) twin.note = [twin.note, e.note].filter(Boolean).join('\n\n');
  }
  if (drop.notes.trim() && !keep.notes.includes(drop.notes.trim())) keep.notes = [keep.notes, drop.notes].filter((s) => s.trim()).join('\n\n');
  for (const m of drop.media) if (!keep.media.some((x) => x.file === m.file)) keep.media.push(m);
  if (drop.extra?.length) keep.extra = [...(keep.extra ?? []), ...drop.extra];

  for (const id of familyIds) {
    if (!tx.peekFamily(id)) continue;
    const f = tx.family(id);
    if (f.husbandId === dropId) f.husbandId = keepId;
    if (f.wifeId === dropId) f.wifeId = keepId;
    f.childIds = f.childIds.map((c) => (c === dropId ? keepId : c)).filter((c, i, all) => all.indexOf(c) === i);
    if ((f.husbandId === keepId || f.wifeId === keepId) && !keep.spouseFamilies.includes(id)) keep.spouseFamilies.push(id);
    const link = drop.parents.find((l) => l.familyId === id);
    if (link && !keep.parents.some((l) => l.familyId === id)) keep.parents.push(keep.parents.length ? { ...link, primary: false } : link);
  }
  const gone = tx.person(dropId);
  gone.parents = [];
  gone.spouseFamilies = [];
  tx.removePerson(dropId);
}
