<script lang="ts">
  import { app } from '../store/app.svelte';
  import { cloud } from '../sync/cloud.svelte';

  const changes = $derived(`${cloud.pending} ${cloud.pending === 1 ? 'cambio pendiente' : 'cambios pendientes'}`);
  const text = $derived.by(() => {
    if (app.saving) return 'Guardando…';
    if (cloud.phase === 'off') return app.undoLabel ? 'Guardado ✓' : '';
    if (cloud.phase !== 'on') return '';
    if (cloud.offline) return cloud.pending ? `Sin conexión — ${changes}` : 'Sin conexión';
    if (cloud.problem) return cloud.pending ? `Sin sincronizar — ${changes}` : 'Sin sincronizar';
    if (cloud.pending) return cloud.syncing ? 'Enviando a la nube…' : changes;
    return 'Guardado ✓ en la nube';
  });
</script>

<span class="saved" class:warn={cloud.phase === 'on' && !!cloud.problem} aria-live="polite" title={cloud.problem || cloud.storageProblem}>{text}</span>
{#if cloud.phase === 'on' && (cloud.offline || cloud.problem)}
  <button type="button" onclick={() => cloud.wake()}>Reintentar</button>
{/if}

<style>
  .saved { color: var(--muted); min-width: 6em; }
  .warn { color: var(--danger); }
  button { padding: 0.15em 0.6em; border: 1px solid var(--line-soft); background: var(--btn); color: var(--ink); cursor: pointer; }
</style>
