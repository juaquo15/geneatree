import { readFileSync } from 'node:fs';
import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { importGedcom } from '../../src/lib/gedcom/import';
import { addPerson, applyState, deletePerson, EditTx, invert, linkChild, restoreDeleted, setEvent, unlinkChild, type Change } from '../../src/lib/model/edit';
import type { Person, TreeData } from '../../src/lib/model/types';
import { pull, push, rebuild, settle, track, type Outbox } from '../../src/lib/sync/engine';
import { fromRows } from '../../src/lib/sync/fromRows';
import { applyPlan, planSync, TABLES, type Sink, type Table } from '../../src/lib/sync/plan';
import { emptyRows, type Remote } from '../../src/lib/sync/remote';
import { toRows, type Rows } from '../../src/lib/sync/toRows';
import { freshDb, sqlSink, type Q } from './setup';

// Dos equipos del mismo dueño contra el esquema real, con RLS y triggers.

const OWNER = '00000000-0000-0000-0000-00000000000a';
const TREE = '10000000-0000-0000-0000-000000000001';
const fixture = readFileSync(new URL('../fixtures/familia-ficticia.ged', import.meta.url), 'utf8');

let db: PGlite;
let clock = 0;
const now = () => new Date(Date.UTC(2026, 11, 1) + clock++ * 1000).toISOString();

const asOwner = <T>(fn: (q: Q) => Promise<T>): Promise<T> =>
  db.transaction(async (tx) => {
    await tx.exec('set local role authenticated');
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [OWNER]);
    return fn(async (sql, params) => (await tx.query(sql, params)).rows as Record<string, unknown>[]);
  });

function sqlRemote(): Remote {
  const sink: Sink = {
    insert: (...a) => asOwner((q) => sqlSink(q).insert(...a)),
    upsert: (...a) => asOwner((q) => sqlSink(q).upsert(...a)),
    patch: (...a) => asOwner((q) => sqlSink(q).patch(...a)),
    remove: (...a) => asOwner((q) => sqlSink(q).remove(...a)),
  };
  const numberCol = { persons: 'rin', families: 'mrin' } as const;
  return {
    ...sink,
    readAll: () =>
      asOwner(async (q) => {
        const out = emptyRows();
        for (const t of TABLES) out[t] = await q(`select * from public.${t} where tree_id = $1`, [TREE]);
        return out;
      }),
    readSome: (people, families) =>
      asOwner(async (q) => {
        const get = (t: Table, cond: string) => q(`select * from public.${t} where tree_id = $1 and (${cond}) and ($2::text[] is not null and $3::text[] is not null)`, [TREE, people, families]);
        const byBoth = 'person_id = any($2) or family_id = any($3)';
        return {
          persons: await get('persons', 'id = any($2)'),
          families: await get('families', 'id = any($3)'),
          family_children: await get('family_children', byBoth),
          events: await get('events', byBoth),
          media: await get('media', 'person_id = any($2)'),
        } as Rows;
      }),
    logHead: async () => Number((await asOwner((q) => q('select coalesce(max(id), 0) n from public.change_log where tree_id = $1', [TREE])))[0]!.n),
    logSince: (cursor, limit) =>
      asOwner(async (q) =>
        (
          await q(
            `select id, table_name, row_key, coalesce(after, before)->>'person_id' p, coalesce(after, before)->>'family_id' f
             from public.change_log where tree_id = $1 and id > $2 order by id limit $3`,
            [TREE, cursor, limit],
          )
        ).map((r) => ({
          id: Number(r.id),
          table: r.table_name as Table,
          personId: (r.table_name === 'persons' ? r.row_key : r.p) as string,
          familyId: (r.table_name === 'families' ? r.row_key : r.f) as string,
        })),
      ),
    holders: (table, numbers) =>
      asOwner(async (q) =>
        (await q(`select id, ${numberCol[table]} n, deleted_at from public.${table} where tree_id = $1 and ${numberCol[table]} = any($2)`, [TREE, numbers])).map(
          (r) => ({ id: r.id as string, number: r.n as number, deleted: r.deleted_at != null }),
        ),
      ),
    range: async (table) => (await asOwner((q) => q(`select min(${numberCol[table]}), max(${numberCol[table]}) from public.${table} where tree_id = $1`, [TREE])))[0] as { min: number; max: number },
  };
}

class Device {
  tree!: TreeData;
  outbox: Outbox = new Map();
  cursor = 0;
  constructor(readonly remote: Remote = sqlRemote()) {}

