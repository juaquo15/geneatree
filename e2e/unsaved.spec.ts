import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { loadGedcomText, loadTree, primary } from './helpers';

const notes = (page: Page) => page.getByLabel('Notas', { exact: true });

async function openWithNote(page: Page) {
  await loadTree(page);
  await primary(page).dblclick();
  await notes(page).fill('Una nota larga');
}

test('F-60 Esc con cambios sin guardar pregunta antes de descartar', async ({ page }) => {
  await openWithNote(page);
  // Varias veces seguidas: Chrome cierra el diálogo por su cuenta si solo se atiende `cancel`.
  for (let i = 0; i < 3; i++) await page.keyboard.press('Escape');
  await expect(notes(page)).toHaveValue('Una nota larga');
  await page.getByRole('button', { name: 'Seguir editando' }).click();
  await page.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await primary(page).dblclick();
  await expect(notes(page)).toHaveValue('Una nota larga');
});

test('F-61 se puede descartar, y sin cambios Esc cierra de inmediato', async ({ page }) => {
  await openWithNote(page);
  await page.getByRole('button', { name: 'Cancelar' }).click();
  await page.getByRole('button', { name: 'Descartar cambios' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await primary(page).dblclick();
  await expect(notes(page)).not.toHaveValue('Una nota larga');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('F-62 cancelar el selector de fotos no cierra el editor', async ({ page }) => {
  await openWithNote(page);
  // El evento que emite Chrome al cancelar el selector de archivos.
  await page.getByLabel('Agregar foto').dispatchEvent('cancel', { bubbles: true });
  await expect(notes(page)).toHaveValue('Una nota larga');
  await expect(page.getByRole('button', { name: 'Seguir editando' })).toHaveCount(0);
});

test('F-67 agregar un evento no borra los que solo tienen datos sin interpretar', async ({ page }) => {
  await loadGedcomText(page, ['0 HEAD', '0 @I1@ INDI', '1 NAME Ana /Soto/', '1 RESI', '2 ADDR Calle Uno', '1 BAPM Y', '0 TRLR'].join('\n'));
  await primary(page).dblclick();
  await page.getByRole('button', { name: '＋ Otro evento' }).click();
  await page.getByLabel('Lugar o descripción').last().fill('Carpintera');
  await page.getByRole('button', { name: 'Guardar', exact: true }).click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Exportar GEDCOM' }).click()]);
  const text = readFileSync(await download.path(), 'utf8');
  expect(text).toContain('ADDR Calle Uno');
  expect(text).toContain('1 BAPM');
  expect(text).toContain('Carpintera');
});

test('F-68 quitar a alguien de la familia conserva lo escrito sin guardar', async ({ page }) => {
  await loadGedcomText(
    page,
    ['0 HEAD', '0 @I1@ INDI', '1 NAME Ana /Soto/', '1 SEX F', '1 FAMS @F1@', '0 @I2@ INDI', '1 NAME Luis /Soto/', '1 FAMC @F1@', '0 @F1@ FAM', '1 WIFE @I1@', '1 CHIL @I2@', '0 TRLR'].join('\n'),
  );
  await page.locator('.marriage, [title*="matrimonio" i]').first().click();
  await page.getByLabel('Notas de la familia').fill('nota de familia');
  await page.getByRole('button', { name: 'Quitar', exact: true }).click();
  await expect(page.getByLabel('Notas de la familia')).toHaveValue('nota de familia');
});

test('F-69 una ventana que perdió el turno no sigue guardando', async ({ context }) => {
  const a = await context.newPage();
  await loadTree(a);
  await primary(a).dblclick();
  await notes(a).fill('texto de A');
  a.on('dialog', (d) => void d.dismiss()); // "Cancelar" en el aviso de salir
  const b = await context.newPage();
  await b.goto('/');
  await b.getByRole('button', { name: 'Usar en esta ventana' }).click();
  await expect(primary(b)).toBeVisible();
  await a.bringToFront();
  await expect(notes(a)).toHaveValue('texto de A');
  await a.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(a.getByRole('alert')).toContainText('otra ventana');
  await expect(notes(a)).toHaveValue('texto de A');
});
