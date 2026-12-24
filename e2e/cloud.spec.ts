import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { FakeCloud, login } from './fake-cloud';
import { fixture, primary } from './helpers';

// F-30–F-35: la app contra una nube simulada.
test.use({ baseURL: 'http://localhost:4174' });

const status = (page: Page) => page.locator('.toolbar .saved');
const SAVED = 'Guardado ✓ en la nube';

async function open(context: BrowserContext, cloud: FakeCloud): Promise<Page> {
  await cloud.attach(context);
  const page = await context.newPage();
  await page.goto('/');
  await login(page);
  await expect(primary(page)).toBeVisible();
  await expect(status(page)).toHaveText(SAVED);
  return page;
}

async function editNotes(page: Page, text: string) {
  await primary(page).dblclick();
  await page.getByLabel('Notas', { exact: true }).fill(text);
  await page.getByRole('dialog').getByRole('button', { name: 'Guardar' }).click();
}

const notesOf = (cloud: FakeCloud) => cloud.rows.persons.find((p) => p.rin === 1)!.notes;

test('F-30 al entrar baja el árbol y una edición llega a la nube', async ({ context }) => {
  const cloud = new FakeCloud();
  const page = await open(context, cloud);
  expect(cloud.writes).toBe(0);
  await expect(page.getByRole('button', { name: 'Importar…' })).toHaveCount(0);
  await editNotes(page, 'Nota de prueba');
  await expect(status(page)).toHaveText(SAVED);
  await expect.poll(() => notesOf(cloud)).toBe('Nota de prueba');
});

test('F-31 editar sin conexión, cerrar, reabrir sin conexión y sincronizar al volver', async ({ context }) => {
  const cloud = new FakeCloud();
  const page = await open(context, cloud);
  await page.evaluate(() => navigator.serviceWorker.ready);
  const before = notesOf(cloud);

  cloud.online = false;
  await context.setOffline(true);
  await editNotes(page, 'Escrita sin red');
  await expect(status(page)).toHaveText('Sin conexión — 1 cambio pendiente');

  await page.close();
  const again = await context.newPage();
  await again.goto('/');
  await expect(primary(again)).toBeVisible();
  await expect(status(again)).toHaveText('Sin conexión — 1 cambio pendiente');
  expect(notesOf(cloud)).toBe(before);

  cloud.online = true;
  await context.setOffline(false);
  await expect(status(again)).toHaveText(SAVED);
  expect(notesOf(cloud)).toBe('Escrita sin red');
});

test('F-32 un cambio hecho en otro equipo aparece aquí', async ({ context }) => {
  const cloud = new FakeCloud();
  const page = await open(context, cloud);
  cloud.change('persons', (p) => p.rin === 1, { given_names: 'Nombre Remoto' });
  await page.evaluate(() => dispatchEvent(new Event('online')));
  await expect(primary(page)).toContainText('Nombre Remoto');
});

test('F-33 conflicto: se conservan los campos distintos y gana lo escrito aquí en el mismo', async ({ context }) => {
  const cloud = new FakeCloud();
  const page = await open(context, cloud);
  cloud.online = false;
  await editNotes(page, 'local');
  cloud.change('persons', (p) => p.rin === 1, { notes: 'remota', nickname: 'Apodo remoto' });
  cloud.online = true;
  await page.evaluate(() => dispatchEvent(new Event('online')));
  await expect(status(page)).toHaveText(SAVED);
  await primary(page).dblclick();
  await expect(page.getByLabel('Notas', { exact: true })).toHaveValue('local');
  await expect(page.getByLabel('Apodo')).toHaveValue('Apodo remoto');
  expect(notesOf(cloud)).toBe('local');
});

test('F-34 un árbol local previo no se pisa: se pregunta y se descarga antes', async ({ context }) => {
  const cloud = new FakeCloud();
  cloud.member = false;
  await cloud.attach(context);
  const page = await context.newPage();
  await page.goto('/');
  await login(page);
  await page.locator('input[type=file]').setInputFiles(fixture('xss.ged'));
  await expect(primary(page)).toBeVisible();
  cloud.member = true;
  await page.reload();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Usar el árbol de la nube' }).click()]);
  expect(download.suggestedFilename()).toMatch(/\.ged$/);
  await expect(primary(page)).toContainText('Ficticio');
  await expect(status(page)).toHaveText(SAVED);
  expect(cloud.writes).toBe(0);
});

test('F-35 un lector no puede editar', async ({ context }) => {
  const cloud = new FakeCloud();
  cloud.role = 'viewer';
  const page = await open(context, cloud);
  await expect(page.getByRole('button', { name: '＋ Persona' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Agregar/ })).toHaveCount(0);
  await primary(page).dblclick();
  await expect(page.getByLabel('Notas', { exact: true })).toBeDisabled();
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Guardar' })).toHaveCount(0);
});

