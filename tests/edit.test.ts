import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { importGedcom } from '../src/lib/gedcom/import';
import {
  addPerson,
  applyState,
  deletePerson,
  EditTx,
  invert,
  linkChild,
  linkParent,
  linkSpouse,
  moveChild,
  restoreDeleted,
  setEvent,
  sortChildren,
  unlinkChild,
  unlinkSpouse,
} from '../src/lib/model/edit';
import type { TreeData } from '../src/lib/model/types';

const text = readFileSync(new URL('./fixtures/familia-ficticia.ged', import.meta.url), 'utf8');
let t: TreeData;
const rin = (n: number) => [...t.people.values()].find((p) => p.rin === n)!;

/** Verifica que todos los vínculos sean bidireccionales. */
function assertConsistent(tree: TreeData) {
  for (const f of tree.families.values()) {
    for (const id of [f.husbandId, f.wifeId]) {
      if (id) expect(tree.people.get(id)?.spouseFamilies).toContain(f.id);
    }
    for (const c of f.childIds) expect(tree.people.get(c)?.parents.map((l) => l.familyId)).toContain(f.id);
  }
  for (const p of tree.people.values()) {
    for (const l of p.parents) expect(tree.families.get(l.familyId)?.childIds).toContain(p.id);
    for (const fid of p.spouseFamilies) {
      const f = tree.families.get(fid)!;
      expect([f.husbandId, f.wifeId]).toContain(p.id);
    }
  }
}

beforeEach(() => {
  t = importGedcom(text);
  // la referencia rota del fixture (@I99@) se descarta al importar
});

describe('EditTx', () => {
  it('guarda antes/después y no altera el árbol hasta commit', () => {
    const tx = new EditTx(t, 'editar');
    tx.person(rin(1).id).givenNames = 'Cambiado';
    expect(rin(1).givenNames).toBe('Juan Pablo');
    const c = tx.commit();
    expect(rin(1).givenNames).toBe('Cambiado');
    expect(c.before.people[0]![1]!.givenNames).toBe('Juan Pablo');
    expect(c.after.people[0]![1]!.givenNames).toBe('Cambiado');
  });

  it('lo que se toca sin cambiar no queda en el registro', () => {
    const tx = new EditTx(t, 'nada');
    tx.person(rin(1).id).givenNames = 'Juan Pablo';
    const c = tx.commit();
    expect(c.after.people).toEqual([]);
  });

  it('deshacer restaura exactamente el estado anterior', () => {
    const byId = () => [...t.people.values()].sort((a, b) => a.id.localeCompare(b.id));
    const snapshot = structuredClone(byId());
    const tx = new EditTx(t, 'varios');
    const id = addPerson(tx, { givenNames: 'Nuevo', sex: 'M' });
    linkParent(tx, rin(2).id, id, 'father');
    deletePerson(tx, rin(3).id);
    const c = tx.commit();
    applyState(t, invert(c, 'deshacer').after);
    expect(byId()).toEqual(snapshot);
    assertConsistent(t);
  });
});

