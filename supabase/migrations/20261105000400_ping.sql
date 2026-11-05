-- Latido para que el proyecto gratuito no se pause por inactividad.
-- No lee ninguna tabla ni expone datos: devuelve un texto fijo.

create function public.ping() returns text
language sql stable security invoker set search_path = ''
as $$ select 'ok' $$;

revoke all on function public.ping() from public;
grant execute on function public.ping() to anon, authenticated;
