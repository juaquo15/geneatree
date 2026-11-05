import { expect, test, type Page } from '@playwright/test';

// Build con login obligatorio (puerto 4174). El servidor de Supabase se simula.
test.use({ baseURL: 'http://localhost:4174' });

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');

function session(email: string) {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const user = { id: '00000000-0000-0000-0000-000000000001', aud: 'authenticated', role: 'authenticated', email };
  return {
    access_token: `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: user.id, email, exp, role: 'authenticated' })}.sig`,
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: exp,
    refresh_token: 'refresh',
    user,
  };
}

/** Acepta solo ana@example.com / correcta. */
async function fakeSupabase(page: Page) {
  await page.route('**/auth/v1/token?grant_type=password', async (route) => {
    const body = route.request().postDataJSON() as { email: string; password: string };
    if (body.email === 'ana@example.com' && body.password === 'correcta') {
      await route.fulfill({ json: session(body.email) });
    } else {
      await route.fulfill({
        status: 400,
        json: { code: 'invalid_credentials', error_code: 'invalid_credentials', msg: 'Invalid login credentials' },
      });
    }
  });
  await page.route('**/auth/v1/logout*', (route) => route.fulfill({ status: 204 }));
}

async function login(page: Page, password: string, remember = true) {
  await page.getByLabel('Correo').fill('ana@example.com');
  await page.getByLabel('Contraseña').fill(password);
  const box = page.getByLabel('Recordarme en este equipo');
  if (remember) await box.check();
  else await box.uncheck();
  await page.getByRole('button', { name: 'Entrar' }).click();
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
