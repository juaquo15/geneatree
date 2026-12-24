<script lang="ts">
  import { untrack } from 'svelte';
  import { app, type Relation } from '../store/app.svelte';
  import type { LifeEvent, MediaLink, Person, Sex } from '../model/types';
  import { EVENT_LABELS, fullName } from '../model/format';
  import { parseDate } from '../gedcom/dates';
  import { addPerson, deletePerson, linkChild, linkParent, linkSpouse, newId, setEvent, type EditTx } from '../model/edit';
  import { getPerson, spouseFamilies, spouseIn } from '../model/tree';
  import Modal from './Modal.svelte';
  import DateField from './DateField.svelte';
  import PersonPicker from './PersonPicker.svelte';
  import Photo from './Photo.svelte';
  import { storePhoto } from '../store/photos';
  import { cloud } from '../sync/cloud.svelte';

  interface Props {
    personId?: string;
    relation?: Relation;
  }
  let { personId, relation = { kind: 'none' } }: Props = $props();

  const t = app.tree!;
  const original = untrack(() => (personId ? t.people.get(personId) : undefined));
  const isNew = !original;

  const STANDARD = ['BIRT', 'CHR', 'DEAT', 'BURI'] as const;
  const isStd = (type: string) => (STANDARD as readonly string[]).includes(type);
  const OTHER_TYPES = Object.keys(EVENT_LABELS).filter((k) => !isStd(k) && !['MARR', 'DIV', 'ENGA'].includes(k));

  function defaults(): Partial<Person> {
    const d: Partial<Person> = {};
    if (relation.kind === 'father' || relation.kind === 'mother') {
      const child = t.people.get(relation.childId);
      d.sex = relation.kind === 'father' ? 'M' : 'F';
      // Costumbre hispana: el padre aporta el 1.er apellido, la madre el 2.º
      d.surname = relation.kind === 'father' ? child?.surname : child?.surname2;
    } else if (relation.kind === 'spouse') {
      const p = t.people.get(relation.personId);
      d.sex = p?.sex === 'M' ? 'F' : p?.sex === 'F' ? 'M' : 'U';
    } else if (relation.kind === 'child') {
      const fam = relation.familyId ? t.families.get(relation.familyId) : undefined;
      const parent = t.people.get(relation.parentId);
      const dad = fam ? getPerson(t, fam.husbandId) : parent?.sex === 'M' ? parent : undefined;
      const mom = fam ? getPerson(t, fam.wifeId) : parent?.sex === 'F' ? parent : undefined;
      d.surname = dad?.surname ?? '';
      d.surname2 = mom?.surname ?? '';
    }
    return d;
  }
  const init = original ?? defaults();
  const ev = (type: string) => original?.events.find((e) => e.type === type);

  let sex = $state<Sex>(init.sex ?? 'U');
  let title = $state(init.title ?? '');
  let givenNames = $state(init.givenNames ?? '');
  let surname = $state(init.surname ?? '');
  let surname2 = $state(init.surname2 ?? '');
  let suffix = $state(init.suffix ?? '');
  let nickname = $state(init.nickname ?? '');
  let notes = $state(init.notes ?? '');
  let std = $state(
    Object.fromEntries(STANDARD.map((k) => [k, { date: ev(k)?.date?.text ?? '', place: ev(k)?.place ?? '' }])) as Record<
      (typeof STANDARD)[number],
      { date: string; place: string }
    >,
  );
  let others = $state(
    (original?.events ?? [])
      .filter((e) => !isStd(e.type))
      .map((e) => ({ orig: e as LifeEvent | undefined, type: e.type, date: e.date?.text ?? '', place: e.place ?? '' })),
  );

  // raw: se guardan tal cual en la persona.
  const initialMedia = original?.media ?? [];
  let media = $state.raw<MediaLink[]>(initialMedia);
  let addingPhotos = $state(false);

  async function addPhotos(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const files = [...(input.files ?? [])];
    input.value = '';
    problem = '';
    addingPhotos = true;
    for (const f of files) {
      const file = `foto-${newId()}.jpg`;
      try {
        await storePhoto(file, f);
        media = [...media, { file, title: f.name.replace(/\.[^.]+$/, ''), format: 'jpeg', ...(media.length ? {} : { primary: true }) }];
      } catch {
        problem = `No se pudo abrir "${f.name}" como imagen.`;
      }
    }
    addingPhotos = false;
  }
  const setPrimary = (i: number) => (media = media.map((m, j) => (j === i ? { ...m, primary: true } : m.primary ? { ...m, primary: false } : m)));

  const fields = () => ({ sex, title, givenNames, surname, surname2, suffix, nickname, notes });
  const otherKey = () => JSON.stringify(others.map((o) => [o.type, o.date, o.place]));
  const stdKey = (k: (typeof STANDARD)[number]) => JSON.stringify(std[k]);
  const written = () => JSON.stringify([fields(), std, otherKey()]);
  const first = { fields: fields(), std: Object.fromEntries(STANDARD.map((k) => [k, stdKey(k)])), others: otherKey(), all: written() };
  const dirty = $derived(!app.readOnly && (addingPhotos || media !== initialMedia || written() !== first.all));

  let mode = $state<'form' | 'pick' | 'pick-family'>('form');
  let picked = $state<Person | undefined>();
  let confirmDelete = $state(false);
  let problem = $state('');

  const RELATION_WORD = { father: 'padre', mother: 'madre', spouse: 'cónyuge', child: 'hijo/a', none: '' };
  const anchorId = $derived(
    'childId' in relation ? relation.childId : 'personId' in relation ? relation.personId : 'parentId' in relation ? relation.parentId : undefined,
  );
  const anchorName = $derived(anchorId ? fullName(t.people.get(anchorId)) : '');

  const heading = $derived(
    !isNew
      ? `Editar persona · RIN ${original!.rin}`
      : relation.kind === 'none'
        ? 'Agregar persona sin vínculos'
        : `Agregar ${RELATION_WORD[relation.kind]} de ${anchorName}`,
  );

  const close = () => (app.dialog = undefined);

  /** Solo toca lo que se cambió aquí: lo demás pudo llegar de otro equipo con el editor abierto. */
  function applyForm(tx: EditTx, id: string) {
    const p = tx.person(id);
    const now = fields();
    for (const k of Object.keys(now) as (keyof typeof now)[]) {
      if (isNew || now[k] !== first.fields[k]) Object.assign(p, { [k]: k === 'notes' ? now[k] : now[k].trim() });
    }
    const changedStd = STANDARD.filter((k) => stdKey(k) !== first.std[k]);
    for (const k of changedStd) setEvent(p.events, k, std[k].date, std[k].place);
    if (otherKey() !== first.others) applyOthers(p);
    else if (changedStd.length) p.events = [...p.events.filter((e) => isStd(e.type)), ...p.events.filter((e) => !isStd(e.type))];
    if (media !== initialMedia) p.media = structuredClone(media);
  }

  function applyOthers(p: Person) {
    const kept = p.events.filter((e) => isStd(e.type));
    for (const o of others) {
      const date = o.date.trim();
      const place = o.place.trim();
      const base: LifeEvent = o.orig ? structuredClone($state.snapshot(o.orig)) : { type: o.type };
      // Uno importado sin fecha ni lugar puede tener otros datos (una dirección), o decir solo que ocurrió.
      const untouched = o.orig && o.type === o.orig.type && o.date === (o.orig.date?.text ?? '') && o.place === (o.orig.place ?? '');
      if (!untouched && !date && !place && !base.note && !base.cause && !base.extra?.length) continue;
      base.type = o.type;
      if (date) base.date = base.date?.text === o.date ? base.date : parseDate(o.date);
      else delete base.date;
      if (place) base.place = place;
      else delete base.place;
      kept.push(base);
    }
    p.events = kept;
  }

  function label(name: string) {
    return name || 'persona sin nombre';
  }

  function link(tx: EditTx, id: string, familyId?: string) {
    switch (relation.kind) {
      case 'father':
      case 'mother':
        linkParent(tx, relation.childId, id, relation.kind, familyId);
        break;
      case 'spouse':
        linkSpouse(tx, relation.personId, id, relation.familyId);
        break;
      case 'child':
        linkChild(tx, id, relation.parentId, relation.familyId);
        break;
    }
  }

  function save() {
    if (app.readOnly || addingPhotos) return;
    problem = '';
    if (!givenNames.trim() && !surname.trim() && !surname2.trim()) {
      problem = 'Escriba al menos un nombre o un apellido.';
      return;
    }
    const name = [title, givenNames, surname, surname2].filter((s) => s.trim()).join(' ');
    try {
      if (original) {
        app.edit(`Editar: ${label(name)}`, (tx) => applyForm(tx, original.id));
        if (media !== initialMedia) cloud.photosAdded();
      } else {
        const newId = app.edit(`Agregar: ${label(name)}`, (tx) => {
          const id = addPerson(tx, { sex });
          applyForm(tx, id);
          link(tx, id);
          return id;
        });
        if (relation.kind === 'none') app.makePrimary(newId);
        else app.selectedId = newId;
      }
      close();
    } catch (e) {
      problem = String(e instanceof Error ? e.message : e);
    }
  }

  /** Matrimonios del padre/madre elegido donde podría encajar el hijo. */
  const familyOptions = $derived.by(() => {
    if (!picked || (relation.kind !== 'father' && relation.kind !== 'mother')) return [];
    const childId = relation.childId;
    const key = relation.kind === 'father' ? 'husbandId' : 'wifeId';
    return spouseFamilies(t, picked).filter((f) => f[key] === picked!.id && !f.childIds.includes(childId));
  });

  function pick(p: Person) {
    picked = p;
    if (familyOptions.length > 0) mode = 'pick-family';
    else linkExisting();
  }

  function linkExisting(familyId?: string) {
    problem = '';
    const p = picked!;
    try {
      app.edit(`Vincular: ${fullName(p)} como ${RELATION_WORD[relation.kind]} de ${anchorName}`, (tx) => link(tx, p.id, familyId));
      app.selectedId = p.id;
      close();
    } catch (e) {
      problem = String(e instanceof Error ? e.message : e);
      mode = 'form';
    }
  }

  function remove() {
    if (!original) return;
    const name = fullName(original);
    app.edit(`Eliminar: ${label(name)}`, (tx) => deletePerson(tx, original.id), { trashPersonId: original.id });
    close();
  }

  function onkey(e: KeyboardEvent) {
    if (e.key === 'Enter' && e.ctrlKey && mode === 'form') {
      e.preventDefault();
      save();
    }
  }
