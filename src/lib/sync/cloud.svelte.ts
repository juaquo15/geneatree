// Conexión con la nube: decide cuándo sincronizar y qué se le cuenta al usuario.
// El trabajo está en engine.ts; aquí van sesión, red, reintentos y la copia local.

import { auth } from '../auth/auth.svelte';
import { supabase } from '../auth/client';
import { app } from '../store/app.svelte';
import { tab } from '../store/tab.svelte';
import { uploadBackup } from '../store/backup';
import { clearAll, getMeta, loadOutbox, saveSynced, saveTree, setMeta } from '../store/persist';
import { uploadPhotos } from '../store/photos';
import { pull, push, rebuild, settle, track, type Outbox } from './engine';
import { RemoteError, supabaseRemote, type Remote, type Role } from './remote';

/** Vínculo de la copia de este navegador con un árbol de la nube. */
interface Link {
  userId: string;
  email: string;
  treeId: string;
  role: Role;
  /** Último id de change_log ya aplicado. */
  cursor: number;
  fullAt: number;
  backupAt?: number;
}

const EDIT_DELAY = 2_000;
const POLL = 60_000;
const RETRY_MIN = 5_000;
const RETRY_MAX = 300_000;
/** Sin acceso a change_log (editores y lectores) se baja todo cada tanto. */
const REFRESH = 12 * 3600_000;
/** Cada cuánto se confirma el rol, además de al abrir: el árbol puede cambiar de dueño. */
const ROLE_CHECK = 10 * 60_000;
const BACKUP = 7 * 86400_000;
/** Espera tras un fallo de fotos o respaldo (p. ej. los buckets no existen aún). */
const FILES_RETRY = 3600_000;

const isOffline = (e: unknown) => !navigator.onLine || (e instanceof RemoteError ? e.status === 0 : e instanceof TypeError);

class CloudState {
  /**
   * off: sin árbol en la nube (solo copia local) · checking: averiguándolo ·
   * choose: hay árbol en la nube y otro distinto aquí · downloading · on: conectada ·
   * blocked: la copia de este equipo tiene cambios sin enviar de otra cuenta.
   */
  phase = $state<'off' | 'checking' | 'choose' | 'downloading' | 'on' | 'blocked'>('off');
  syncing = $state(false);
  offline = $state(!navigator.onLine);
  problem = $state('');
  pending = $state(0);
  downloaded = $state(0);
  blockedBy = $state('');
  /** Aviso sobre fotos o respaldo: no impide sincronizar los datos. */
  storageProblem = $state('');

  private link: Link | undefined;
  private remote: Remote | undefined;
  private outbox: Outbox = new Map();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private failures = 0;
  private filesAfter = 0;
  private roleAt = 0;
  /** Se pidió sincronizar durante una sincronización: hay que hacer otra al terminar. */
  private again = false;
  private started = false;

