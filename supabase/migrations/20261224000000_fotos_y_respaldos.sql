-- Buckets privados para fotos y respaldos semanales. Los objetos se llaman
-- `<tree_id>/<archivo>`: el árbol sale del nombre y las políticas usan la membresía.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('fotos', 'fotos', false, 5242880, array['image/jpeg']),
  ('respaldos', 'respaldos', false, 52428800, array['application/gzip'])
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- null si el nombre no empieza con un uuid: un nombre ajeno no debe dar error de conversión.
create function public.object_tree(p_name text) returns uuid
language sql immutable set search_path = ''
as $$
  select case
    when p_name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/'
    then split_part(p_name, '/', 1)::uuid
  end
$$;
revoke all on function public.object_tree(text) from public, anon;
grant execute on function public.object_tree(text) to authenticated;

-- Un lector solo abre las fotos que ve en media_visible (nunca las de personas vivas).
create policy fotos_read on storage.objects for select to authenticated
  using (bucket_id = 'fotos' and (
    public.can_write(public.object_tree(name))
    or exists (
      select 1 from public.media_visible m
      where m.tree_id = public.object_tree(name) and m.storage_path = name)
  ));
create policy fotos_ins on storage.objects for insert to authenticated
  with check (bucket_id = 'fotos' and public.can_write(public.object_tree(name)));
create policy fotos_upd on storage.objects for update to authenticated
  using (bucket_id = 'fotos' and public.can_write(public.object_tree(name)))
  with check (bucket_id = 'fotos' and public.can_write(public.object_tree(name)));
create policy fotos_del on storage.objects for delete to authenticated
  using (bucket_id = 'fotos' and public.can_write(public.object_tree(name)));

-- Los respaldos llevan los datos de las personas vivas: solo el dueño.
create policy respaldos_owner on storage.objects for all to authenticated
  using (bucket_id = 'respaldos' and public.is_owner(public.object_tree(name)))
  with check (bucket_id = 'respaldos' and public.is_owner(public.object_tree(name)));
