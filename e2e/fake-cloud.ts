import type { BrowserContext, Page, Route } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { importGedcom } from '../src/lib/gedcom/import';
import { conflictColumns, type Row, type Table } from '../src/lib/sync/plan';
import { toRows, type Rows } from '../src/lib/sync/toRows';
import { fixture } from './helpers';

// Supabase simulado: el subconjunto de PostgREST, Auth y Storage que usa la app, en memoria.
// Las reglas de verdad (RLS, triggers, claves) se prueban en tests/db contra Postgres.

const TREE = '10000000-0000-0000-0000-000000000001';
const USER = '00000000-0000-0000-0000-000000000001';
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');

export function session(email: string, id = USER) {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const user = { id, aud: 'authenticated', role: 'authenticated', email };
  return {
    access_token: `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: user.id, email, exp, role: 'authenticated' })}.sig`,
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: exp,
    refresh_token: 'refresh',
    user,
  };
}

const cmp = (a: unknown, b: unknown) => (typeof a === 'number' ? a - Number(b) : String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0);
const unquote = (s: string) => s.replace(/^"(.*)"$/, '$1');

export class FakeCloud {
  rows: Rows = toRows(TREE, importGedcom(readFileSync(fixture('familia-ficticia.ged'), 'utf8')));
  log: Row[] = [];
  objects = new Map<string, Buffer>();
  online = true;
  role: 'owner' | 'editor' | 'viewer' = 'owner';
  member = true;
  writes = 0;
  private nextId = 1;

  constructor() {
    for (const t of ['events', 'media'] as const) for (const r of this.rows[t]) r.id = this.uuid();
  }

  private uuid() {
    return `${(this.nextId++).toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`;
  }

  async attach(target: BrowserContext | Page) {
    await target.route('**/*.supabase.co/**', (route) => this.handle(route));
  }

  person(given: string): Row | undefined {
    return this.rows.persons.find((p) => p.given_names === given);
  }

  /** Un cambio hecho desde otro equipo. */
  change(table: Table, match: (r: Row) => boolean, set: Row) {
    for (const r of this.rows[table].filter(match)) this.write(table, r, set);
  }

  private write(table: Table, r: Row, set: Row) {
    const before = { ...r };
    Object.assign(r, set);
    this.record(table, before, { ...r });
  }

  private record(table: Table, before: Row | null, after: Row | null) {
    const r = (after ?? before)!;
    this.log.push({ id: this.log.length + 1, tree_id: TREE, table_name: table, row_key: r.id ?? `${r.family_id}/${r.person_id}`, before, after });
  }

