// Estado de la aplicación. El árbol usa $state.raw: con 32 mil personas no
// queremos proxies reactivos profundos. Las ediciones modifican los Map in situ y
// luego se reasigna `tree` (objeto nuevo, mismos Map) para avisar a la interfaz.

import type { TreeData } from '../model/types';
import { getPerson } from '../model/tree';
import { applyState, EditTx, invert, restoreDeleted, type Change } from '../model/edit';
import { safe } from './safe';
import { tab } from './tab.svelte';
import { getMeta, loadTrash, loadTree, removeTrash, saveChange, saveTree, setMeta, type TrashEntry } from './persist';
import type { OutboxEntry } from '../sync/engine';
import { downloadGedcom } from './download';

export type View = 'family' | 'pedigree' | 'individual';
const VIEWS: View[] = ['family', 'pedigree', 'individual'];

export type Relation =
  | { kind: 'none' }
  | { kind: 'father' | 'mother'; childId: string }
  | { kind: 'spouse'; personId: string; familyId?: string }
  | { kind: 'child'; parentId: string; familyId?: string };

export type Dialog =
  | { type: 'edit-person'; personId: string }
  | { type: 'add-person'; relation: Relation }
  | { type: 'edit-family'; familyId: string }
  | { type: 'search' }
  | { type: 'review-dates' }
  | { type: 'trash' }
  | { type: 'history' }
  | { type: 'photos' }
  | { type: 'duplicates' }
  | { type: 'places' };

export type ReportKind = 'family' | 'ancestors' | 'descendants' | 'person';

/** Días sin guardar una copia, con cambios nuevos, antes de recordarlo. */
const COPY_DAYS = 7;

const readPref = (key: string) => safe(() => localStorage.getItem(key), null);
const writePref = (key: string, value: string) => safe(() => localStorage.setItem(key, value), undefined);

const UNDO_LIMIT = 50;

class AppState {
  tree = $state.raw<TreeData | undefined>(undefined);
  status = $state<'loading' | 'empty' | 'importing' | 'ready'>('loading');
  /** Los lectores ven el árbol pero no lo cambian. */
  readOnly = $state(false);
  /** Sube al cargar fotos, para que las que están en pantalla se vuelvan a leer. */
  photosVersion = $state(0);
  report = $state<ReportKind | undefined>(undefined);
  /** Hay ediciones que no están en ninguna copia descargada hace más de COPY_DAYS. */
  copyDue = $state(false);
  error = $state('');
  /** No se pudo ni empezar (p. ej. el navegador bloquea sus datos): solo queda reintentar. */
  fatal = $state('');
  notice = $state('');

  view = $state<View>('family');
  /** Persona en la posición principal (arriba a la izquierda). */
  primaryId = $state<string | undefined>(undefined);
  /** Persona resaltada con el cursor / teclado. */
  selectedId = $state<string | undefined>(undefined);
  homeId = $state<string | undefined>(readPref('homeId') ?? undefined);
  /** Índice del cónyuge mostrado, por persona (botón ⇕ de PAF). */
  spouseIndex = $state<Record<string, number>>({});
  dialog = $state<Dialog | undefined>(undefined);
  fontScale = $state(Number(readPref('fontScale')) || 1);

  /** Pila de deshacer (solo de esta sesión; el historial completo queda guardado). */
  undoStack = $state.raw<Change[]>([]);
  saving = $state(false);

  /** Último hijo visitado por persona, para la tecla C. */
  lastChild = new Map<string, string>();
  private history: string[] = [];
  private pendingSave: Promise<void> = Promise.resolve();
  /** Con la nube conectada, anota cada edición en la bandeja de salida. */
  onChange: ((change: Change) => OutboxEntry[]) | undefined;

