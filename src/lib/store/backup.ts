// Respaldo semanal: el árbol en GEDCOM comprimido, en el bucket privado `respaldos`.

import type { SupabaseClient } from '@supabase/supabase-js';
import { exportGedcom } from '../gedcom/export';
import type { TreeData } from '../model/types';

const BUCKET = 'respaldos';
const KEEP = 12;

// El tipo va en el Blob: storage-js ignora `contentType` con un Blob y el bucket solo admite application/gzip.
const gzip = (text: string): Promise<Blob> =>
  new Response(new Blob(['﻿', text]).stream().pipeThrough(new CompressionStream('gzip')), {
    headers: { 'Content-Type': 'application/gzip' },
  }).blob();

export async function uploadBackup(client: SupabaseClient, treeId: string, tree: TreeData, now = new Date()): Promise<void> {
  const files = client.storage.from(BUCKET);
  const name = `${now.toISOString().slice(0, 10)}.ged.gz`;
  const up = await files.upload(`${treeId}/${name}`, await gzip(exportGedcom(tree, { now })), { upsert: true });
  if (up.error) throw up.error;
  const { data } = await files.list(treeId, { limit: 1000 });
  const old = (data ?? [])
    .map((f) => f.name)
    .filter((n) => /^\d{4}-\d{2}-\d{2}\.ged\.gz$/.test(n))
    .sort()
    .slice(0, -KEEP);
  if (old.length) await files.remove(old.map((n) => `${treeId}/${n}`));
}
