import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { loadTree } from './helpers';

test('Exportar GEDCOM descarga una copia que se puede volver a leer', async ({ page }) => {
  await loadTree(page);
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Exportar GEDCOM' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^geneatree-\d{4}-\d{2}-\d{2}\.ged$/);
  const text = (await readFile((await download.path())!, 'utf8')).replace(/^﻿/, '');
  expect(text).toContain('0 @I1@ INDI');
  expect(text).toContain('Juan Pablo /Ficticio/');
  expect(text.trimEnd().endsWith('0 TRLR')).toBe(true);
});
