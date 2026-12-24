import { expect, test, type Page } from '@playwright/test';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadGedcomText, loadTree, primary } from './helpers';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const dialog = (page: Page) => page.getByRole('dialog');

test('F-50 reportes: los cuatro muestran a la persona elegida', async ({ page }) => {
  await loadTree(page);
  const name = (await primary(page).locator('.name').innerText()).trim();
  await page.getByRole('button', { name: 'Imprimir', exact: true }).click();
  const sheet = page.getByRole('article', { name: 'Reporte' });
  for (const kind of ['Hoja de grupo familiar', 'Antepasados', 'Descendientes', 'Ficha individual']) {
    await page.getByRole('combobox', { name: 'Reporte' }).selectOption(kind);
    await expect(sheet.getByRole('heading', { name: kind })).toBeVisible();
    await expect(sheet).toContainText(name);
  }
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('.toolbar')).toBeHidden();
  await expect(sheet).toBeVisible();
  await page.emulateMedia({ media: 'screen' });
  await page.keyboard.press('Escape');
  await expect(primary(page)).toBeVisible();
});

test('F-51 historial: muestra qué cambió y sobrevive a recargar', async ({ page }) => {
  await loadTree(page);
  await primary(page).dblclick();
  await page.getByLabel('Apodo').fill('Pepe');
  await dialog(page).getByRole('button', { name: 'Guardar' }).click();
  await expect(page.getByText('Guardado ✓')).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: 'Historial' }).click();
  await expect(dialog(page)).toContainText('Apodo: (vacío) → Pepe');
});

test('F-52 agregar una foto a una persona; se ve en la ficha y en Familia, también al recargar', async ({ page }) => {
  await loadTree(page);
  await primary(page).dblclick();
  await page.getByLabel('Agregar foto').setInputFiles({ name: 'retrato.png', mimeType: 'image/png', buffer: PNG });
  await expect(dialog(page).getByRole('img', { name: 'retrato' })).toBeVisible();
  await dialog(page).getByRole('button', { name: 'Hacer principal' }).last().click();
  await dialog(page).getByRole('button', { name: 'Guardar' }).click();
  await expect(primary(page).locator('img')).toBeVisible();
  await expect(page.getByText('Guardado ✓')).toBeVisible();
  await page.reload();
  await expect(primary(page).locator('img')).toBeVisible();
});

test('F-53 cargar la carpeta de fotos de PAF', async ({ page }) => {
  await loadGedcomText(
    page,
    ['0 HEAD', '1 CHAR UTF-8', '0 @I1@ INDI', '1 NAME Ana /Prueba/', '1 OBJE', '2 FILE C:\\genes\\Ana.JPG', '1 OBJE', '2 FILE C:\\genes\\falta.jpg', '0 TRLR', ''].join('\n'),
  );
  const dir = await mkdtemp(join(tmpdir(), 'genes-'));
  await writeFile(join(dir, 'ana.jpg'), PNG);
  await page.getByRole('button', { name: 'Fotos', exact: true }).click();
  await dialog(page).locator('input[type=file]').setInputFiles(dir);
  await expect(dialog(page)).toContainText('Se cargaron 1 fotos.');
  await expect(dialog(page)).toContainText('No estaban en la carpeta: 1');
  await page.keyboard.press('Escape');
  await expect(primary(page).locator('img')).toBeVisible();
});

test('F-54 buscar por sonido, unir repetidos y unificar lugares', async ({ page }) => {
  await loadGedcomText(
    page,
    [
      '0 HEAD', '1 CHAR UTF-8',
      '0 @I1@ INDI', '1 NAME Rosa /Vásquez/', '1 SEX F', '1 BIRT', '2 DATE 1850', '2 PLAC Curicó', '1 NOTE nota uno',
      '0 @I2@ INDI', '1 NAME Rosa /Bazquez/', '1 SEX F', '1 BIRT', '2 DATE 1850', '2 PLAC curico', '1 NOTE nota dos',
      '0 TRLR', '',
    ].join('\n'),
  );
  await page.keyboard.press('Control+f');
  await page.getByLabel('Buscar', { exact: true }).fill('basques');
  await expect(dialog(page)).toContainText('0 resultados');
  await page.getByLabel(/suenan parecido/).check();
  await expect(dialog(page)).toContainText('2 resultados');
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Lugares' }).click();
  await dialog(page).getByRole('button', { name: /^Curicó/ }).click();
  await expect(dialog(page)).toContainText('No hay lugares para unificar.');
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Repetidos' }).click();
  await dialog(page).getByRole('button', { name: /RIN 1.*RIN 2/ }).click();
  await dialog(page).getByRole('button', { name: 'Unir y conservar esta (RIN 1)' }).click();
  await expect(dialog(page)).toContainText('No se encontraron');
  await page.keyboard.press('Escape');
  await primary(page).dblclick();
  await expect(page.getByLabel('Notas', { exact: true })).toHaveValue('nota uno\n\nnota dos');
});

test('F-55 instalable: manifest, iconos y guía disponibles sin conexión', async ({ page, context }) => {
  await loadTree(page);
  const manifest = await (await page.request.get('/manifest.webmanifest')).json();
  for (const i of manifest.icons) expect((await page.request.get(i.src)).ok()).toBe(true);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await context.setOffline(true);
  await page.reload();
  await expect(primary(page)).toBeVisible();
  await page.goto('/guia/');
  await expect(page.getByRole('heading', { name: /como en PAF/ })).toBeVisible();
});
