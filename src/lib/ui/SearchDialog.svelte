<script lang="ts">
  import { tick } from 'svelte';
  import { app } from '../store/app.svelte';
  import { fullName, lifeYears } from '../model/format';
  import { search, type Hit } from '../model/search';
  import type { Person } from '../model/types';
  import Modal from './Modal.svelte';

  let query = $state('');
  let debounced = $state('');
  let active = $state(0);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let list: HTMLUListElement | undefined = $state();
  const MAX = 100;

  let bySound = $state(false);
  const hits = $derived(search(app.tree!.people.values(), debounced, { max: MAX, bySound }));

  /** Fragmento alrededor de la coincidencia, en partes (sin HTML). */
  function snippet(h: Hit) {
    const from = Math.max(0, h.at - 50);
    const to = Math.min(h.text.length, h.at + h.len + 70);
    return {
      before: (from > 0 ? '…' : '') + h.text.slice(from, h.at).replace(/\s+/g, ' '),
      match: h.text.slice(h.at, h.at + h.len),
      after: h.text.slice(h.at + h.len, to).replace(/\s+/g, ' ') + (to < h.text.length ? '…' : ''),
    };
  }

  function oninput() {
    active = 0;
    clearTimeout(timer);
    timer = setTimeout(() => {
      debounced = query;
      active = 0;
    }, 200);
  }

  function go(p: Person) {
    app.dialog = undefined;
    app.makePrimary(p.id);
    if (app.view === 'individual') app.view = 'family';
  }

  function onkey(e: KeyboardEvent) {
    if (e.key === 'ArrowDown') active = Math.min(active + 1, hits.length - 1);
    else if (e.key === 'ArrowUp') active = Math.max(active - 1, 0);
    else if (e.key === 'Enter') {
      clearTimeout(timer);
      debounced = query;
      const h = hits[active];
      if (h) go(h.p);
    } else return;
    e.preventDefault();
    tick().then(() => list?.querySelector('.active')?.scrollIntoView({ block: 'nearest' }));
  }
</script>

<Modal title="Buscar en nombres, lugares y notas" onclose={() => (app.dialog = undefined)} wide>
  <label class="q">
    Buscar
    <input bind:value={query} {oninput} onkeydown={onkey} placeholder="ej.: Angamos, Familias Fundadoras, Santiago" autocomplete="off" />
  </label>
  <label class="sound"><input type="checkbox" bind:checked={bySound} /> Incluir nombres que suenan parecido (Vásquez, Bazques…)</label>
  {#if debounced.trim().length >= 2}
    <p class="count" aria-live="polite">{hits.length >= MAX ? `Más de ${MAX} resultados; escriba más para afinar.` : `${hits.length} resultados`}</p>
    <ul bind:this={list}>
      {#each hits as h, i (h.p.id)}
        {@const s = snippet(h)}
        <li>
          <button type="button" class:active={i === active} onclick={() => go(h.p)}>
            <span class="name">{fullName(h.p)} <small>{lifeYears(h.p)} · RIN {h.p.rin}</small></span>
            <span class="snip"><em>{h.where}:</em> {s.before}{#if s.match}<mark>{s.match}</mark>{/if}{s.after}</span>
          </button>
        </li>
      {/each}
    </ul>
  {/if}
</Modal>

<style>
  .q { display: flex; gap: 0.5em; align-items: center; }
  .q input { flex: 1; }
  .sound { display: block; margin-top: 0.4em; font-size: 0.85em; }
  .count { color: var(--muted); font-size: 0.85em; margin: 0.4em 0; }
  ul { list-style: none; margin: 0; padding: 0; }
  li button {
    display: flex; flex-direction: column; gap: 0.1em; width: 100%; text-align: left;
    font: inherit; border: none; border-bottom: 1px solid var(--line-soft); background: none; color: inherit;
    padding: 0.35em 0.4em; cursor: pointer;
  }
  li button.active, li button:hover { background: var(--info-bg); }
  .name small { color: var(--muted); }
  .snip { font-size: 0.85em; color: var(--muted); }
  mark { background: var(--warn-bg); color: var(--warn-ink); }
</style>
