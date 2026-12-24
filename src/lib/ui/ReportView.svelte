<script lang="ts">
  import { app, type ReportKind } from '../store/app.svelte';
  import { ancestors, descendants } from '../model/kin';
  import { EVENT_LABELS, eventText, fullName, lifeYears } from '../model/format';
  import { children, event, father, mother, spouseFamilies, spouseIn } from '../model/tree';
  import type { Family, LifeEvent, Person } from '../model/types';
  import Photo from './Photo.svelte';

  const KINDS: [ReportKind, string][] = [
    ['family', 'Hoja de grupo familiar'],
    ['ancestors', 'Antepasados'],
    ['descendants', 'Descendientes'],
    ['person', 'Ficha individual'],
  ];
  const t = $derived(app.tree!);
  const p = $derived(app.selected ?? app.primary);
  let generations = $state(5);
  let withNotes = $state(true);

  const generationsOf = $derived(p && app.report === 'ancestors' ? ancestors(t, p, generations) : []);
  const down = $derived(p && app.report === 'descendants' ? descendants(t, p, generations) : undefined);
  const today = new Date().toLocaleDateString('es-CL', { dateStyle: 'long' });
  const GENERATION = ['Persona', 'Padres', 'Abuelos', 'Bisabuelos', 'Tatarabuelos'];
  const personEvents = (x: Person) => x.events.filter((e) => eventText(e) || e.note);
  const familyLine = (f: Family) => eventText(event(f, 'MARR'));
</script>