  async init() {
    try {
      const t0 = performance.now();
      const t = await loadTree();
      console.info(`[GeneaTree] copia local leída en ${Math.round(performance.now() - t0)} ms`);
      if (t && t.people.size > 0) this.setTree(t);
      else this.status = 'empty';
      void this.checkCopy();
      // Pide al navegador que no borre estos datos si falta espacio en el disco.
      void navigator.storage?.persist?.().catch(() => false);
    } catch (e) {
      this.error = `No se pudo abrir la copia local: ${e}`;
      this.status = 'empty';
    }
  }

  importFile(file: File) {
    this.status = 'importing';
    this.error = '';
    const worker = new Worker(new URL('../gedcom/import.worker.ts', import.meta.url), {
      type: 'module',
    });
    const fail = (reason: string) => {
      worker.terminate();
      this.error = `No se pudo leer el archivo: ${reason}`;
      this.status = this.tree ? 'ready' : 'empty';
    };
    worker.onerror = (e) => fail(e.message || 'el lector se detuvo');
    worker.onmessage = (e) => {
      if (!e.data.ok) return fail(e.data.error);
      worker.terminate();
      const tree = e.data.tree as TreeData;
      const unparsed = tree.warnings.filter((w) => w.kind === 'unparsed-date').length;
      this.notice =
        `Se importaron ${tree.people.size.toLocaleString('es-CL')} personas y ` +
        `${tree.families.size.toLocaleString('es-CL')} familias. ` +
        (unparsed ? `${unparsed === 1 ? '1 fecha quedó' : `${unparsed} fechas quedaron`} como texto para revisar.` : '');
      this.homeId = undefined;
      this.undoStack = [];
      this.setTree(tree);
      const t0 = performance.now();
      void this.persist(async () => {
        await saveTree(tree);
        await setMeta('copy', undefined);
        console.info(`[GeneaTree] copia local guardada en ${Math.round(performance.now() - t0)} ms`);
      });
      this.copyDue = false;
    };
    worker.postMessage(file);
  }

  private async checkCopy() {
    const copy = await getMeta<{ at: number; dirtySince?: number }>('copy').catch(() => undefined);
    this.copyDue = !!copy?.dirtySince && Date.now() - copy.dirtySince > COPY_DAYS * 86400_000;
  }

  /** Descarga el GEDCOM completo y recuerda la fecha. */
  saveCopy() {
    if (!this.tree) return;
    downloadGedcom(this.tree);
    this.copyDue = false;
    this.persist(() => setMeta('copy', { at: Date.now() }));
  }

  /** Las escrituras en IndexedDB van en fila: una vieja no debe pisar a una nueva. */
  persist(write: () => Promise<void>): Promise<void> {
    if (tab.lost) return Promise.resolve();
    this.saving = true;
    const mine = (this.pendingSave = this.pendingSave
      .then(write)
      .catch((err) => {
        this.error = `No se pudo guardar en este equipo: ${err}`;
      })
      .finally(() => {
        if (this.pendingSave === mine) this.saving = false;
      }));
    return mine;
  }

  /** Muestra un árbol bajado de la nube sin mover a la persona de su lugar. */
  showTree(t: TreeData) {
    if (this.status !== 'ready') this.setTree(t);
    else {
      this.tree = t;
      this.keepInView();
    }
  }

  /** La sincronización cambió registros de `tree` en su lugar. */
  refresh() {
    this.tree = { ...this.tree! };
    this.keepInView();
  }

  private setTree(t: TreeData) {
    this.tree = t;
    if (!this.homeId || !t.people.has(this.homeId)) {
      const byRin1 = [...t.people.values()].find((p) => p.rin === 1);
      this.homeId = byRin1?.id ?? t.people.keys().next().value;
    }
    this.primaryId = this.homeId;
    this.selectedId = this.homeId;
    this.status = 'ready';
  }

