// Copia local del árbol en IndexedDB.

import type { Change } from '../model/edit';
import type { Family, Person, TreeData } from '../model/types';
import type { Outbox, OutboxEntry, Touched } from '../sync/engine';

const DB_NAME = 'geneatree';
const VERSION = 3;
const ALL = ['people', 'families', 'changes', 'trash', 'outbox'];

export interface TrashEntry {
  id: string;
  at: string;
  label: string;
  personId: string;
  change: Change;
}

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function done(t: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error ?? new Error('Transacción abortada'));
  });
}

let dbPromise: Promise<IDBDatabase> | undefined;

function open(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const r = indexedDB.open(DB_NAME, VERSION);
    r.onupgradeneeded = (e) => {
      const db = r.result;
      const t = r.transaction!;
      for (const name of ALL) {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta');
      if (!db.objectStoreNames.contains('photos')) db.createObjectStore('photos', { keyPath: 'file' });
      // v1 guardaba todo el árbol en un solo registro: se migra a registros separados.
      if (e.oldVersion === 1 && db.objectStoreNames.contains('trees')) {
        const old = t.objectStore('trees').get('local');
        old.onsuccess = () => {
          const data = old.result as { people: Person[]; families: Family[] } | undefined;
          if (data) {
            for (const p of data.people) t.objectStore('people').put(p);
            for (const f of data.families) t.objectStore('families').put(f);
          }
          db.deleteObjectStore('trees');
        };
      }
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  return dbPromise;
}

/** Reemplaza el árbol. Al importar otro archivo se borran también historial, papelera y pendientes. */
export async function saveTree(tree: TreeData, opts: { keepHistory?: boolean } = {}): Promise<void> {
  const db = await open();
  const t = db.transaction(ALL, 'readwrite');
  for (const s of opts.keepHistory ? ['people', 'families'] : ALL) t.objectStore(s).clear();
  const ps = t.objectStore('people');
  for (const p of tree.people.values()) ps.put(p);
  const fs = t.objectStore('families');
  for (const f of tree.families.values()) fs.put(f);
  await done(t);
}

/** Registros por tramo al leer el árbol. */
const CHUNK = 2000;

/**
 * Como `getAll()`, en el mismo orden, pero por tramos de clave: así el navegador va leyendo un tramo
 * mientras se deserializa el anterior (con 32 mil personas, cerca de un 20 % menos de espera).
 */
async function readAll<T>(store: IDBObjectStore): Promise<T[]> {
  const keys = await req(store.getAllKeys());
  const parts: Promise<T[]>[] = [];
  for (let i = 0; i < keys.length; i += CHUNK) {
    const last = keys[Math.min(i + CHUNK, keys.length) - 1]!;
    parts.push(req(store.getAll(IDBKeyRange.bound(keys[i]!, last)) as IDBRequest<T[]>));
  }
  return (await Promise.all(parts)).flat() as T[];
}

export async function loadTree(): Promise<TreeData | undefined> {
  const db = await open();
  const t = db.transaction(['people', 'families'], 'readonly');
  const [people, families] = await Promise.all([
    readAll<Person>(t.objectStore('people')),
    readAll<Family>(t.objectStore('families')),
  ]);
  if (people.length === 0) return undefined;
  return {
    people: new Map(people.map((p) => [p.id, p])),
    families: new Map(families.map((f) => [f.id, f])),
    warnings: [],
    preservedTags: new Map(),
  };
}

export async function saveChange(change: Change, trash?: TrashEntry, pending: OutboxEntry[] = []): Promise<void> {
  const db = await open();
  const t = db.transaction(ALL, 'readwrite');
  const ps = t.objectStore('people');
  for (const [id, p] of change.after.people) {
    if (p) ps.put(p);
    else ps.delete(id);
  }
  const fs = t.objectStore('families');
  for (const [id, f] of change.after.families) {
    if (f) fs.put(f);
    else fs.delete(id);
  }
  t.objectStore('changes').put(change);
  if (trash) t.objectStore('trash').put(trash);
  for (const e of pending) t.objectStore('outbox').put(e);
  await done(t);
}

/** Guarda lo que cambió por la sincronización: no es una edición, así que no va al historial. */
export async function saveSynced(
  tree: TreeData,
  touched: Touched,
  outbox: { removed: string[]; kept: OutboxEntry[] } = { removed: [], kept: [] },
): Promise<void> {
  const db = await open();
  const t = db.transaction(['people', 'families', 'outbox'], 'readwrite');
  const put = (store: string, ids: Set<string>, from: Map<string, unknown>) => {
    const s = t.objectStore(store);
    for (const id of ids) {
      const r = from.get(id);
      if (r) s.put(r);
      else s.delete(id);
    }
  };
  put('people', touched.people, tree.people);
  put('families', touched.families, tree.families);
  for (const k of outbox.removed) t.objectStore('outbox').delete(k);
  for (const e of outbox.kept) t.objectStore('outbox').put(e);
  await done(t);
}

export async function loadOutbox(): Promise<Outbox> {
  const db = await open();
  const all = await req(db.transaction('outbox').objectStore('outbox').getAll() as IDBRequest<OutboxEntry[]>);
  return new Map(all.map((e) => [e.key, e]));
}

export async function getMeta<T>(key: string): Promise<T | undefined> {
  const db = await open();
  return req(db.transaction('meta').objectStore('meta').get(key) as IDBRequest<T | undefined>);
}

export async function setMeta(key: string, value: unknown): Promise<void> {
  const db = await open();
  const t = db.transaction('meta', 'readwrite');
  if (value === undefined) t.objectStore('meta').delete(key);
  else t.objectStore('meta').put(value, key);
  await done(t);
}

/** Últimas ediciones, de la más reciente a la más antigua. */
export async function loadChanges(limit: number): Promise<{ list: Change[]; total: number }> {
  const db = await open();
  const all = await req(db.transaction('changes').objectStore('changes').getAll() as IDBRequest<Change[]>);
  all.sort((a, b) => b.at.localeCompare(a.at));
  return { list: all.slice(0, limit), total: all.length };
}

export interface PhotoEntry {
  /** Clave de la foto: el nombre de archivo en minúsculas (ver photos.ts). */
  file: string;
  blob: Blob;
  uploaded: boolean;
}

export async function getPhoto(file: string): Promise<PhotoEntry | undefined> {
  const db = await open();
  return req(db.transaction('photos').objectStore('photos').get(file) as IDBRequest<PhotoEntry | undefined>);
}

export async function putPhoto(entry: PhotoEntry): Promise<void> {
  const db = await open();
  const t = db.transaction('photos', 'readwrite');
  t.objectStore('photos').put(entry);
  await done(t);
}

export async function photoKeys(): Promise<Set<string>> {
  const db = await open();
  return new Set((await req(db.transaction('photos').objectStore('photos').getAllKeys())) as string[]);
}

const TRASH_DAYS = 30;

/** Descarta las entradas de más de 30 días al leer. */
export async function loadTrash(): Promise<TrashEntry[]> {
  const db = await open();
  const t = db.transaction('trash', 'readwrite');
  const store = t.objectStore('trash');
  const all = await req(store.getAll() as IDBRequest<TrashEntry[]>);
  const limit = Date.now() - TRASH_DAYS * 86400_000;
  const keep: TrashEntry[] = [];
  for (const e of all) {
    if (Date.parse(e.at) < limit) store.delete(e.id);
    else keep.push(e);
  }
  await done(t);
  return keep.sort((a, b) => b.at.localeCompare(a.at));
}

export async function removeTrash(id: string): Promise<void> {
  const db = await open();
  const t = db.transaction('trash', 'readwrite');
  t.objectStore('trash').delete(id);
  await done(t);
}

/** Borra todo lo de este navegador: árbol, historial, pendientes, fotos y vínculo con la nube. */
export async function clearAll(): Promise<void> {
  const db = await open();
  const stores = [...ALL, 'meta', 'photos'];
  const t = db.transaction(stores, 'readwrite');
  for (const s of stores) t.objectStore(s).clear();
  await done(t);
}
