<script lang="ts">
  import { app } from '../store/app.svelte';
  import { renamePlaces, similarPlaces, type PlaceGroup } from '../model/places';
  import Modal from './Modal.svelte';

  const groups = $derived(similarPlaces(app.tree!));
  const SHOWN = 200;

  function unify(g: PlaceGroup, to: string) {
    app.edit(`Unificar lugar: ${to}`, (tx) => renamePlaces(tx, g.variants.map((v) => v.text), to));
  }
</script>

<Modal title="Lugares escritos de varias formas" onclose={() => (app.dialog = undefined)} wide>
  <p class="intro">Difieren solo en tildes, mayúsculas, comas o espacios. Elija la forma correcta y se corrige en todo el árbol. Se puede deshacer con Ctrl+Z.</p>
  <ul>
    {#each groups.slice(0, SHOWN) as g (g.variants.map((v) => v.text).join('|'))}
      <li>
        {#each g.variants as v}
          <button type="button" class="btn" onclick={() => unify(g, v.text)}>{v.text} <small>({v.count})</small></button>
        {/each}
      </li>
    {:else}
      <li class="none">No hay lugares para unificar.</li>
    {/each}
  </ul>
  {#if groups.length > SHOWN}<p class="none">Hay {groups.length - SHOWN} grupos más.</p>{/if}
</Modal>

<style>
  ul { list-style: none; margin: 0; padding: 0; }
  li { display: flex; flex-wrap: wrap; gap: 0.4em; padding: 0.4em 0; border-bottom: 1px solid var(--line-soft); }
  .btn { white-space: pre-wrap; text-align: left; }
</style>