</script>

<Modal title={heading} onclose={close} {dirty} wide>
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div onkeydown={onkey}>
    {#if isNew && relation.kind !== 'none'}
      <p class="choice">
        {#if mode === 'form'}
          ¿Ya está en el archivo? <button type="button" class="linkbtn" onclick={() => (mode = 'pick')}>Elegir una persona existente…</button>
        {:else}
          <button type="button" class="linkbtn" onclick={() => (mode = 'form')}>← Volver a crear una persona nueva</button>
        {/if}
      </p>
    {/if}

    {#if mode === 'pick'}
      <PersonPicker onpick={pick} exclude={anchorId ? [anchorId] : []} label="Buscar" />
    {:else if mode === 'pick-family' && picked}
      <p>{fullName(picked)} tiene {familyOptions.length === 1 ? 'un matrimonio' : 'varios matrimonios'}. ¿De cuál es hijo/a {anchorName}?</p>
      <div class="options">
        {#each familyOptions as f (f.id)}
          <button type="button" class="btn" onclick={() => linkExisting(f.id)}>
            Con {fullName(spouseIn(t, f, picked)) || 'cónyuge desconocido'}
          </button>
        {/each}
        <button type="button" class="btn" onclick={() => linkExisting()}>Otro / no se sabe</button>
      </div>
    {:else}
      <fieldset disabled={app.readOnly}>
      <div class="grid names">
        <label for="pe-sex">Sexo</label>
        <select id="pe-sex" bind:value={sex}>
          <option value="M">Masculino</option>
          <option value="F">Femenino</option>
          <option value="U">Desconocido</option>
        </select>
        <label for="pe-title">Título</label>
        <input id="pe-title" bind:value={title} placeholder="Capitán, Fray, Doctor…" list="titles" />
        <label for="pe-given">Nombres</label>
        <input id="pe-given" bind:value={givenNames} data-autofocus />
        <label for="pe-sur">Apellido paterno</label>
        <input id="pe-sur" bind:value={surname} />
        <label for="pe-sur2">Apellido materno</label>
        <input id="pe-sur2" bind:value={surname2} />
        <label for="pe-nick">Apodo</label>
        <input id="pe-nick" bind:value={nickname} />
        <label for="pe-suffix">Sufijo</label>
        <input id="pe-suffix" bind:value={suffix} placeholder="Jr., hijo…" />
      </div>
      <datalist id="titles">
        {#each ['Capitán', 'Maestre de Campo', 'Doctor', 'General', 'Fray', 'Teniente', 'Alférez', 'Presbítero', 'Sargento Mayor', 'Coronel', 'Licenciado', 'Don', 'Doña'] as v}<option value={v}></option>{/each}
      </datalist>

      <h3>Eventos</h3>
      <div class="grid events">
        <span></span><span class="colhead">Fecha</span><span class="colhead">Lugar</span><span></span>
        {#each STANDARD as k}
          <label for="pe-{k}-date">{EVENT_LABELS[k]}</label>
          <DateField id="pe-{k}-date" label="Fecha de {EVENT_LABELS[k]}" bind:value={std[k].date} />
          <input aria-label="Lugar de {EVENT_LABELS[k]}" bind:value={std[k].place} list="places" />
          <span></span>
        {/each}
        {#each others as o, i}
          <select aria-label="Tipo de evento" bind:value={o.type}>
            {#if !OTHER_TYPES.includes(o.type)}<option value={o.type}>{EVENT_LABELS[o.type] ?? o.type}</option>{/if}
            {#each OTHER_TYPES as k}<option value={k}>{EVENT_LABELS[k]}</option>{/each}
          </select>
          <DateField id="pe-o{i}-date" label="Fecha" bind:value={o.date} />
          <input aria-label="Lugar o descripción" bind:value={o.place} list="places" />
          <button type="button" class="btn" aria-label="Quitar evento" onclick={() => others.splice(i, 1)}>✕</button>
        {/each}
      </div>
      <button type="button" class="linkbtn" onclick={() => others.push({ orig: undefined, type: 'OCCU', date: '', place: '' })}>＋ Otro evento</button>

      <h3><label for="pe-notes">Notas</label></h3>
      <textarea id="pe-notes" bind:value={notes} rows="9"></textarea>

      <h3>Fotos y documentos</h3>
      {#if media.length}
        <ul class="media">
          {#each media as m, i (m.file + i)}
            <li>
              <div class="thumb"><Photo media={m} alt={m.title || m.file} /></div>
              <span>{m.title || m.file} <small>{m.file}</small></span>
              <button type="button" class="btn" disabled={m.primary} onclick={() => setPrimary(i)}>{m.primary ? 'Principal' : 'Hacer principal'}</button>
              <button type="button" class="btn" aria-label="Quitar foto" onclick={() => (media = media.filter((_, j) => j !== i))}>✕</button>
            </li>
          {/each}
        </ul>
      {/if}
      <label class="linkbtn addphoto">
        ＋ Agregar foto…
        <input type="file" accept="image/*" multiple onchange={addPhotos} aria-label="Agregar foto" />
      </label>
      {#if addingPhotos}<span role="status">Preparando…</span>{/if}
      </fieldset>
    {/if}
    {#if problem}<p class="problem" role="alert">{problem}</p>{/if}
  </div>

  {#snippet footer(cancel)}
    {#if confirmDelete}
      <span class="confirm">¿Eliminar a {fullName(original)}? Podrá recuperarla desde la Papelera durante 30 días.</span>
      <button type="button" class="btn danger" onclick={remove}>Sí, eliminar</button>
      <button type="button" class="btn" onclick={() => (confirmDelete = false)}>No</button>
    {:else}
      {#if original && !app.readOnly}
        <button type="button" class="btn danger left" onclick={() => (confirmDelete = true)}>Eliminar…</button>
      {/if}
      <button type="button" class="btn" onclick={cancel}>{app.readOnly ? 'Cerrar' : 'Cancelar'}</button>
      {#if mode === 'form' && !app.readOnly}
        <button type="button" class="btn primary" onclick={save} disabled={addingPhotos} title="Ctrl+Enter">Guardar</button>
      {/if}
    {/if}
  {/snippet}
</Modal>

<style>
  .grid { display: grid; gap: 0.3em 0.6em; align-items: start; }
  .names { grid-template-columns: max-content minmax(0, 1fr) max-content minmax(0, 1fr); align-items: center; }
  .events { grid-template-columns: max-content minmax(0, 1fr) minmax(0, 1.3fr) 2.2em; }
  .events > label, .events > select { padding-top: 0.2em; }
  textarea { line-height: 1.5; }
  .choice { margin: 0 0 0.8em; padding: 0.4em 0.6em; background: var(--info-bg); }
  .options { display: flex; flex-direction: column; gap: 0.4em; align-items: flex-start; }
  .problem { padding: 0.3em 0.6em; }
  .left, .confirm { margin-right: auto; }
  fieldset { border: none; margin: 0; padding: 0; min-width: 0; }
  .media { list-style: none; margin: 0 0 0.5em; padding: 0; }
  .media li { display: flex; align-items: center; gap: 0.6em; padding: 0.3em 0; border-bottom: 1px solid var(--line-soft); }
  .media li > span { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  .media small { color: var(--muted); display: block; font-size: 0.8em; }
  .thumb { width: 5em; max-height: 6em; display: flex; }
  .addphoto { position: relative; display: inline-block; overflow: hidden; }
  .addphoto input { position: absolute; inset: 0; opacity: 0; cursor: pointer; width: 100%; }
  .addphoto:focus-within { outline: 3px solid var(--focus); }
  @media (max-width: 760px) {
    .names { grid-template-columns: max-content minmax(0, 1fr); }
    .events { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) 2.2em; }
    .events > label, .events > select, .events > span:first-child { grid-column: 1 / -1; }
    .colhead { display: none; }
  }
</style>
