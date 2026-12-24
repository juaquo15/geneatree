<script lang="ts">
  import { app } from '../store/app.svelte';
  import { findDuplicates, type DuplicatePair } from '../model/duplicates';
  import { mergePeople } from '../model/edit';
  import { birthSummary, deathSummary, fullName } from '../model/format';
  import { father, mother } from '../model/tree';
  import type { Person } from '../model/types';
  import Modal from './Modal.svelte';

  let pairs = $state.raw<DuplicatePair[] | undefined>();
  let open = $state.raw<DuplicatePair | undefined>();
  let problem = $state('');
  // Después de pintar el diálogo: con 32 mil personas tarda un momento.
  setTimeout(() => (pairs = findDuplicates(app.tree!)), 50);

  function rows(p: Person): [string, string][] {
    const t = app.tree!;
    return [
      ['RIN', String(p.rin)],
      ['Nacimiento', birthSummary(p).text],
      ['Defunción', deathSummary(p).text],
      ['Padre', fullName(father(t, p))],
      ['Madre', fullName(mother(t, p))],
      ['Matrimonios', String(p.spouseFamilies.length)],
      ['Notas', p.notes.slice(0, 160)],
    ];
  }

  function merge(keep: Person, drop: Person) {
    problem = '';
    try {
      app.edit(`Unir: ${fullName(drop)} (RIN ${drop.rin}) con RIN ${keep.rin}`, (tx) => mergePeople(tx, keep.id, drop.id), { trashPersonId: drop.id });
      pairs = findDuplicates(app.tree!);
      open = undefined;
    } catch (e) {
      problem = String(e instanceof Error ? e.message : e);
    }
  }
</script>

<Modal title="Posibles personas repetidas" onclose={() => (app.dialog = undefined)} wide>
  {#if problem}<p class="problem" role="alert">{problem}</p>{/if}
  {#if open}
    {@const pair = open}
    <button type="button" class="linkbtn" onclick={() => (open = undefined)}>← Volver a la lista</button>
    <div class="pair">
      {#each [[pair.a, pair.b], [pair.b, pair.a]] as [Person, Person][] as [p, other]}
        <section>
          <h3>{fullName(p)}</h3>
          <dl>{#each rows(p) as [k, v]}<dt>{k}</dt><dd>{v || '—'}</dd>{/each}</dl>
          <button type="button" class="btn" onclick={() => merge(p, other)}>Unir y conservar esta (RIN {p.rin})</button>
        </section>
      {/each}
    </div>
    <p class="intro">Al unir, la persona conservada se completa con los datos, notas y familias de la otra. Se puede deshacer con Ctrl+Z.</p>
  {:else if !pairs}
    <p>Buscando…</p>
  {:else}
    <p class="intro">Nombres que suenan igual con datos compatibles. Que aparezcan aquí no significa que sean la misma persona: revise antes de unir.</p>
    <ul>
      {#each pairs as d (d.a.id + d.b.id)}
        <li>
          <button type="button" class="linkbtn" onclick={() => (open = d)}>{fullName(d.a)} (RIN {d.a.rin}) y {fullName(d.b)} (RIN {d.b.rin})</button>
          <small>{d.reasons.join(' · ')}</small>
        </li>
      {:else}
        <li class="none">No se encontraron posibles repetidos.</li>
      {/each}
    </ul>
  {/if}
</Modal>

<style>
  ul { list-style: none; margin: 0; padding: 0; }
  li { display: flex; flex-direction: column; padding: 0.35em 0; border-bottom: 1px solid var(--line-soft); }
  small { color: var(--muted); }
  .pair { display: grid; grid-template-columns: repeat(auto-fit, minmax(14em, 1fr)); gap: 1.2em; }
  dl { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 0.2em 0.8em; }
  dt { color: var(--muted); }
  dd { margin: 0; overflow-wrap: anywhere; }
  .problem { padding: 0.3em 0.6em; }
</style>