  async download() {
    this.cursor = await this.remote.logHead();
    this.tree = rebuild(await this.remote.readAll(), this.tree, this.outbox);
    return this;
  }
  edit<T>(fn: (tx: EditTx) => T): { result: T; change: Change } {
    const tx = new EditTx(this.tree, 'prueba');
    const result = fn(tx);
    const change = tx.commit();
    track(this.outbox, change);
    return { result, change };
  }
  undo(change: Change) {
    const inverse = invert(change, 'deshacer');
    applyState(this.tree, inverse.after);
    track(this.outbox, inverse);
  }
  async pull() {
    const r = await pull(this.remote, () => this.tree, this.outbox, this.cursor);
    if (r.kind === 'partial') this.cursor = r.cursor;
    return r;
  }
  async push() {
    const r = await push(this.remote, TREE, () => this.tree, this.outbox, now());
    settle(this.outbox, r);
    return r;
  }
  async sync() {
    await this.pull();
    if (this.outbox.size) await this.push();
    await this.pull();
  }
  get(name: string): Person {
    return [...this.tree.people.values()].find((p) => p.givenNames === name)!;
  }
}

/** El árbol sin lo que no viaja igual: el orden de Map y la fecha de cambio. */
const shape = (t: TreeData) => ({
  people: [...t.people.values()].sort((a, b) => (a.id < b.id ? -1 : 1)).map(({ changedAt: _, ...p }) => p),
  families: [...t.families.values()].sort((a, b) => (a.id < b.id ? -1 : 1)).map(({ changedAt: _, ...f }) => f),
});

const expectSame = async (...devices: Device[]) => {
  const cloud = shape(fromRows(await sqlRemote().readAll()));
  for (const d of devices) expect(shape(d.tree)).toEqual(cloud);
};

beforeAll(async () => {
  db = await freshDb();
}, 60_000);

beforeEach(async () => {
  await db.exec(`
    truncate auth.users, public.trees cascade;
    insert into auth.users (id) values ('${OWNER}');
    insert into public.trees (id, name) values ('${TREE}', 'Prueba');
    insert into public.tree_members (tree_id, user_id, role) values ('${TREE}', '${OWNER}', 'owner');
  `);
  await applyPlan(planSync(emptyRows(), toRows(TREE, importGedcom(fixture))), sqlRemote(), now());
});

afterAll(async () => {
  await db.close();
});

