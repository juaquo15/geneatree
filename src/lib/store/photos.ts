// Fotos: se guardan reducidas en este navegador y, con la nube conectada, en el bucket
// privado `fotos`. La clave es la ruta que PAF anotó en el GEDCOM.

import type { SupabaseClient } from '@supabase/supabase-js';
import type { MediaLink, TreeData } from '../model/types';
import { getPhoto, photoKeys, putPhoto } from './persist';

export const PHOTO_BUCKET = 'fotos';
const MAX_SIDE = 1600;
const QUALITY = 0.85;

export const photoKey = (file: string) => file.trim().replace(/\\/g, '/').toLowerCase();
const parts = (path: string) => photoKey(path).split('/').filter(Boolean);

/** Cuántos tramos finales de la ruta coinciden (0 = ni el nombre). */
function commonTail(a: string[], b: string[]): number {
  let n = 0;
  while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++;
  return n;
}

/** Empareja las rutas del GEDCOM con los archivos elegidos: mismo nombre y, si se repite, la carpeta más parecida. */
export function matchFiles<F>(wanted: string[], files: { path: string; file: F }[]): Map<string, F> {
  const byName = new Map<string, { path: string[]; file: F }[]>();
  for (const f of files) {
    const path = parts(f.path);
    const name = path.at(-1);
    if (!name) continue;
    const list = byName.get(name) ?? [];
    list.push({ path, file: f.file });
    byName.set(name, list);
  }
  const out = new Map<string, F>();
  for (const w of wanted) {
    const path = parts(w);
    const options = byName.get(path.at(-1) ?? '') ?? [];
    const best = options.reduce<(typeof options)[number] | undefined>(
      (a, b) => (!a || commonTail(b.path, path) > commonTail(a.path, path) ? b : a),
      undefined,
    );
    if (best) out.set(w, best.file);
  }
  return out;
}

export function mediaFiles(tree: TreeData): string[] {
  const out = new Map<string, string>();
  for (const p of tree.people.values()) for (const m of p.media) if (m.file) out.set(photoKey(m.file), m.file);
  return [...out.values()];
}

export async function shrink(file: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  try {
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return await canvas.convertToBlob({ type: 'image/jpeg', quality: QUALITY });
  } finally {
    bitmap.close();
  }
}

export async function storePhoto(file: string, source: Blob): Promise<void> {
  await putPhoto({ file: photoKey(file), blob: await shrink(source), uploaded: false });
}

export interface LoadReport {
  loaded: number;
  /** Rutas del GEDCOM sin archivo en la carpeta. */
  missing: string[];
  /** Archivos que el navegador no sabe abrir como imagen. */
  unreadable: string[];
}

export async function loadFolder(tree: TreeData, files: File[], onProgress: (done: number, total: number) => void): Promise<LoadReport> {
  const wanted = mediaFiles(tree);
  const found = matchFiles(wanted, files.map((file) => ({ path: file.webkitRelativePath || file.name, file })));
  const report: LoadReport = { loaded: 0, missing: wanted.filter((w) => !found.has(w)), unreadable: [] };
  let done = 0;
  for (const [path, file] of found) {
    try {
      await storePhoto(path, file);
      report.loaded++;
    } catch {
      report.unreadable.push(path);
    }
    onProgress(++done, found.size);
  }
  return report;
}

async function objectPath(treeId: string, key: string): Promise<string> {
  // El bucket no admite tildes ni barras invertidas en los nombres.
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key)));
  return `${treeId}/${[...hash.slice(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('')}.jpg`;
}

/** Sube las fotos que solo están en este equipo. Devuelve cuántas subió. */
export async function uploadPhotos(client: SupabaseClient, treeId: string, tree: TreeData): Promise<number> {
  const files = new Map<string, Set<string>>();
  for (const p of tree.people.values()) {
    for (const m of p.media) {
      const k = photoKey(m.file);
      files.set(k, (files.get(k) ?? new Set()).add(m.file));
    }
  }
  let n = 0;
  for (const key of await photoKeys()) {
    const names = files.get(key);
    const photo = names && (await getPhoto(key));
    if (!photo || photo.uploaded) continue;
    const path = await objectPath(treeId, key);
    const up = await client.storage.from(PHOTO_BUCKET).upload(path, photo.blob, { upsert: true, contentType: 'image/jpeg' });
    if (up.error) throw up.error;
    const link = await client.from('media').update({ storage_path: path }).eq('tree_id', treeId).in('file', [...names]);
    if (link.error) throw link.error;
    await putPhoto({ ...photo, uploaded: true });
    n++;
  }
  return n;
}

/** La foto guardada aquí o, si no está, la del bucket (que queda guardada para verla sin conexión). */
export async function fetchPhoto(client: SupabaseClient, m: MediaLink): Promise<Blob | undefined> {
  const key = photoKey(m.file);
  const local = await getPhoto(key);
  if (local) return local.blob;
  if (!m.storagePath) return undefined;
  const { data } = await client.storage.from(PHOTO_BUCKET).download(m.storagePath);
  if (!data) return undefined;
  await putPhoto({ file: key, blob: data, uploaded: true });
  return data;
}
