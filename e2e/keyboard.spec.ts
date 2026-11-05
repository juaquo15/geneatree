import { expect, test, type Page } from '@playwright/test';
import { loadGedcomText, loadTree, manyPeopleGedcom, primary } from './helpers';

const dialog = (page: Page) => page.getByRole('dialog');

test('Enter sobre un botón enfocado pulsa el botón, no abre el editor', async ({ page }) => {
  await loadTree(page);
  await page.getByRole('button', { name: 'Letra más grande' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.app')).toHaveAttribute('style', /\* 1\.1\)/);
  await expect(dialog(page)).toBeHidden();

  await page.getByRole('button', { name: 'Pedigrí' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Pedigrí' })).toHaveAttribute('aria-current', 'true');
  await expect(dialog(page)).toBeHidden();
});

test('Buscar: escribir rápido y Enter abre el primer resultado de la consulta nueva', async ({ page }) => {
  await loadTree(page);
  await page.keyboard.press('Control+f');
  const search = page.getByLabel('Buscar', { exact: true });
  await search.fill('ficticio');
  await expect(dialog(page)).toContainText('2 resultados');
  await page.keyboard.press('ArrowDown');
  await search.fill('ejemplo');
  await page.keyboard.press('Enter');
  await expect(primary(page)).toContainText('María Ejemplo Prueba');
});

test.describe('con muchos resultados', () => {
  test.use({ viewport: { width: 900, height: 500 } });

  test.beforeEach(async ({ page }) => {
    await loadGedcomText(page, manyPeopleGedcom(80));
  });

  test('Buscar: las flechas mantienen visible el resultado resaltado', async ({ page }) => {
    await page.keyboard.press('Control+f');
    await page.getByLabel('Buscar', { exact: true }).fill('repetido');
    await expect(dialog(page)).toContainText('80 resultados');
    for (let i = 0; i < 30; i++) await page.keyboard.press('ArrowDown');
    const active = dialog(page).locator('li button.active');
    await expect(active).toContainText('Persona31 Repetido');
    await expect(active).toBeInViewport();
  });

  test('Selector de personas: las flechas mantienen visible el resultado resaltado', async ({ page }) => {
    await page.getByRole('button', { name: '＋ Agregar padre' }).click();
    await dialog(page).getByRole('button', { name: 'Elegir una persona existente…' }).click();
    await page.getByLabel('Buscar', { exact: true }).fill('repetido');
    for (let i = 0; i < 30; i++) await page.keyboard.press('ArrowDown');
    const active = dialog(page).getByRole('option', { selected: true });
    await expect(active).toContainText('Repetido');
    await expect(active).toBeInViewport();
  });
});

test('Familia: agregar hijo/a conserva los cambios sin guardar del matrimonio', async ({ page }) => {
  await loadTree(page);
  await page.getByRole('button', { name: 'Entendido' }).click();
  await page.locator('button.marriage').click();
  await page.getByLabel('Fecha de matrimonio', { exact: true }).fill('12 Feb 1951');
  await page.getByLabel('Lugar de matrimonio', { exact: true }).fill('Otro Pueblo');
  await page.getByLabel('Notas de la familia', { exact: true }).fill('Nota del matrimonio.');
  await dialog(page).getByRole('button', { name: '＋ Agregar hijo/a' }).click();
  await page.getByLabel('Nombres', { exact: true }).fill('Ana');
  await dialog(page).getByRole('button', { name: 'Guardar' }).click();
  await expect(dialog(page)).toBeHidden();
  await expect(page.locator('.children-list')).toContainText('Ana Ficticio Ejemplo');

  await page.locator('button.marriage').click();
  await expect(page.getByLabel('Fecha de matrimonio', { exact: true })).toHaveValue('12 Feb 1951');
  await expect(page.getByLabel('Lugar de matrimonio', { exact: true })).toHaveValue('Otro Pueblo');
  await expect(page.getByLabel('Notas de la familia', { exact: true })).toHaveValue('Nota del matrimonio.');
});
