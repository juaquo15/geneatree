-- Lo retirado (`deleted_at`) ya no aparecía en persons_visible ni families_visible, pero sus
-- eventos, fotos y vínculos seguían llegando a los lectores. Las columnas no cambian:
-- `create or replace` conserva los permisos.

create or replace view public.events_visible as
select e.* from public.events e
where public.can_read(e.tree_id) and (
  public.can_write(e.tree_id)
  or (e.person_id is not null and not exists (
        select 1 from public.persons p
        where p.tree_id = e.tree_id and p.id = e.person_id and (p.is_living or p.deleted_at is not null)))
  or (e.family_id is not null
      and not exists (
        select 1 from public.families f
        where f.tree_id = e.tree_id and f.id = e.family_id and f.deleted_at is not null)
      and not exists (
        select 1 from public.families f
        join public.persons p on p.tree_id = f.tree_id and p.id in (f.husband_id, f.wife_id)
        where f.tree_id = e.tree_id and f.id = e.family_id and p.is_living))
);

create or replace view public.media_visible as
select m.* from public.media m
where public.can_read(m.tree_id) and (
  public.can_write(m.tree_id)
  or not exists (
    select 1 from public.persons p
    where p.tree_id = m.tree_id and p.id = m.person_id and (p.is_living or p.deleted_at is not null))
);

create or replace view public.family_children_visible as
select fc.* from public.family_children fc
where public.can_read(fc.tree_id) and (
  public.can_write(fc.tree_id)
  or (not exists (
        select 1 from public.persons p
        where p.tree_id = fc.tree_id and p.id = fc.person_id and p.deleted_at is not null)
      and not exists (
        select 1 from public.families f
        where f.tree_id = fc.tree_id and f.id = fc.family_id and f.deleted_at is not null))
);
