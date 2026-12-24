import { expect, test, type Page } from '@playwright/test';
import { FakeCloud, login } from './fake-cloud';

test.use({ baseURL: 'http://localhost:4174' });

/** Una cuenta sin árbol en la nube. */
async function fakeSupabase(page: Page) {
  const cloud = new FakeCloud();
  cloud.member = false;
  await cloud.attach(page);
}

test('sin sesión solo se ve el formulario de entrada', async ({ page }) => {
  await fakeSupabase(page);
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Entrar' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Abrir archivo GEDCOM…' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /crear cuenta|registr/i })).toHaveCount(0);
});

test('contraseña incorrecta muestra el error y no entra', async ({ page }) => {
  await fakeSupabase(page);
  await page.goto('/');
  await login(page, 'mala');
  await expect(page.getByRole('alert')).toHaveText('Correo o contraseña incorrectos.');
  await expect(page.getByRole('button', { name: 'Abrir archivo GEDCOM…' })).toHaveCount(0);
});

test('con "Recordarme" la sesión sobrevive al recargar; Salir la termina', async ({ page }) => {
  await fakeSupabase(page);
  await page.goto('/');
  await login(page, 'correcta');
  await expect(page.getByRole('button', { name: 'Abrir archivo GEDCOM…' })).toBeVisible();
  await expect(page.getByText('ana@example.com')).toBeVisible();

  await page.reload();
  await expect(page.getByRole('button', { name: 'Abrir archivo GEDCOM…' })).toBeVisible();

  await page.getByRole('button', { name: 'Salir' }).click();
  await expect(page.getByRole('button', { name: 'Entrar' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Entrar' })).toBeVisible();
});

test('sin "Recordarme" la sesión no queda en localStorage', async ({ page }) => {
  await fakeSupabase(page);
  await page.goto('/');
  await login(page, 'correcta', false);
  await expect(page.getByRole('button', { name: 'Abrir archivo GEDCOM…' })).toBeVisible();
  const persisted = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('sb-')));
  expect(persisted).toEqual([]);
});