  async start() {
    if (this.started) return;
    this.started = true;
    this.phase = 'checking';
    this.link = await getMeta<Link>('cloud');
    this.outbox = await loadOutbox();
    this.pending = this.outbox.size;
    if (this.link && this.link.userId !== auth.userId) {
      if (this.outbox.size) {
        this.blockedBy = this.link.email;
        this.phase = 'blocked';
        return;
      }
      await clearAll();
      this.link = undefined;
    }
    await app.init();
    if (this.link) this.connect(this.link);
    addEventListener('online', () => this.wake());
    addEventListener('offline', () => (this.offline = true));
    document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && this.wake());
    await this.run();
  }

  /** El usuario prefiere el árbol de la nube: el que había aquí se descarga antes de reemplazarlo. */
  async useCloud() {
    if (app.tree) app.saveCopy();
    this.phase = 'checking';
    app.tree = undefined;
    app.undoStack = [];
    app.status = 'loading';
    await app.persist(() => clearAll());
    await this.run();
  }

  /** Intenta ya, sin esperar el próximo reintento. */
  wake() {
    this.failures = 0;
    this.schedule(0);
  }

  /** Hay fotos nuevas que subir. */
  photosAdded() {
    this.filesAfter = 0;
    if (this.phase === 'on') this.wake();
  }

  private connect(link: Link) {
    this.link = link;
    this.remote = supabaseRemote(supabase, link.treeId, link.role);
    app.readOnly = link.role === 'viewer';
    app.onChange = (change) => {
      const entries = track(this.outbox, change);
      this.pending = this.outbox.size;
      this.schedule(EDIT_DELAY);
      return entries;
    };
    this.phase = app.status === 'ready' ? 'on' : 'downloading';
  }

  private schedule(ms: number) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.run(), ms);
  }

  private async run() {
    if (this.phase === 'choose' || this.phase === 'blocked' || tab.lost) return;
    if (this.syncing) {
      this.again = true;
      return;
    }
    // Con un editor abierto no se cambia el árbol por debajo de lo que se está escribiendo.
    if (app.dialog && app.status === 'ready') return this.schedule(EDIT_DELAY);
    // supabase-js reintenta varios segundos antes de rendirse: sin red no vale la pena esperar.
    if (!navigator.onLine) {
      this.offline = true;
      return this.schedule(POLL);
    }
    this.syncing = true;
    this.again = false;
    let next = POLL;
    try {
      await this.sync();
      this.failures = 0;
      this.offline = false;
      this.problem = '';
      if (this.outbox.size) next = EDIT_DELAY;
    } catch (e) {
      this.offline = isOffline(e);
      if (!this.offline) {
        console.error('[GeneaTree] sincronización', e);
        this.problem =
          e instanceof RemoteError && e.status === 401
            ? 'La sesión venció: salga y vuelva a entrar.'
            : `No se pudo sincronizar: ${e instanceof Error ? e.message : e}`;
      }
      next = Math.min(RETRY_MAX, RETRY_MIN * 2 ** this.failures++);
    } finally {
      this.syncing = false;
      if (this.phase !== 'off') this.schedule(this.again ? 0 : next);
    }
  }

  private async membership(): Promise<{ treeId: string; role: Role } | undefined> {
    const res = await supabase.from('tree_members').select('tree_id,role').eq('user_id', auth.userId).order('created_at').limit(1);
    if (res.error) throw new RemoteError('tree_members', res.error.message, res.status);
    const row = res.data[0] as { tree_id: string; role: Role } | undefined;
    return row && { treeId: row.tree_id, role: row.role };
  }

  private async sync() {
    if (!this.link) {
      const found = await this.membership();
      if (!found) {
        this.phase = 'off';
        return;
      }
      if (app.status === 'ready' || app.status === 'importing') {
        this.phase = 'choose';
        return;
      }
      this.connect({ userId: auth.userId, email: auth.email, ...found, cursor: 0, fullAt: 0 });
    }
    if (Date.now() - this.roleAt > ROLE_CHECK) {
      const now = await this.membership();
      if (!now || now.treeId !== this.link!.treeId) throw new Error('su cuenta ya no tiene acceso a este árbol');
      // Cada rol lee distinto (solo el dueño ve el historial): con otro rol se baja todo de nuevo.
      if (now.role !== this.link!.role) this.connect({ ...this.link!, role: now.role, cursor: 0, fullAt: 0 });
      this.roleAt = Date.now();
    }
    const link = this.link!;
    const remote = this.remote!;

    if (!link.fullAt || app.status !== 'ready') await this.download();
    else if (link.role === 'owner') {
      const r = await pull(remote, () => app.tree!, this.outbox, link.cursor);
      if (r.kind === 'full') await this.download();
      else if (r.kind === 'partial') {
        app.refresh();
        await app.persist(() => saveSynced(app.tree!, r.touched));
        await this.saveLink({ cursor: r.cursor });
      }
    } else if (!this.outbox.size && Date.now() - link.fullAt > REFRESH) {
      await this.download();
    }
    this.phase = 'on';

    if (this.outbox.size) {
      const r = await push(remote, link.treeId, () => app.tree!, this.outbox, new Date().toISOString());
      const closed = settle(this.outbox, r);
      this.pending = this.outbox.size;
      if (r.touched.people.size || r.touched.families.size) app.refresh();
      await app.persist(() => saveSynced(app.tree!, r.touched, closed));
    }
    if (link.role !== 'viewer') await this.files();
  }

  private async download() {
    this.downloaded = 0;
    const remote = this.remote!;
    // Primero el cursor: lo que cambie durante la bajada se vuelve a traer después.
    const cursor = this.link!.role === 'owner' ? await remote.logHead() : 0;
    const rows = await remote.readAll((n) => (this.downloaded = n));
    const tree = rebuild(rows, app.tree, this.outbox);
    if (!tree.people.size && !app.tree) {
      throw new Error('el árbol de la nube está vacío; hay que cargarlo con scripts/migrate.ts');
    }
    app.showTree(tree);
    await app.persist(() => saveTree(tree, { keepHistory: true }));
    await this.saveLink({ cursor, fullAt: Date.now() });
  }

  private async saveLink(change: Partial<Link>) {
    // Copia simple: IndexedDB no acepta los proxies de Svelte.
    this.link = { ...this.link!, ...change };
    const link = this.link;
    await app.persist(() => setMeta('cloud', link));
  }

  /** Fotos y respaldo semanal. Si los buckets no existen todavía, los datos se sincronizan igual. */
  private async files() {
    if (Date.now() < this.filesAfter) return;
    const link = this.link!;
    try {
      await uploadPhotos(supabase, link.treeId, app.tree!);
      if (link.role === 'owner' && Date.now() - (link.backupAt ?? 0) > BACKUP) {
        await uploadBackup(supabase, link.treeId, app.tree!);
        await this.saveLink({ backupAt: Date.now() });
      }
      this.storageProblem = '';
    } catch (e) {
      console.warn('[GeneaTree] fotos o respaldo', e);
      this.filesAfter = Date.now() + FILES_RETRY;
      this.storageProblem = `Fotos o respaldo en la nube: ${e instanceof Error ? e.message : e}`;
    }
  }
}

export const cloud = new CloudState();
