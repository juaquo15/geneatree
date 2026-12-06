import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

// Postgres en WASM (PGlite) con lo que Supabase aporta: el esquema `auth`, los
// roles anon/authenticated y los privilegios por defecto que concede a tablas
// y funciones nuevas. Después aplica las migraciones reales en orden.

const MIGRATIONS = fileURLToPath(new URL('../../supabase/migrations/', import.meta.url));

const PREAMBLE = `
  create schema auth;
  create table auth.users (id uuid primary key);
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create role anon nologin;
  create role authenticated nologin;
  grant usage on schema public, auth to anon, authenticated;
  grant execute on function auth.uid() to anon, authenticated;
  alter default privileges in schema public grant all on tables to anon, authenticated;
  alter default privileges in schema public grant all on functions to anon, authenticated;
`;

export async function freshDb(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(PREAMBLE);
  for (const f of readdirSync(MIGRATIONS).filter((n) => n.endsWith('.sql')).sort()) {
    await db.exec(readFileSync(MIGRATIONS + f, 'utf8'));
  }
  return db;
}

export type Q = (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;

/** Ejecuta como un usuario de la API (rol `authenticated` o `anon`); lo hecho se revierte. */
export function asUser<T>(
  db: PGlite,
  uid: string | null,
  fn: (q: Q) => Promise<T>,
  role: 'authenticated' | 'anon' = 'authenticated',
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.exec(`set local role ${role}`);
    if (uid) await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [uid]);
    const result = await fn(async (sql, params) => (await tx.query(sql, params)).rows as Record<string, unknown>[]);
    throw Object.assign(new Error('rollback'), { result });
  }).then(
    () => undefined as never,
    (e: { message: string; result?: T }) => {
      if (e.message === 'rollback' && 'result' in e) return e.result as T;
      throw e;
    },
  );
}

// PostgREST acepta JSON para columnas text[]; el driver de PGlite pide el literal de Postgres.
const TEXT_ARRAYS = new Set(['spouse_order']);
export const param = (v: unknown, col: string) => {
  if (v === null || typeof v !== 'object') return v;
  if (TEXT_ARRAYS.has(col)) return `{${(v as string[]).map((x) => `"${x}"`).join(',')}}`;
  return JSON.stringify(v);
};