  private async handle(route: Route) {
    if (!this.online) return route.abort('internetdisconnected');
    const req = route.request();
    const url = new URL(req.url());
    const method = req.method();
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body, headers: cors });
    if (method === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (url.pathname.startsWith('/auth/v1/token')) {
      const body = req.postDataJSON() as { email?: string; password?: string };
      if (body.password && body.password !== 'correcta') {
        return json({ code: 'invalid_credentials', error_code: 'invalid_credentials', msg: 'Invalid login credentials' }, 400);
      }
      return json(session(body.email ?? 'ana@example.com'));
    }
    if (url.pathname.startsWith('/auth/')) return route.fulfill({ status: 204, headers: cors });
    if (url.pathname.startsWith('/storage/v1/')) return this.storage(route, url, method, cors);

    const name = url.pathname.split('/').pop()!;
    const filters = [...url.searchParams].filter(([k]) => !['select', 'order', 'limit', 'offset', 'on_conflict', 'columns'].includes(k));
    const matches = (r: Row) =>
      filters.every(([col, f]) => {
        const [, op, arg] = /^(\w+)\.(.*)$/s.exec(f)!;
        const v = r[col];
        if (col === 'id' && (name === 'events' || name === 'media') && op !== 'in' && !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(arg!)) {
          throw new Error(`uuid no válido: ${arg}`);
        }
        if (op === 'eq') return String(v) === arg;
        if (op === 'in') return arg!.slice(1, -1).split(',').map(unquote).includes(String(v));
        if (op === 'gt') return cmp(v, arg) > 0;
        if (op === 'gte') return cmp(v, arg) >= 0;
        if (op === 'lt') return cmp(v, arg) < 0;
        throw new Error(`filtro no simulado: ${col}=${f}`);
      });

    if (method === 'GET') {
      const viewer = name.endsWith('_visible');
      if (name === 'tree_members') return json(this.member ? [{ tree_id: TREE, role: this.role }] : []);
      const table = (viewer ? name.slice(0, -8) : name) as Table;
      const all: Row[] = name === 'change_log' ? (this.role === 'owner' ? this.log : []) : this.role === 'viewer' && !viewer ? [] : this.rows[table];
      let out = all.filter(matches);
      const order = (url.searchParams.get('order') ?? '').split(',').filter(Boolean).map((o) => o.split('.'));
      out.sort((a, b) => order.reduce((n, [c, dir]) => n || cmp(a[c!], b[c!]) * (dir === 'desc' ? -1 : 1), 0));
      const offset = Number(url.searchParams.get('offset') ?? 0);
      out = out.slice(offset, offset + Number(url.searchParams.get('limit') ?? 1000));
      if (name === 'change_log') {
        out = out.map((r) => {
          const [b, a] = [r.before as Row | null, r.after as Row | null];
          return { ...r, bp: b?.person_id ?? null, bf: b?.family_id ?? null, ap: a?.person_id ?? null, af: a?.family_id ?? null };
        });
      }
      return json(out);
    }

    if (this.role === 'viewer') return json({ message: 'permission denied' }, 403);
    this.writes++;
    const table = name as Table;
    const rows = this.rows[table];
    if (method === 'POST') {
      const conflict = url.searchParams.get('on_conflict')?.split(',') ?? conflictColumns(table);
      for (const r of req.postDataJSON() as Row[]) {
        const old = r[conflict[0]!] === undefined ? undefined : rows.find((x) => conflict.every((c) => x[c] === r[c]));
        if (old) this.write(table, old, r);
        else {
          const fresh = { ...(table === 'events' || table === 'media' ? { id: this.uuid() } : {}), ...r };
          rows.push(fresh);
          this.record(table, null, { ...fresh });
        }
      }
      return json(null, 201);
    }
    for (const r of rows.filter(matches)) {
      if (method === 'PATCH') this.write(table, r, req.postDataJSON() as Row);
      else {
        rows.splice(rows.indexOf(r), 1);
        this.record(table, r, null);
      }
    }
    return route.fulfill({ status: 204, headers: cors });
  }

  private async storage(route: Route, url: URL, method: string, headers: Record<string, string>) {
    const path = decodeURIComponent(url.pathname.replace('/storage/v1/object/', '').replace(/^(authenticated|public)\//, ''));
    if (path.startsWith('list/')) {
      const bucket = path.slice(5);
      const names = [...this.objects.keys()].filter((k) => k.startsWith(`${bucket}/`)).map((k) => ({ name: k.split('/').pop() }));
      return route.fulfill({ json: names, headers });
    }
    if (method === 'GET') {
      const body = this.objects.get(path);
      return body ? route.fulfill({ body, contentType: 'image/jpeg', headers }) : route.fulfill({ status: 404, json: { message: 'no existe' }, headers });
    }
    // Como el bucket real: rechaza la parte cuyo tipo no está permitido (allowed_mime_types).
    const sent = route.request().postDataBuffer()?.toString('latin1') ?? '';
    const type = /name="contentType"\r\n\r\n([^\r]+)/.exec(sent)?.[1] ?? /filename="[^"]*"\r\nContent-Type: ([^\r]+)/i.exec(sent)?.[1];
    if (type !== (path.startsWith('respaldos/') ? 'application/gzip' : 'image/jpeg')) {
      return route.fulfill({ status: 415, json: { statusCode: '415', error: 'invalid_mime_type', message: `mime type ${type} is not supported` }, headers });
    }
    this.objects.set(path, route.request().postDataBuffer() ?? Buffer.alloc(0));
    return route.fulfill({ json: { Key: path, Id: 'x' }, headers });
  }
}

export async function login(page: Page, password = 'correcta', remember = true, email = 'ana@example.com') {
  await page.getByLabel('Correo').fill(email);
  await page.getByLabel('Contraseña').fill(password);
  await page.getByLabel('Recordarme en este equipo').setChecked(remember);
  await page.getByRole('button', { name: 'Entrar' }).click();
}