describe('sincronización entre equipos', () => {
  it('bajar el árbol da el mismo modelo que importar el GEDCOM', async () => {
    const a = await new Device().download();
    const want = importGedcom(fixture);
    const clean = (t: TreeData) => JSON.parse(JSON.stringify(shape(t), (_, v) => (v === false ? undefined : v)));
    expect(clean(a.tree)).toEqual(clean(want));
  });

  it('una edición llega al otro equipo y no queda nada pendiente', async () => {
    const [a, b] = [await new Device().download(), await new Device().download()];
    a.edit((tx) => {
      const p = tx.person(a.get('Pedro').id);
      p.notes = 'Nota nueva';
      setEvent(p.events, 'DEAT', '3 May 1900', 'Talca');
    });
    await a.sync();
    expect(a.outbox.size).toBe(0);
    await b.pull();
    expect(b.get('Pedro').notes).toBe('Nota nueva');
    expect(b.get('Pedro').events.find((e) => e.type === 'DEAT')?.place).toBe('Talca');
    await expectSame(a, b);
  });

  it('agregar un hijo, quitarlo y borrar personas se refleja con sus vínculos', async () => {
    const [a, b] = [await new Device().download(), await new Device().download()];
    const fam = [...a.tree.families.values()].find((f) => f.childIds.length)!;
    const { result: id } = a.edit((tx) => {
      const n = addPerson(tx, { sex: 'F', givenNames: 'Nueva' });
      linkChild(tx, n, fam.husbandId!, fam.id);
      return n;
    });
    await a.sync();
    await b.pull();
    expect(b.tree.families.get(fam.id)!.childIds).toContain(id);
    expect(b.tree.people.get(id)!.parents.map((l) => l.familyId)).toEqual([fam.id]);
    b.edit((tx) => unlinkChild(tx, fam.id, id));
    b.edit((tx) => deletePerson(tx, b.get('Pedro').id));
    await b.sync();
    await a.pull();
    expect(a.get('Pedro')).toBeUndefined();
    expect(a.tree.families.get(fam.id)!.childIds).not.toContain(id);
    await expectSame(a, b);
  });

  it('borrar y deshacer después de sincronizar recupera a la persona con sus eventos y vínculos', async () => {
    const [a, b] = [await new Device().download(), await new Device().download()];
    const before = shape(a.tree);
    const { change } = a.edit((tx) => deletePerson(tx, a.get('Pedro').id));
    await a.sync();
    a.undo(change);
    await a.sync();
    await b.pull();
    expect(shape(b.tree)).toEqual(before);
    await expectSame(a, b);
  });

  it('restaurar desde la papelera después de sincronizar', async () => {
    const a = await new Device().download();
    const pedro = a.get('Pedro').id;
    const { change } = a.edit((tx) => deletePerson(tx, pedro));
    await a.sync();
    a.edit((tx) => restoreDeleted(tx, change));
    await a.sync();
    expect(a.get('Pedro').parents.length).toBe(1);
    await expectSame(a, await new Device().download());
  });

  it('conflicto: los campos distintos se conservan y en el mismo campo gana el último en enviar', async () => {
    const [a, b] = [await new Device().download(), await new Device().download()];
    const id = a.get('Pedro').id;
    a.edit((tx) => {
      const p = tx.person(id);
      p.nickname = 'Perico';
      p.notes = 'desde A';
      setEvent(p.events, 'DEAT', '1950', 'Linares');
    });
    b.edit((tx) => {
      const p = tx.person(id);
      p.title = 'Don';
      p.notes = 'desde B';
      setEvent(p.events, 'BURI', '1951', 'Curicó');
    });
    await a.sync();
    await b.sync();
    await a.sync();
    const p = a.tree.people.get(id)!;
    expect([p.nickname, p.title, p.notes]).toEqual(['Perico', 'Don', 'desde B']);
    expect(p.events.map((e) => e.type)).toEqual(expect.arrayContaining(['DEAT', 'BURI']));
    await expectSame(a, b);
    // El valor pisado queda en la bitácora.
    const log = await db.query(`select 1 from public.change_log where row_key = $1 and before->>'notes' = 'desde A'`, [id]);
    expect(log.rows.length).toBeGreaterThan(0);
  });

  it('dos equipos agregan un hijo cada uno sin conexión: quedan los dos y con RIN distintos', async () => {
    const [a, b] = [await new Device().download(), await new Device().download()];
    const fam = [...a.tree.families.values()].find((f) => f.childIds.length)!;
    for (const [d, name] of [[a, 'HijaA'], [b, 'HijaB']] as const) {
      d.edit((tx) => linkChild(tx, addPerson(tx, { sex: 'F', givenNames: name }), fam.husbandId!, fam.id));
    }
    expect(a.get('HijaA').rin).toBe(b.get('HijaB').rin);
    await a.sync();
    await b.sync();
    await a.sync();
    expect(a.tree.families.get(fam.id)!.childIds).toEqual(expect.arrayContaining([a.get('HijaA').id, a.get('HijaB').id]));
    expect(a.get('HijaA').rin).not.toBe(a.get('HijaB').rin);
    await expectSame(a, b);
  });

  it('una persona nueva puede reutilizar el RIN de una retirada, y ésta todavía se puede restaurar', async () => {
    const a = await new Device().download();
    const lastRin = Math.max(...[...a.tree.people.values()].map((p) => p.rin));
    const last = [...a.tree.people.values()].find((p) => p.rin === lastRin)!;
    const { change } = a.edit((tx) => deletePerson(tx, last.id));
    await a.sync();
    a.edit((tx) => addPerson(tx, { givenNames: 'Reemplazo' }));
    expect(a.get('Reemplazo').rin).toBe(lastRin);
    await a.sync();
    a.edit((tx) => restoreDeleted(tx, change));
    await a.sync();
    expect(a.tree.people.has(last.id)).toBe(true);
    expect(new Set([...a.tree.people.values()].map((p) => p.rin)).size).toBe(a.tree.people.size);
    await expectSame(a, await new Device().download());
  });

  it('un envío cortado a medias termina en el siguiente intento', async () => {
    const real = sqlRemote();
    let left = 2;
    const cut = <A extends unknown[]>(fn: (...a: A) => Promise<void>) => async (...a: A) => {
      if (left-- <= 0) throw new Error('corte');
      return fn(...a);
    };
    const a = await new Device({ ...real, insert: cut(real.insert), upsert: cut(real.upsert) }).download();
    a.edit((tx) => {
      const n = addPerson(tx, { sex: 'F', givenNames: 'Cortada' });
      setEvent(tx.person(n).events, 'BIRT', '1900', 'Osorno');
      linkChild(tx, n, a.get('Pedro').id);
    });
    await expect(a.sync()).rejects.toThrow('corte');
    expect(a.outbox.size).toBeGreaterThan(0);
    left = Infinity;
    await a.sync();
    expect(a.outbox.size).toBe(0);
    await expectSame(a, await new Device().download());
  });

  it('lo editado mientras se envía sigue pendiente y no se pierde', async () => {
    const real = sqlRemote();
    let once = true;
    const a: Device = new Device({
      ...real,
      async upsert(...args) {
        if (once) {
          once = false;
          a.edit((tx) => void (tx.person(a.get('Pedro').id).nickname = 'Durante'));
        }
        return real.upsert(...args);
      },
    });
    await a.download();
    a.edit((tx) => void (tx.person(a.get('Pedro').id).notes = 'Antes'));
    await a.push();
    expect(a.outbox.size).toBe(1);
    await a.sync();
    expect(a.outbox.size).toBe(0);
    const p = (await new Device().download()).get('Pedro');
    expect([p.notes, p.nickname]).toEqual(['Antes', 'Durante']);
  });

  it('bajar todo de nuevo conserva lo pendiente', async () => {
    const a = await new Device().download();
    a.edit((tx) => void (tx.person(a.get('Pedro').id).notes = 'Pendiente'));
    a.edit((tx) => addPerson(tx, { givenNames: 'Suelta' }));
    await a.download();
    expect(a.get('Pedro').notes).toBe('Pendiente');
    expect(a.get('Suelta')).toBeDefined();
    await a.sync();
    await expectSame(a);
  });
});
