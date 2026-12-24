<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { app, type View } from './lib/store/app.svelte';
  import { auth } from './lib/auth/auth.svelte';
  import { AUTH_REQUIRED } from './lib/auth/client';
  import LoginScreen from './lib/ui/LoginScreen.svelte';
  import { clearAll } from './lib/store/persist';
  import { tab } from './lib/store/tab.svelte';
  import { update } from './lib/store/update.svelte';
  import { cloud } from './lib/sync/cloud.svelte';
  import { warmSearch } from './lib/model/search';
  import CloudStatus from './lib/ui/CloudStatus.svelte';
  import ReportView from './lib/ui/ReportView.svelte';
  import HistoryDialog from './lib/ui/HistoryDialog.svelte';
  import PhotosDialog from './lib/ui/PhotosDialog.svelte';
  import DuplicatesDialog from './lib/ui/DuplicatesDialog.svelte';
  import PlacesDialog from './lib/ui/PlacesDialog.svelte';
  import { spouseFamilies, parentFamily } from './lib/model/tree';
  import { unparsedDates } from './lib/model/review';
  import FamilyView from './lib/ui/FamilyView.svelte';
  import PedigreeView from './lib/ui/PedigreeView.svelte';
  import IndividualView from './lib/ui/IndividualView.svelte';
  import PersonEditor from './lib/ui/PersonEditor.svelte';
  import FamilyEditor from './lib/ui/FamilyEditor.svelte';
  import SearchDialog from './lib/ui/SearchDialog.svelte';
  import ReviewDatesDialog from './lib/ui/ReviewDatesDialog.svelte';
  import TrashDialog from './lib/ui/TrashDialog.svelte';

  let view: { onKey(e: KeyboardEvent): boolean } | undefined = $state();
  let fileInput: HTMLInputElement | undefined = $state();

  onMount(() => auth.init());
  $effect(() => {
    if (auth.status === 'in') {
      untrack(() =>
        tab
          .acquire()
          .then(() => (AUTH_REQUIRED ? cloud.start() : app.init()))
          .catch((e) => (app.fatal = String(e instanceof Error ? e.message : e))),
      );
    }
  });

  $effect(() => {
    if (app.status === 'ready') untrack(() => warmSearch(app.tree!.people.values()));
  });

  const TABS: { id: View; label: string }[] = [
    { id: 'family', label: 'Familia' },
    { id: 'pedigree', label: 'Pedigrí' },
    { id: 'individual', label: 'Individuos' },
  ];

  const SHORTCUTS: Record<string, () => void> = {
    'ctrl+s': () => app.nextView(),
    'ctrl+home': () => app.goHome(),
    'ctrl+f': () => (app.dialog = { type: 'search' }),
    'alt+arrowleft': () => app.back(),
  };

  function onKey(e: KeyboardEvent) {
    if (app.status !== 'ready' || app.dialog) return;
    if (app.report) {
      if (e.key === 'Escape') app.report = undefined;
      return;
    }
    const target = e.target as HTMLElement;
    const typing = target.matches('input, textarea, select');
    const key = e.key.toLowerCase();
    const undo = e.ctrlKey && key === 'z' && !e.shiftKey && !typing;
    const run = undo ? () => app.undo() : (e.ctrlKey && SHORTCUTS[`ctrl+${key}`]) || (e.altKey && SHORTCUTS[`alt+${key}`]);
    if (run) {
      e.preventDefault();
      run();
      return;
    }
    if (typing && app.view !== 'individual') return;
    // Sobre otro control enfocado, Enter debe pulsar ese control.
    const control = target.closest('button, a[href], input, select, textarea, summary, [contenteditable]');
    const onOtherControl = control !== null && !control.hasAttribute('data-person');
    if (e.key === 'Enter' && !e.ctrlKey && app.view !== 'individual' && app.selectedId && !onOtherControl) {
      e.preventDefault();
      app.dialog = { type: 'edit-person', personId: app.selectedId };
      return;
    }
    if (view?.onKey(e)) {
      e.preventDefault();
      queueMicrotask(() =>
        document.querySelector<HTMLElement>(`[data-person="${app.selectedId}"]`)?.focus({ preventScroll: false }),
      );
    }
  }

  function onFile(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const f = input.files?.[0];
    input.value = '';
    if (!f) return;
    if (app.status === 'ready' && !confirm('Importar reemplazará el árbol de este navegador, incluidos los cambios y la papelera. ¿Continuar?')) return;
    app.importFile(f);
  }

  // Recorrer las 32 mil personas no debe retrasar la primera pantalla: el contador y la
  // lista de lugares se calculan después de pintarla.
  let painted = $state(false);
  $effect(() => {
    if (app.status === 'ready') requestAnimationFrame(() => setTimeout(() => (painted = true)));
  });

  const places = $derived.by(() => {
    const set = new Set<string>();
    if (app.tree) for (const p of app.tree.people.values()) for (const ev of p.events) if (ev.place) set.add(ev.place);
    return [...set].sort((a, b) => a.localeCompare(b, 'es'));
  });
  const reviewCount = $derived(painted && app.tree ? unparsedDates(app.tree).length : 0);

  async function forget() {
    const warning = cloud.pending
      ? `Hay ${cloud.pending} cambios que todavía no llegan a la nube y se perderán. ¿Borrar de todas formas la copia de este navegador?`
      : '¿Borrar la copia del árbol guardada en este navegador, con su historial y sus fotos? El archivo GEDCOM original no se toca.';
    if (!confirm(warning)) return;
    await clearAll();
    location.reload();
  }

  function leave() {
    const n = cloud.pending;
    const warning = `${n === 1 ? 'Hay 1 cambio que todavía no llega' : `Hay ${n} cambios que todavía no llegan`} a la nube. Se enviarán cuando vuelva a entrar en este equipo. ¿Salir de todas formas?`;
    if (!n || confirm(warning)) void auth.signOut();
  }

  const status = $derived.by(() => {
    const t = app.tree;
    const s = app.selected;
    if (!t || !s) return null;
    const fams = spouseFamilies(t, s);
    const pf = parentFamily(t, s);
    return {
      rin: s.rin,
      mrin: fams[0]?.mrin ?? pf?.mrin,
      marriages: fams.length,
      children: fams.reduce((n, f) => n + f.childIds.length, 0),
    };
  });
