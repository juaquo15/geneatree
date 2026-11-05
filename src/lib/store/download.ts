import { exportGedcom } from '../gedcom/export';
import type { TreeData } from '../model/types';

export function gedcomFilename(now: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `geneatree-${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}.ged`;
}

export function downloadGedcom(tree: TreeData, now = new Date()): void {
  // El BOM hace que PAF y el Bloc de notas reconozcan el UTF-8.
  const blob = new Blob(['﻿', exportGedcom(tree, { now })], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = gedcomFilename(now);
  document.body.append(a);
  a.click();
  a.remove();
  // Revocar de inmediato puede cancelar la descarga en algunos navegadores.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
