import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { loadGedcomText, manyPeopleGedcom, primary } from './helpers';

// La copia local se lee por tramos: con más de un tramo no puede faltar, repetirse ni desordenarse nadie.
test('al reabrir un árbol grande están todas las personas, en el mismo orden', async ({ page }) => {
  await loadGedcomText(page, manyPeopleGedcom(4500));
  await expect(page.getByText('Guardando…')).toBeHidden({ timeout: 60_000 });

  const exported = async () => {
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Exportar GEDCOM' }).click();
    const text = await readFile(await (await download).path(), 'utf8');
    return text.split(/\r?\n/).filter((l) => l.startsWith('1 NAME Persona'));
  };

  await page.reload();
  await expect(primary(page)).toContainText('Persona1');
  const first = await exported();
  expect(first).toHaveLength(4500);
  expect(new Set(first).size).toBe(4500);

  await page.reload();
  await expect(primary(page)).toBeVisible();
  expect(await exported()).toEqual(first);
});
