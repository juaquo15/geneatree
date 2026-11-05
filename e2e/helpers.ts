import { expect, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';

export const fixture = (name: string) =>
  fileURLToPath(new URL(`../tests/fixtures/${name}`, import.meta.url));

/** Abre la app vacía y carga un GEDCOM ficticio por el selector de archivo. */
export async function loadTree(page: Page, file = 'familia-ficticia.ged') {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Abrir archivo GEDCOM…' })).toBeVisible();
  await page.locator('input[type=file]').setInputFiles(fixture(file));
  await expect(page.getByRole('navigation', { name: 'Vistas' })).toBeVisible();
}

/** GEDCOM ficticio de `n` personas sin parientes que comparten apellido. */
export function manyPeopleGedcom(n: number) {
  const people = Array.from({ length: n }, (_, i) => `0 @I${i + 1}@ INDI\n1 NAME Persona${i + 1} /Repetido/\n1 SEX M`);
  return ['0 HEAD', '1 CHAR UTF-8', ...people, '0 TRLR', ''].join('\n');
}

export async function loadGedcomText(page: Page, text: string) {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Abrir archivo GEDCOM…' })).toBeVisible();
  await page.locator('input[type=file]').setInputFiles({ name: 'generado.ged', mimeType: 'text/plain', buffer: Buffer.from(text) });
  await expect(page.getByRole('navigation', { name: 'Vistas' })).toBeVisible();
}

export const primary =(page: Page) => page.locator('.primary [data-person]');
