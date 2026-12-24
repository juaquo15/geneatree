import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname } from 'node:path';

const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };

// Servidor propio: Playwright no intercepta la descarga del service worker.
test('F-63 avisa que hay una versión nueva y la instala al pulsar Actualizar', async ({ page }) => {
  let version = 'aaaaaaaaaaaa';
  const server = createServer((req, res) => {
    const path = new URL(req.url!, 'http://x').pathname.replace(/\/$/, '/index.html');
    try {
      const body = readFileSync(`dist${path}`);
      res.setHeader('Content-Type', TYPES[extname(path)] ?? 'application/octet-stream');
      res.end(path === '/sw.js' ? body.toString().replace(/geneatree-[0-9a-f]{12}/, `geneatree-${version}`) : body);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise<void>((r) => server.listen(0, 'localhost', r));
  try {
    const stored = () => page.evaluate(() => caches.keys());
    await page.goto(`http://localhost:${(server.address() as AddressInfo).port}/`);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    const update = page.getByRole('button', { name: 'Actualizar' });
    await expect(update).toHaveCount(0);

    version = 'bbbbbbbbbbbb';
    await page.reload();
    await expect.poll(stored).toContain('geneatree-bbbbbbbbbbbb');
    await page.reload();
    // Recargar no basta: la versión anterior sigue a cargo.
    expect(await stored()).toContain('geneatree-aaaaaaaaaaaa');
    // Otra ventana ya la activó: el botón de esta debe servir igual.
    const other = await page.context().newPage();
    await other.goto(page.url());
    await other.getByRole('button', { name: 'Actualizar' }).click();
    await expect(async () => expect(await stored()).toEqual(['geneatree-bbbbbbbbbbbb'])).toPass({ timeout: 10_000 });
    await expect(update).toBeVisible();
    await update.click();
    // La página se recarga sola: una consulta a mitad de la recarga falla y se repite.
    await expect(async () => expect(await stored()).toEqual(['geneatree-bbbbbbbbbbbb'])).toPass({ timeout: 10_000 });
    await expect(update).toHaveCount(0);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
