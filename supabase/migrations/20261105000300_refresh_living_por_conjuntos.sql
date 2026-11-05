-- refresh_living comparaba cada persona sin fechas contra todas las familias
-- (`u.id in (f.husband_id, f.wife_id)` no usa índice): con 32 mil personas no
-- terminaba. Misma regla, calculada una sola vez por conjuntos.

create or replace function public.refresh_living(p_tree uuid) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if auth.uid() is not null and not public.is_owner(p_tree) then
    raise exception 'solo el dueño puede recalcular quién está vivo' using errcode = '42501';
  end if;

  update public.persons p set is_living = d.v
  from (
    select id, public.compute_living_dated(tree_id, id) as v
    from public.persons where tree_id = p_tree
  ) d
  where p.tree_id = p_tree and p.id = d.id and d.v is not null and p.is_living is distinct from d.v;

  -- Sin fechas: vive si es padre/madre de alguien nacido hace < 60 años y sin
  -- defunción, o si su padre o madre vive.
  with parents as (
    select f.husband_id as parent_id, fc.person_id as child_id
    from public.families f
    join public.family_children fc on fc.tree_id = f.tree_id and fc.family_id = f.id
    where f.tree_id = p_tree and f.husband_id is not null
    union all
    select f.wife_id, fc.person_id
    from public.families f
    join public.family_children fc on fc.tree_id = f.tree_id and fc.family_id = f.id
    where f.tree_id = p_tree and f.wife_id is not null
  ),
  recent_parents as (
    select distinct parent_id as id
    from parents
    where public.birth_year(p_tree, child_id) > extract(year from now())::int - 60
      and not exists (
        select 1 from public.events e
        where e.tree_id = p_tree and e.person_id = parents.child_id and e.type in ('DEAT', 'BURI'))
  ),
  children_of_living as (
    select distinct fc.person_id as id
    from public.family_children fc
    join public.families f on f.tree_id = fc.tree_id and f.id = fc.family_id
    where fc.tree_id = p_tree
      and (public.compute_living_dated(p_tree, f.husband_id) is true
        or public.compute_living_dated(p_tree, f.wife_id) is true)
  )
  update public.persons p
  set is_living = (p.id in (select id from recent_parents) or p.id in (select id from children_of_living))
  where p.tree_id = p_tree
    and public.compute_living_dated(p.tree_id, p.id) is null
    and p.is_living is distinct from (p.id in (select id from recent_parents) or p.id in (select id from children_of_living));
end $$;