</script>

<svelte:window onkeydown={onKey} />

<div class="app" style="font-size: calc(var(--base) * {app.fontScale})">
  {#if update.available}
    <p class="banner" role="status">Hay una versión nueva de GeneaTree. <button onclick={() => update.apply()}>Actualizar</button></p>
  {/if}
  {#if auth.status !== 'in'}
    <LoginScreen />
  {:else}
  <header class="toolbar">
    <strong class="brand">GeneaTree</strong>
    {#if app.status === 'ready'}
      <button onclick={() => app.goHome()} title="Ir a la persona inicial (Ctrl+Inicio)">⌂ Inicio</button>
      <button onclick={() => app.back()} title="Volver (Alt+←)">← Volver</button>
      <button onclick={() => (app.dialog = { type: 'search' })} title="Buscar en nombres, lugares y notas (Ctrl+F)">Buscar</button>
      {#if !app.readOnly}
      <button onclick={() => (app.dialog = { type: 'add-person', relation: { kind: 'none' } })}>＋ Persona</button>
      <button onclick={() => app.undo()} disabled={!app.undoLabel} title={app.undoLabel ? `Deshacer: ${app.undoLabel} (Ctrl+Z)` : 'Nada que deshacer'}>↶ Deshacer</button>
      {#if reviewCount}
        <button onclick={() => (app.dialog = { type: 'review-dates' })}>Fechas por revisar ({reviewCount})</button>
      {/if}
      <button onclick={() => (app.dialog = { type: 'trash' })}>Papelera</button>
      <button onclick={() => (app.dialog = { type: 'history' })}>Historial</button>
      <button onclick={() => (app.dialog = { type: 'photos' })}>Fotos</button>
      <button onclick={() => (app.dialog = { type: 'duplicates' })} title="Buscar personas repetidas">Repetidos</button>
      <button onclick={() => (app.dialog = { type: 'places' })} title="Unificar lugares escritos de varias formas">Lugares</button>
      {/if}
      <button onclick={() => (app.report = 'family')} title="Hojas para imprimir de la persona seleccionada">Imprimir</button>
      <CloudStatus />
    {/if}
    <span class="spacer"></span>
    <button onclick={() => app.zoom(-0.1)} aria-label="Letra más chica">A−</button>
    <button onclick={() => app.zoom(0.1)} aria-label="Letra más grande">A+</button>
    {#if app.status === 'ready'}
      {#if cloud.phase === 'off'}<button onclick={() => fileInput?.click()} title="Reemplazar con otro archivo GEDCOM">Importar…</button>{/if}
      <button onclick={() => app.saveCopy()} title="Descargar una copia de todo el árbol en formato GEDCOM">Exportar GEDCOM</button>
      <button onclick={forget} title="Borrar la copia guardada en este navegador">Borrar copia local</button>
    {/if}
    <a href="/guia/" target="_blank" rel="noopener">Ayuda</a>
    {#if AUTH_REQUIRED}
      <span class="who" title="Sesión iniciada">{auth.email}</span>
      <button onclick={leave}>Salir</button>
    {/if}
  </header>

  {#if cloud.phase === 'choose'}
    <p class="banner" role="status">
      Su árbol está en la nube, pero este navegador tiene otra copia que no está conectada.
      <button onclick={() => cloud.useCloud()}>Usar el árbol de la nube</button>
      Antes se descargará la copia de este navegador.
    </p>
  {/if}
  {#if app.status === 'ready' && app.report}
    <main><ReportView /></main>
  {:else if app.status === 'ready'}
    <nav class="tabs" aria-label="Vistas">
      {#each TABS as tab}
        <button class:active={app.view === tab.id} aria-current={app.view === tab.id} onclick={() => app.setView(tab.id)}>
          {tab.label}
        </button>
      {/each}
      <span class="tabs-hint">Ctrl+S cambia de vista</span>
    </nav>
    {#if app.notice}
      <p class="banner" role="status">{app.notice} <button onclick={() => (app.notice = '')}>Entendido</button></p>
    {/if}
    {#if app.error}<p class="banner error" role="alert">{app.error}</p>{/if}
    {#if cloud.problem}<p class="banner error" role="alert">{cloud.problem} Sus cambios siguen guardados en este equipo.</p>{/if}
    {#if app.copyDue && cloud.phase !== 'on'}
      <p class="banner" role="status">Hace más de una semana que no guarda una copia de su trabajo. <button onclick={() => app.saveCopy()}>Guardar copia ahora</button></p>
    {/if}
    <main>
      {#if app.view === 'family'}
        <FamilyView bind:this={view} />
      {:else if app.view === 'pedigree'}
        <PedigreeView bind:this={view} />
      {:else}
        <IndividualView bind:this={view} />
      {/if}
    </main>
    <footer class="statusbar">
      <span>Enter o doble clic: editar · F padre · M madre · C hijo · Ctrl+Z deshacer · Ctrl+F buscar</span>
      <span class="spacer"></span>
      {#if status}
        <span>RIN: {status.rin}</span>
        <span>MRIN: {status.mrin ?? '—'}</span>
        <span>M: {status.marriages}</span>
        <span>H: {status.children}</span>
      {/if}
    </footer>
    {#if painted}
      <datalist id="places">
        {#each places as pl}<option value={pl}></option>{/each}
      </datalist>
    {/if}
    {#if app.dialog?.type === 'edit-person'}
      {#key app.dialog.personId}<PersonEditor personId={app.dialog.personId} />{/key}
    {:else if app.dialog?.type === 'add-person'}
      <PersonEditor relation={app.dialog.relation} />
    {:else if app.dialog?.type === 'edit-family'}
      {#key app.dialog.familyId}<FamilyEditor familyId={app.dialog.familyId} />{/key}
    {:else if app.dialog?.type === 'search'}
      <SearchDialog />
    {:else if app.dialog?.type === 'review-dates'}
      <ReviewDatesDialog />
    {:else if app.dialog?.type === 'trash'}
      <TrashDialog />
    {:else if app.dialog?.type === 'history'}
      <HistoryDialog />
    {:else if app.dialog?.type === 'photos'}
      <PhotosDialog />
    {:else if app.dialog?.type === 'duplicates'}
      <DuplicatesDialog />
    {:else if app.dialog?.type === 'places'}
      <PlacesDialog />
    {/if}
  {:else}
    <main class="welcome">
      {#if app.fatal}
        <h1>No se pudo abrir GeneaTree</h1>
        <p class="error" role="alert">No se pudo abrir la copia de este equipo: {app.fatal}</p>
        <p>Cierre las otras ventanas del navegador y vuelva a intentar. Lo que ya está en la nube no se pierde.</p>
        <button class="big" onclick={() => location.reload()}>Volver a intentar</button>
      {:else if tab.busy}
        <h1>GeneaTree ya está abierto</h1>
        <p>El árbol está abierto en otra ventana. Úselo allí, o ciérrelo allí y continúe en esta.</p>
        <button class="big" onclick={() => tab.useHere()}>Usar en esta ventana</button>
      {:else if cloud.phase === 'blocked'}
        <h1>Hay cambios de otra cuenta sin enviar</h1>
        <p>Este equipo guarda {cloud.pending} cambios de <strong>{cloud.blockedBy}</strong> que todavía no llegan a la nube. Entre con esa cuenta para enviarlos.</p>
      {:else if cloud.phase === 'downloading'}
        <h1>Trayendo su árbol de la nube</h1>
        <p role="status">{cloud.downloaded.toLocaleString('es-CL')} registros… La primera vez puede tardar un par de minutos.</p>
        {#if cloud.offline}<p>Sin conexión: se seguirá intentando.</p>{/if}
        {#if cloud.problem}<p class="error" role="alert">{cloud.problem}</p>{/if}
      {:else if app.status === 'loading' || (cloud.phase === 'checking' && !cloud.offline && !cloud.problem)}
        <p>Abriendo…</p>
      {:else if app.status === 'importing'}
        <p>Importando el archivo… esto puede tardar unos segundos en computadores lentos.</p>
      {:else}
        <h1>Bienvenido a GeneaTree</h1>
        <p>Para empezar, abra el archivo GEDCOM (<code>.ged</code>) exportado desde Personal Ancestral File
          (Archivo → Exportar → GEDCOM 5.5).</p>
        {#if cloud.phase === 'checking'}<p class="error" role="alert">{cloud.offline ? 'Sin conexión: todavía no se pudo buscar su árbol en la nube.' : cloud.problem} <button onclick={() => cloud.wake()}>Reintentar</button></p>{/if}
        <p class="privacy">Los datos se leen y guardan <strong>solo en este navegador</strong>. No se envían a ningún servidor.</p>
        <button class="big" onclick={() => fileInput?.click()}>Abrir archivo GEDCOM…</button>
        {#if app.error}<p class="error" role="alert">{app.error}</p>{/if}
      {/if}
    </main>
  {/if}
  {/if}
  <input bind:this={fileInput} type="file" accept=".ged,.GED" hidden onchange={onFile} />
</div>

<style>
  .app {
    display: flex;
    flex-direction: column;
    height: 100dvh;
    position: relative;
  }
  .toolbar, .tabs, .statusbar {
    display: flex;
    align-items: center;
    gap: 0.5em;
    padding: 0.3em 0.8em;
    background: var(--chrome);
    flex-wrap: wrap;
  }
  .toolbar { border-bottom: 1px solid var(--line-soft); font-size: 0.8em; }
  .brand { margin-right: 1em; }
  .spacer { flex: 1; }
  .who { color: var(--muted); }
  .toolbar a { color: var(--link); }
  .toolbar button:disabled { opacity: 0.5; cursor: default; }
  .toolbar button {
    padding: 0.15em 0.6em;
    border: 1px solid var(--line-soft);
    background: var(--btn);
    color: var(--ink);
    cursor: pointer;
  }
  .tabs { padding-bottom: 0; background: var(--bg); border-bottom: 1px solid var(--line); gap: 0; }
  .tabs button {
    padding: 0.2em 1.2em;
    border: 1px solid transparent;
    border-bottom: none;
    background: none;
    color: var(--ink);
    font-weight: 600;
    cursor: pointer;
    margin-bottom: -1px;
  }
  .tabs button.active { border-color: var(--line); background: var(--bg); border-bottom: 1px solid var(--bg); }
  .tabs-hint { margin-left: auto; color: var(--muted); font-size: 0.7em; }
  main { flex: 1; min-height: 0; overflow: auto; }
  .statusbar { font-size: 0.7em; border-top: 1px solid var(--line-soft); }
  .statusbar span:not(.spacer):not(:first-child) { border: 1px inset var(--line-soft); padding: 0 0.5em; min-width: 4em; }
  .banner { margin: 0; padding: 0.3em 1em; font-size: 0.85em; }
  .banner button { margin-left: 0.5em; }
  .welcome { max-width: 40em; margin: 0 auto; padding: 3em 1em; }
  .welcome h1 { font-size: 1.5em; }
  .privacy { background: var(--info-bg); padding: 0.6em 0.8em; }
  @media (max-width: 760px) {
    .tabs-hint, .statusbar > span:first-child { display: none; }
    /* Para el dedo: 24 px es el mínimo de WCAG 2.2. */
    .toolbar button, .toolbar a { min-height: 2.3em; display: inline-flex; align-items: center; }
  }
  /* Solo se imprime el reporte. */
  @media print {
    .app { height: auto; display: block; }
    .toolbar, .tabs, .statusbar, .banner { display: none; }
    main { overflow: visible; }
  }
</style>
