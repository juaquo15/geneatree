<script lang="ts">
  import { app } from '../store/app.svelte';
  import { loadChanges } from '../store/persist';
  import type { Change } from '../model/edit';
  import type { LifeEvent, Person } from '../model/types';
  import { EVENT_LABELS, eventText, fullName } from '../model/format';
  import Modal from './Modal.svelte';

  const MAX = 300;
  let data = $state.raw<{ list: Change[]; total: number } | undefined>();
  let error = $state('');
  loadChanges(MAX).then(
    (d) => (data = d),
    (e) => (error = String(e)),
  );

  const FIELDS: [keyof Person, string][] = [
    ['title', 'Título'],
    ['givenNames', 'Nombres'],
    ['surname', 'Apellido paterno'],
    ['surname2', 'Apellido materno'],
    ['suffix', 'Sufijo'],
    ['nickname', 'Apodo'],
    ['sex', 'Sexo'],
    ['notes', 'Notas'],
  ];
  const short = (v: unknown) => {
    const s = String(v ?? '').replace(/\s+/g, ' ');
    return s ? (s.length > 120 ? s.slice(0, 120) + '…' : s) : '(vacío)';
  };
  const eventsOf = (list: LifeEvent[]) => new Map(list.map((e) => [EVENT_LABELS[e.type] ?? e.type, eventText(e)]));

  /** Qué cambió en cada persona, en palabras. Los vínculos ya los explica el título. */
  function details(c: Change): string[] {
    const after = new Map(c.after.people);
    const out: string[] = [];
    for (const [id, b] of c.before.people) {
      const a = after.get(id);
      if (!a || !b) continue;
      const lines: string[] = [];
      for (const [k, label] of FIELDS) if (a[k] !== b[k]) lines.push(`${label}: ${short(b[k])} → ${short(a[k])}`);
      const [eb, ea] = [eventsOf(b.events), eventsOf(a.events)];
      for (const k of new Set([...eb.keys(), ...ea.keys()])) if (eb.get(k) !== ea.get(k)) lines.push(`${k}: ${short(eb.get(k))} → ${short(ea.get(k))}`);
      if (lines.length) out.push(...lines.map((l) => (c.before.people.length > 1 ? `${fullName(a)} — ${l}` : l)));
    }
    return out.slice(0, 30);
  }
  const fmt = (iso: string) => new Date(iso).toLocaleString('es-CL', { dateStyle: 'medium', timeStyle: 'short' });
</script>

<Modal title="Historial de cambios" onclose={() => (app.dialog = undefined)} wide>
  <p class="intro">Lo que se ha editado en este equipo, lo más reciente primero.</p>
  {#if error}<p class="problem">{error}</p>{/if}
  {#if !data}
    <p>Cargando…</p>
  {:else}
    <ul class="changes">
      {#each data.list as c (c.id)}
        {@const d = details(c)}
        <li>
          <span class="when">{fmt(c.at)}</span>
          <div>
            <span>{c.label}</span>
            {#if d.length}<ul class="details">{#each d as line}<li>{line}</li>{/each}</ul>{/if}
          </div>
        </li>
      {:else}
        <li class="none">Todavía no hay cambios.</li>
      {/each}
    </ul>
    {#if data.total > MAX}<p class="none">Se muestran los últimos {MAX} de {data.total}.</p>{/if}
  {/if}
</Modal>

<style>
  ul { list-style: none; margin: 0; padding: 0; }
  .changes > li { display: grid; grid-template-columns: 11em minmax(0, 1fr); gap: 0.8em; padding: 0.35em 0; border-bottom: 1px solid var(--line-soft); }
  .when { color: var(--muted); font-size: 0.85em; }
  .details { color: var(--muted); font-size: 0.85em; overflow-wrap: anywhere; }
  @media (max-width: 760px) { .changes > li { grid-template-columns: minmax(0, 1fr); gap: 0; } }
</style>