test('otra cuenta en el mismo equipo no ve el árbol si hay cambios sin enviar', async ({ context }) => {
  const cloud = new FakeCloud();
  const page = await open(context, cloud);
  cloud.online = false;
  await editNotes(page, 'pendiente');
  await expect(status(page)).toContainText('1 cambio pendiente');
  page.once('dialog', (d) => void d.accept());
  await Promise.all([page.waitForEvent('load'), page.getByRole('button', { name: 'Salir' }).click()]);
  await expect(page.getByRole('button', { name: 'Entrar' })).toBeVisible();
  await page.evaluate(() => new Promise<void>((resolve) => {
    // El vínculo guardado pasa a ser de otra persona.
    indexedDB.open('geneatree').onsuccess = (e) => {
      const t = (e.target as IDBOpenDBRequest).result.transaction('meta', 'readwrite');
      const s = t.objectStore('meta');
      s.get('cloud').onsuccess = (g) => s.put({ ...(g.target as IDBRequest).result, userId: 'otra', email: 'otra@example.com' }, 'cloud');
      t.oncomplete = () => resolve();
    };
  }));
  cloud.online = true;
  await login(page);
  await expect(page.getByRole('heading', { name: 'Hay cambios de otra cuenta sin enviar' })).toBeVisible();
  await expect(primary(page)).toHaveCount(0);
});

test('respaldo semanal: sube un GEDCOM comprimido al bucket privado', async ({ context }) => {
  const cloud = new FakeCloud();
  await open(context, cloud);
  await expect.poll(() => [...cloud.objects.keys()]).toEqual([expect.stringMatching(/^respaldos\/.*\/\d{4}-\d{2}-\d{2}\.ged\.gz$/)]);
});

test('una segunda ventana espera su turno y puede tomar el control', async ({ context }) => {
  const cloud = new FakeCloud();
  const first = await open(context, cloud);
  const second = await context.newPage();
  await second.goto('/');
  await expect(second.getByRole('heading', { name: 'GeneaTree ya está abierto' })).toBeVisible();
  await second.getByRole('button', { name: 'Usar en esta ventana' }).click();
  await expect(primary(second)).toBeVisible();
  await expect(first.getByRole('heading', { name: 'GeneaTree ya está abierto' })).toBeVisible();
});

test('F-64 guardar en el editor no pisa lo que llegó de otro equipo mientras estaba abierto', async ({ context }) => {
  const cloud = new FakeCloud();
  const page = await open(context, cloud);
  let release = () => {};
  const gate = new Promise<void>((r) => (release = r));
  await page.route('**/rest/v1/change_log*', async (route) => {
    await gate;
    await route.fallback();
  });
  cloud.change('persons', (p) => p.rin === 1, { surname: 'Remoto' });
  const asked = page.waitForRequest('**/rest/v1/change_log*');
  await page.evaluate(() => dispatchEvent(new Event('online')));
  await asked;
  await primary(page).dblclick();
  await page.getByLabel('Notas', { exact: true }).fill('escrita aquí');
  release();
  await expect(primary(page)).toContainText('Remoto');
  await page.getByRole('dialog').getByRole('button', { name: 'Guardar' }).click();
  await expect.poll(() => notesOf(cloud)).toBe('escrita aquí');
  expect(cloud.rows.persons.find((p) => p.rin === 1)!.surname).toBe('Remoto');
});

test('F-65 si el navegador no deja abrir la copia local se explica, no queda en "Abriendo…"', async ({ context }) => {
  const cloud = new FakeCloud();
  await cloud.attach(context);
  const page = await context.newPage();
  await page.addInitScript(() => {
    IDBFactory.prototype.open = () => {
      throw new Error('bloqueado');
    };
  });
  await page.goto('/');
  await login(page);
  await expect(page.getByRole('alert')).toContainText('No se pudo abrir');
  await expect(page.getByRole('button', { name: 'Volver a intentar' })).toBeVisible();
});

test('F-66 Salir con cambios sin enviar pregunta antes', async ({ context }) => {
  const cloud = new FakeCloud();
  const page = await open(context, cloud);
  cloud.online = false;
  await editNotes(page, 'sin enviar');
  let asked = '';
  page.on('dialog', (d) => {
    asked = d.message();
    void d.dismiss();
  });
  await page.getByRole('button', { name: 'Salir' }).click();
  await expect.poll(() => asked).toContain('1 cambio');
  await expect(primary(page)).toBeVisible();
});

test('F-70 al traspasar el árbol, el equipo del dueño anterior sigue recibiendo cambios', async ({ context }) => {
  const cloud = new FakeCloud();
  const page = await open(context, cloud);
  cloud.role = 'editor';
  cloud.change('persons', (p) => p.rin === 1, { given_names: 'Escrito Por El Nuevo' });
  await page.reload();
  await expect(primary(page)).toContainText('Escrito Por El Nuevo');
  await expect(status(page)).toHaveText(SAVED);

  // Y al revés: quien pasa a ser dueño empieza a seguir el historial.
  cloud.role = 'owner';
  await page.reload();
  await expect(status(page)).toHaveText(SAVED);
  cloud.change('persons', (p) => p.rin === 1, { given_names: 'Segundo Cambio' });
  await page.evaluate(() => dispatchEvent(new Event('online')));
  await expect(primary(page)).toContainText('Segundo Cambio');
});