  edit<T>(label: string, fn: (tx: EditTx) => T, opts: { trashPersonId?: string } = {}): T {
    const tree = this.tree;
    if (!tree) throw new Error('No hay árbol cargado');
    if (tab.lost) throw new Error('GeneaTree se está usando en otra ventana: copie lo que escribió y recargue esta para continuar');
    if (this.readOnly) throw new Error('Su cuenta es de solo lectura');
    const tx = new EditTx(tree, label);
    const result = fn(tx); // si lanza error, no se aplica nada
    const change = tx.commit();
    if (change.after.people.length === 0 && change.after.families.length === 0) return result;
    this.afterChange(change, opts.trashPersonId);
    this.undoStack = [...this.undoStack.slice(-UNDO_LIMIT + 1), change];
    return result;
  }

  undo() {
    const tree = this.tree;
    const last = this.undoStack.at(-1);
    if (!tree || !last || this.readOnly || tab.lost) return;
    const inverse = invert(last, `Deshacer: ${last.label}`);
    applyState(tree, inverse.after);
    this.undoStack = this.undoStack.slice(0, -1);
    this.afterChange(inverse);
    // Si se deshizo una eliminación, ya no corresponde en la papelera.
    void removeTrash(last.id).catch(() => {});
    this.notice = `Se deshizo: ${last.label}`;
  }

  get undoLabel(): string | undefined {
    return this.undoStack.at(-1)?.label;
  }

  private afterChange(change: Change, trashPersonId?: string) {
    this.refresh();
    const trash: TrashEntry | undefined = trashPersonId
      ? { id: change.id, at: change.at, label: change.label, personId: trashPersonId, change }
      : undefined;
    const pending = this.onChange?.(change) ?? [];
    void this.persist(async () => {
      await saveChange(change, trash, pending);
      const copy = await getMeta<{ at: number; dirtySince?: number }>('copy');
      if (!copy?.dirtySince) await setMeta('copy', { at: copy?.at ?? 0, dirtySince: Date.now() });
    });
  }

  private keepInView() {
    const tree = this.tree!;
    // Si la persona en pantalla ya no existe, volver a una válida.
    if (!this.primaryId || !tree.people.has(this.primaryId)) {
      this.primaryId = this.history.reverse().find((id) => tree.people.has(id)) ?? this.homeId;
      this.history = [];
      if (!this.primaryId || !tree.people.has(this.primaryId)) this.primaryId = tree.people.keys().next().value;
    }
    if (!this.selectedId || !tree.people.has(this.selectedId)) this.selectedId = this.primaryId;
  }

  trash(): Promise<TrashEntry[]> {
    return loadTrash();
  }

  async restoreFromTrash(entry: TrashEntry) {
    const change = $state.snapshot(entry.change) as Change;
    const id = this.edit(`Restaurar: ${entry.label.replace(/^Eliminar:\s*/, '')}`, (tx) => restoreDeleted(tx, change));
    await removeTrash(entry.id);
    if (id) this.makePrimary(id);
  }

  makePrimary(id: string | undefined) {
    if (!id || !this.tree?.people.has(id) || id === this.primaryId) {
      if (id) this.selectedId = id;
      return;
    }
    if (this.primaryId) this.history.push(this.primaryId);
    this.primaryId = id;
    this.selectedId = id;
  }

  back() {
    const prev = this.history.pop();
    if (prev && this.tree?.people.has(prev)) {
      this.primaryId = prev;
      this.selectedId = prev;
    }
  }

  goHome() {
    this.makePrimary(this.homeId);
  }

  /** Ctrl+S en PAF: pasar a la siguiente vista con la persona seleccionada como principal. */
  setView(v: View) {
    if (v !== 'individual' && this.selectedId) this.makePrimary(this.selectedId);
    this.view = v;
  }

  nextView() {
    this.setView(VIEWS[(VIEWS.indexOf(this.view) + 1) % VIEWS.length]!);
  }

  zoom(delta: number) {
    this.fontScale = Math.min(1.8, Math.max(0.7, Math.round((this.fontScale + delta) * 10) / 10));
    writePref('fontScale', String(this.fontScale));
  }

  get primary() {
    return this.tree ? getPerson(this.tree, this.primaryId) : undefined;
  }
  get selected() {
    return this.tree ? getPerson(this.tree, this.selectedId) : undefined;
  }
}

export const app = new AppState();