{#snippet vital(x: Person | undefined)}
  {#if x}
    {#each ['BIRT', 'CHR', 'DEAT', 'BURI'] as k}
      {@const text = eventText(event(x, k))}
      {#if text}<div><span class="k">{EVENT_LABELS[k]}:</span> {text}</div>{/if}
    {/each}
  {/if}
{/snippet}

{#snippet eventRow(e: LifeEvent)}
  <tr><th scope="row">{EVENT_LABELS[e.type] ?? e.type}</th><td>{e.date?.text ?? ''}</td><td>{e.place ?? ''}{#if e.note}<div class="note">{e.note}</div>{/if}</td></tr>
{/snippet}

{#snippet parent(role: string, x: Person | undefined)}
  <section class="block">
    <h2>{role}: {fullName(x) || '—'} {#if x}<small>RIN {x.rin}</small>{/if}</h2>
    {@render vital(x)}
    {#if x}
      <div><span class="k">Padre:</span> {fullName(father(t, x)) || '—'}</div>
      <div><span class="k">Madre:</span> {fullName(mother(t, x)) || '—'}</div>
      {#if withNotes && x.notes.trim()}<div class="note">{x.notes}</div>{/if}
    {/if}
  </section>
{/snippet}

<div class="report">
  <div class="controls">
    <button type="button" onclick={() => (app.report = undefined)}>← Volver</button>
    <label>Reporte
      <select bind:value={app.report}>{#each KINDS as [k, label]}<option value={k}>{label}</option>{/each}</select>
    </label>
    {#if app.report === 'ancestors' || app.report === 'descendants'}
      <label>Generaciones <select bind:value={generations}>{#each [3, 4, 5, 6, 8, 10] as n}<option value={n}>{n}</option>{/each}</select></label>
    {:else}
      <label><input type="checkbox" bind:checked={withNotes} /> Con notas</label>
    {/if}
    <button type="button" class="print" onclick={() => window.print()}>Imprimir…</button>
  </div>

  {#if p}
    <article class="sheet" aria-label="Reporte">
      <h1>{KINDS.find(([k]) => k === app.report)?.[1]}</h1>
      <p class="sub">{fullName(p)} {lifeYears(p)} · RIN {p.rin} · {today}</p>

      {#if app.report === 'family'}
        {#each spouseFamilies(t, p) as f (f.id)}
          {@const s = spouseIn(t, f, p)}
          {@const [h, w] = f.wifeId === p.id ? [s, p] : [p, s]}
          <div class="family">
            {@render parent('Esposo', h)}
            {@render parent('Esposa', w)}
            <p><span class="k">Matrimonio:</span> {familyLine(f) || '—'} <small>MRIN {f.mrin}</small></p>
            {#if withNotes && f.notes.trim()}<div class="note">{f.notes}</div>{/if}
            <h2>Hijos</h2>
            <ol class="kids">
              {#each children(t, f) as c (c.id)}
                <li class="block">
                  <strong>{fullName(c)}</strong> <small>RIN {c.rin}</small>
                  {@render vital(c)}
                  {#each spouseFamilies(t, c) as cf (cf.id)}
                    <div><span class="k">Cónyuge:</span> {fullName(spouseIn(t, cf, c)) || '—'}{familyLine(cf) ? `, ${familyLine(cf)}` : ''}</div>
                  {/each}
                </li>
              {:else}<li class="empty">Sin hijos registrados</li>{/each}
            </ol>
          </div>
        {:else}
          <p>Esta persona no tiene cónyuge ni hijos registrados.</p>
        {/each}
      {:else if app.report === 'ancestors'}
        {#each generationsOf as g, i}
          <section class="generation">
            <h2>{GENERATION[i] ?? `Generación ${i + 1}`}</h2>
            <ol class="plain">
              {#each g as a (a.sosa)}
                <li class="block" value={a.sosa}><span class="num">{a.sosa}</span><div><strong>{fullName(a.person)}</strong> <small>RIN {a.person.rin}</small>{@render vital(a.person)}</div></li>
              {/each}
            </ol>
          </section>
        {/each}
        <p class="legend">El padre de cada persona lleva el doble de su número; la madre, el doble más uno.</p>
      {:else if app.report === 'descendants' && down}
        <ol class="plain">
          {#each down.list as d (d.number)}
            <li class="block" style="margin-left:{d.depth * 1.2}em">
              <span class="num">{d.number}</span>
              <div>
                <strong>{fullName(d.person)}</strong> {lifeYears(d.person)} <small>RIN {d.person.rin}</small>
                {#if d.repeated}<em>(ya aparece más arriba)</em>{/if}
                {#each d.unions as u (u.family.id)}
                  <div><span class="k">Con</span> {fullName(u.spouse) || 'cónyuge desconocido'} {u.spouse ? lifeYears(u.spouse) : ''}{familyLine(u.family) ? ` · matrimonio ${familyLine(u.family)}` : ''}</div>
                {/each}
              </div>
            </li>
          {/each}
        </ol>
        {#if down.truncated}<p>El reporte se cortó en {down.list.length} personas. Elija menos generaciones.</p>{/if}
      {:else if app.report === 'person'}
        {@const pic = p.media.find((m) => m.primary) ?? p.media[0]}
        {#if pic}<div class="portrait"><Photo media={pic} alt="Foto de {fullName(p)}" /></div>{/if}
        <table>
          <tbody>
            {#if p.nickname}<tr><th scope="row">Apodo</th><td colspan="2">{p.nickname}</td></tr>{/if}
            {#each p.altNames as n}<tr><th scope="row">Otro nombre</th><td colspan="2">{n.value}</td></tr>{/each}
            <tr><th scope="row">Padre</th><td colspan="2">{fullName(father(t, p)) || '—'}</td></tr>
            <tr><th scope="row">Madre</th><td colspan="2">{fullName(mother(t, p)) || '—'}</td></tr>
            {#each personEvents(p) as e}{@render eventRow(e)}{/each}
          </tbody>
        </table>
        {#each spouseFamilies(t, p) as f (f.id)}
          <section class="block">
            <h2>Con {fullName(spouseIn(t, f, p)) || 'cónyuge desconocido'}</h2>
            {#if familyLine(f)}<div><span class="k">Matrimonio:</span> {familyLine(f)}</div>{/if}
            <ol>{#each children(t, f) as c (c.id)}<li>{fullName(c)} {lifeYears(c)}</li>{/each}</ol>
          </section>
        {/each}
        {#if withNotes && p.notes.trim()}<h2>Notas</h2><div class="note">{p.notes}</div>{/if}
      {/if}
    </article>
  {/if}
</div>

<style>
  .report { padding: 0.6em 1em 2em; }
  .controls { display: flex; flex-wrap: wrap; gap: 0.8em; align-items: center; margin-bottom: 0.8em; }
  .controls :is(button, select) { font: inherit; padding: 0.2em 0.7em; border: 1px solid var(--line); background: var(--btn); color: var(--ink); cursor: pointer; }
  .controls .print { background: var(--sel); color: var(--sel-ink); border-color: var(--sel); }
  .controls :focus-visible { outline: 3px solid var(--focus); }
  .sheet { background: var(--box); border: 1px solid var(--line-soft); max-width: 50em; margin: 0 auto; padding: 1.5em 2em; line-height: 1.45; }
  h1 { font-size: 1.4em; margin: 0; }
  h2 { font-size: 1.05em; margin: 1em 0 0.3em; border-bottom: 1px solid var(--line-soft); }
  small, .sub, .k, .legend, .empty { color: var(--muted); }
  .note { white-space: pre-wrap; overflow-wrap: anywhere; margin: 0.4em 0; }
  .plain { list-style: none; margin: 0; padding: 0; }
  .plain li { display: flex; gap: 0.7em; padding: 0.25em 0; }
  .num { min-width: 2em; font-variant-numeric: tabular-nums; color: var(--muted); }
  .kids li { padding: 0.3em 0; }
  table { border-collapse: collapse; width: 100%; }
  th { text-align: left; font-weight: 600; }
  th, td { vertical-align: top; padding: 0.25em 0.8em 0.25em 0; border-bottom: 1px solid var(--line-soft); }
  .portrait { float: right; width: 11em; height: 13em; margin: 0 0 0.6em 1em; }
  .block { break-inside: avoid; }
  .family + .family { break-before: page; }
  @media print {
    .report { padding: 0; font-size: 11pt; color: #000; }
    .controls { display: none; }
    .sheet { border: none; max-width: none; padding: 0; background: #fff; }
    small, .sub, .k, .legend, .empty, .num { color: #333; }
    h2 { break-after: avoid; }
  }
</style>
