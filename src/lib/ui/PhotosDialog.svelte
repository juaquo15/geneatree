<script lang="ts">
  import { app } from '../store/app.svelte';
  import { loadFolder, mediaFiles, photoKey, type LoadReport } from '../store/photos';
  import { photoKeys } from '../store/persist';
  import { cloud } from '../sync/cloud.svelte';
  import Modal from './Modal.svelte';

  const files = mediaFiles(app.tree!);
  let have = $state<number | undefined>();
  let progress = $state<{ done: number; total: number } | undefined>();
  let report = $state<LoadReport | undefined>();
  let problem = $state('');

  const count = () =>
    photoKeys().then((keys) => (have = files.filter((f) => keys.has(photoKey(f))).length), (e) => (problem = String(e)));
  void count();

  async function onfolder(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const chosen = [...(input.files ?? [])];
    input.value = '';
    if (!chosen.length) return;
    problem = '';
    progress = { done: 0, total: 0 };
    try {
      report = await loadFolder(app.tree!, chosen, (done, total) => (progress = { done, total }));
      app.photosVersion++;
      cloud.photosAdded();
    } catch (err) {
      problem = `No se pudieron cargar las fotos: ${err}`;
    }
    progress = undefined;
    await count();
  }
</script>

<Modal title="Fotos" onclose={() => (app.dialog = undefined)}>
  <p class="intro">El archivo menciona {files.length} fotos. En este equipo hay {have ?? '…'}.</p>
  <p>Elija la carpeta donde PAF guardaba las fotos (por ejemplo <code>genes</code>). Se buscan por nombre y se guarda una copia más liviana; los originales no se tocan.</p>
  <label class="btn pick">
    Elegir carpeta de fotos…
    <input type="file" webkitdirectory multiple onchange={onfolder} disabled={!!progress} />
  </label>
  {#if progress}<p role="status">Preparando fotos: {progress.done} de {progress.total}…</p>{/if}
  {#if problem}<p class="problem" role="alert">{problem}</p>{/if}
  {#if report}
    <p role="status">Se cargaron {report.loaded} fotos.</p>
    {#each [['No estaban en la carpeta', report.missing], ['No se pudieron abrir como imagen', report.unreadable]] as [string, string[]][] as [label, list]}
      {#if list.length}
        <details>
          <summary>{label}: {list.length}</summary>
          <ul>{#each list as f}<li>{f}</li>{/each}</ul>
        </details>
      {/if}
    {/each}
  {/if}
  {#if cloud.storageProblem}<p class="problem">{cloud.storageProblem}. Las fotos siguen guardadas en este equipo.</p>{/if}
</Modal>

<style>
  .pick { display: inline-block; position: relative; overflow: hidden; }
  .pick input { position: absolute; inset: 0; opacity: 0; cursor: pointer; width: 100%; }
  .pick:focus-within { outline: 3px solid var(--focus); }
  .problem { padding: 0.3em 0.6em; }
  ul { max-height: 12em; overflow: auto; font-size: 0.85em; }
</style>