describe('operaciones', () => {
  it('nuevas personas reciben RIN consecutivo', () => {
    const tx = new EditTx(t, 'a');
    const a = addPerson(tx);
    const b = addPerson(tx);
    tx.commit();
    expect(t.people.get(a)!.rin).toBe(6);
    expect(t.people.get(b)!.rin).toBe(7);
  });

  it('setEvent crea, interpreta, actualiza y elimina eventos', () => {
    const tx = new EditTx(t, 'e');
    const p = tx.person(rin(5).id);
    setEvent(p.events, 'BIRT', 'Por 1792', 'Lugar');
    expect(p.events[0]).toMatchObject({ type: 'BIRT', place: 'Lugar', date: { qualifier: 'about', year: 1792 } });
    setEvent(p.events, 'BIRT', '', 'Lugar');
    expect(p.events[0]!.date).toBeUndefined();
    setEvent(p.events, 'BIRT', '', '');
    expect(p.events).toHaveLength(0);
  });

  it('agregar padre a quien no tiene padres crea la familia', () => {
    const tx = new EditTx(t, 'padre');
    const dad = addPerson(tx, { sex: 'M' });
    const famId = linkParent(tx, rin(5).id, dad, 'father');
    tx.commit();
    expect(t.families.get(famId)).toMatchObject({ husbandId: dad, childIds: [rin(5).id] });
    assertConsistent(t);
  });

  it('agregar madre completa la familia existente del hijo', () => {
    const tx = new EditTx(t, 'madre');
    const mom = addPerson(tx, { sex: 'F' });
    // Juan (RIN 1) tiene familia de padres con solo el padre (RIN 4)
    const famId = linkParent(tx, rin(1).id, mom, 'mother');
    tx.commit();
    expect(rin(1).parents).toHaveLength(1);
    expect(t.families.get(famId)).toMatchObject({ husbandId: rin(4).id, wifeId: mom });
    assertConsistent(t);
  });

  it('cónyuge e hijo nuevos', () => {
    const tx = new EditTx(t, 'familia');
    const wife = addPerson(tx, { sex: 'F' });
    const famId = linkSpouse(tx, rin(5).id, wife);
    const kid = addPerson(tx);
    linkChild(tx, kid, rin(5).id, famId);
    tx.commit();
    expect(t.families.get(famId)).toMatchObject({ husbandId: rin(5).id, wifeId: wife, childIds: [kid] });
    assertConsistent(t);
  });

  it('cónyuge nuevo completa la familia monoparental indicada', () => {
    let tx = new EditTx(t, 'hijo');
    const kid = addPerson(tx);
    const famId = linkChild(tx, kid, rin(5).id);
    tx.commit();
    tx = new EditTx(t, 'esposa');
    const wife = addPerson(tx, { sex: 'F' });
    linkSpouse(tx, rin(5).id, wife, famId);
    tx.commit();
    expect(t.families.get(famId)).toMatchObject({ husbandId: rin(5).id, wifeId: wife, childIds: [kid] });
    expect(rin(5).spouseFamilies).toEqual([famId]);
    assertConsistent(t);
  });

  it('hijo de persona sin cónyuge crea familia monoparental', () => {
    const tx = new EditTx(t, 'hijo');
    const kid = addPerson(tx);
    const famId = linkChild(tx, kid, rin(2).id);
    tx.commit();
    expect(t.families.get(famId)).toMatchObject({ wifeId: rin(2).id, childIds: [kid] });
    assertConsistent(t);
  });

  it('desvincular el último hijo de una familia sin datos la elimina', () => {
    let tx = new EditTx(t, 'hijo');
    const kid = addPerson(tx);
    const famId = linkChild(tx, kid, rin(5).id);
    tx.commit();
    tx = new EditTx(t, 'quitar');
    unlinkChild(tx, famId, kid);
    tx.commit();
    expect(t.families.has(famId)).toBe(false);
    assertConsistent(t);
  });

  it('quitar o eliminar a un hermano conserva la familia de un progenitor con su hijo', () => {
    const f2 = rin(1).parents[0]!.familyId;
    const kept = { husbandId: rin(4).id, childIds: [rin(1).id] };
    const addSibling = () => {
      const tx = new EditTx(t, 'hermano');
      const sib = addPerson(tx);
      linkChild(tx, sib, rin(4).id, f2);
      tx.commit();
      return sib;
    };

    let tx = new EditTx(t, 'quitar');
    unlinkChild(tx, f2, addSibling());
    tx.commit();
    expect(t.families.get(f2)).toMatchObject(kept);
    assertConsistent(t);

    tx = new EditTx(t, 'eliminar');
    deletePerson(tx, addSibling());
    const deletion = tx.commit();
    expect(t.families.get(f2)).toMatchObject(kept);
    assertConsistent(t);

    applyState(t, invert(deletion, 'deshacer').after);
    expect(t.families.get(f2)!.childIds).toHaveLength(2);
    assertConsistent(t);
  });

  it('quitar a un cónyuge conserva al otro con el hijo', () => {
    const f1 = rin(1).spouseFamilies[0]!;
    const tx = new EditTx(t, 'quitar');
    unlinkSpouse(tx, f1, rin(2).id);
    tx.commit();
    expect(t.families.get(f1)).toMatchObject({ husbandId: rin(1).id, childIds: [rin(3).id] });
    assertConsistent(t);
  });

  it('eliminar persona quita todos sus vínculos y la papelera la restaura', () => {
    const juan = rin(1).id;
    const tx = new EditTx(t, 'eliminar');
    deletePerson(tx, juan);
    const deletion = tx.commit();
    expect(t.people.has(juan)).toBe(false);
    assertConsistent(t);

    // Mientras estaba en la papelera, se editó a su esposa
    const tx2 = new EditTx(t, 'editar esposa');
    tx2.person(rin(2).id).notes = 'nota nueva';
    tx2.commit();

    const tx3 = new EditTx(t, 'restaurar');
    restoreDeleted(tx3, deletion);
    tx3.commit();
    expect(t.people.has(juan)).toBe(true);
    expect(rin(2).notes).toBe('nota nueva');
    expect(rin(1).spouseFamilies).toHaveLength(1);
    expect(rin(1).parents).toHaveLength(1);
    assertConsistent(t);
  });

  it('ordenar hijos por nacimiento y moverlos', () => {
    const tx = new EditTx(t, 'hijos');
    const fam = rin(1).spouseFamilies[0]!;
    const a = addPerson(tx, { givenNames: 'A' });
    setEvent(tx.person(a).events, 'BIRT', '1950', '');
    linkChild(tx, a, rin(1).id, fam);
    const b = addPerson(tx, { givenNames: 'B' });
    linkChild(tx, b, rin(1).id, fam);
    sortChildren(tx, fam);
    expect(tx.peekFamily(fam)!.childIds).toEqual([a, rin(3).id, b]);
    moveChild(tx, fam, b, -1);
    expect(tx.peekFamily(fam)!.childIds).toEqual([a, b, rin(3).id]);
    tx.commit();
    assertConsistent(t);
  });

  it('no permite asignar un segundo padre a una familia', () => {
    const tx = new EditTx(t, 'x');
    const other = addPerson(tx, { sex: 'M' });
    const fam = rin(1).spouseFamilies[0]!;
    expect(() => linkParent(tx, rin(3).id, other, 'father', fam)).toThrow();
  });
});

