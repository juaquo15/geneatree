-- Regla de "vivo" fijada por el dueño. En orden:
--   1. `living_override`, si el dueño lo fijó.
--   2. Con un evento DEAT o BURI, aunque no tenga fecha: no vive.
--   3. Con año de nacimiento (el BIRT fechado más antiguo o, si no hay, el CHR
--      fechado más antiguo): vive si nació hace menos de 110 años.
--   4. Sin esas fechas: no vive.
-- Se acaban las reglas por parentesco (padres de nacidos recientes, hijos de
-- vivos). La regla está escrita dos veces, por persona y por conjuntos para
-- todo el árbol; tests/db/vivos.test.ts comprueba que coinciden.

-- Sin fechas no vive, así que una fila nueva empieza en false.
alter table public.persons alter column is_living set default false;

drop function public.birth_year(uuid, text);

-- La llama persons_guard como `authenticated`. Quien no puede escribir en el
-- árbol (un lector, otro árbol) recibe siempre false y no averigua nada.
create function public.living_by_dates(p_tree uuid, p_person text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select case
    when bool_or(type in ('DEAT', 'BURI')) then false
    else coalesce(
      coalesce(min(date_sort) filter (where type = 'BIRT'), min(date_sort) filter (where type = 'CHR')) / 10000
        > extract(year from now())::int - 110,
      false)
  end
  from public.events
  where tree_id = p_tree and person_id = p_person
    and type in ('BIRT', 'CHR', 'DEAT', 'BURI')
    and (auth.uid() is null or public.can_write(p_tree))
$$;

create or replace function public.compute_living_dated(p_tree uuid, p_person text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce(
    (select living_override from public.persons where tree_id = p_tree and id = p_person),
    public.living_by_dates(p_tree, p_person)
  )
$$;

revoke all on function public.living_by_dates(uuid, text) from public, anon;
grant execute on function public.living_by_dates(uuid, text) to authenticated;

create or replace function public.events_living() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  tid uuid := coalesce(new.tree_id, old.tree_id);
  pid text := coalesce(new.person_id, old.person_id);
  v boolean := public.compute_living_dated(tid, pid);
begin
  update public.persons set is_living = v
  where tree_id = tid and id = pid and is_living is distinct from v;
  return null;
end $$;

create or replace function public.refresh_living(p_tree uuid) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if auth.uid() is not null and not public.is_owner(p_tree) then
    raise exception 'solo el dueño puede recalcular quién está vivo' using errcode = '42501';
  end if;

  with dates as (
    select person_id,
      bool_or(type in ('DEAT', 'BURI')) as dead,
      coalesce(min(date_sort) filter (where type = 'BIRT'), min(date_sort) filter (where type = 'CHR')) / 10000 as born
    from public.events
    where tree_id = p_tree and person_id is not null and type in ('BIRT', 'CHR', 'DEAT', 'BURI')
    group by person_id
  ),
  computed as (
    select p.id, coalesce(
      p.living_override,
      not d.dead and d.born > extract(year from now())::int - 110,
      false) as v
    from public.persons p
    left join dates d on d.person_id = p.id
    where p.tree_id = p_tree
  )
  update public.persons p set is_living = c.v
  from computed c
  where p.tree_id = p_tree and p.id = c.id and p.is_living is distinct from c.v;
end $$;

-- Los clientes no deciden quién está vivo: solo el dueño fuerza el estado.
create or replace function public.persons_guard() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if current_user = 'authenticated' then
    if tg_op = 'INSERT' then
      if new.living_override is not null then
        raise exception 'solo el dueño puede fijar living_override' using errcode = '42501';
      end if;
      -- Los eventos llevan clave foránea a la persona: al insertarla no tiene fechas.
      new.is_living := false;
    else
      new.is_living := old.is_living;
      if new.living_override is distinct from old.living_override then
        if not public.is_owner(new.tree_id) then
          raise exception 'solo el dueño puede fijar living_override' using errcode = '42501';
        end if;
        new.is_living := coalesce(new.living_override, public.living_by_dates(new.tree_id, new.id));
      end if;
    end if;
  end if;
  return new;
end $$;