describe('nadie puede ser antepasado de sí mismo', () => {
  /** abuelo → padre → hijo, con personas nuevas. */
  function line() {
    const tx = new EditTx(t, 'línea');
    const [abuelo, padre, hijo] = [0, 1, 2].map(() => addPerson(tx, { sex: 'M' })) as [string, string, string];
    linkParent(tx, padre, abuelo, 'father');
    const famId = linkParent(tx, hijo, padre, 'father');
    tx.commit();
    return { abuelo, padre, hijo, famId };
  }
  const loop = /antepasada de sí misma/;

  it('rechaza a un descendiente como padre, como hijo del nieto y como cónyuge de su propia madre', () => {
    const { abuelo, padre, hijo, famId } = line();
    expect(() => linkParent(new EditTx(t, 'x'), abuelo, hijo, 'father')).toThrow(loop);
    expect(() => linkParent(new EditTx(t, 'x'), padre, padre, 'mother')).toThrow(loop);
    expect(() => linkChild(new EditTx(t, 'x'), abuelo, hijo)).toThrow(loop);
    expect(() => linkSpouse(new EditTx(t, 'x'), padre, hijo, famId)).toThrow(loop);
  });

  it('permite primos o parientes casados', () => {
    const { abuelo, hijo } = line();
    const tx = new EditTx(t, 'pariente');
    const otro = addPerson(tx, { sex: 'F' });
    linkParent(tx, otro, abuelo, 'father');
    expect(() => linkParent(tx, hijo, otro, 'mother')).not.toThrow();
  });

  it('la misma persona no puede ser padre y madre', () => {
    const { padre, abuelo } = line();
    expect(() => linkParent(new EditTx(t, 'x'), padre, abuelo, 'mother')).toThrow(/misma persona/);
  });

  it('restaurar de la papelera no repone el vínculo que cerraría un ciclo', () => {
    const { abuelo, padre, hijo } = line();
    const del = new EditTx(t, 'Eliminar');
    deletePerson(del, padre);
    const deletion = del.commit();
    const flip = new EditTx(t, 'al revés');
    linkParent(flip, abuelo, hijo, 'father');
    flip.commit();
    const back = new EditTx(t, 'Restaurar');
    restoreDeleted(back, deletion);
    back.commit();
    assertConsistent(t);
    const up = new Set<string>();
    const climb = (id: string) => {
      for (const l of t.people.get(id)!.parents) {
        const f = t.families.get(l.familyId)!;
        for (const x of [f.husbandId, f.wifeId]) if (x && !up.has(x)) (up.add(x), climb(x));
      }
    };
    climb(padre);
    expect(up.has(padre)).toBe(false);
  });

  it('restaura aunque el archivo traiga a la misma persona como los dos cónyuges', () => {
    t = importGedcom('0 HEAD\n0 @I1@ INDI\n1 NAME A /X/\n1 FAMS @F1@\n0 @I2@ INDI\n1 NAME B /X/\n1 FAMC @F1@\n0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I1@\n1 CHIL @I2@\n0 TRLR');
    const del = new EditTx(t, 'Eliminar');
    deletePerson(del, 'i1');
    const deletion = del.commit();
    const back = new EditTx(t, 'Restaurar');
    expect(restoreDeleted(back, deletion)).toBe('i1');
    back.commit();
    assertConsistent(t);
  });
});
