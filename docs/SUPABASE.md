# Supabase: puesta en marcha y migración

Pasos manuales que necesitan una cuenta de Supabase. Todo lo que se puede
probar sin ella ya está cubierto por los tests (`tests/db/`, PGlite).

## 1. Proyectos

Crear dos proyectos gratuitos: `geneatree-test` (solo datos ficticios) y
`geneatree-prod` (datos reales). En ambos:

- **Authentication → Sign In / Providers → Email**: activar correo + contraseña y
  **desactivar "Allow new users to sign up"** (registro solo por invitación).

## 2. Esquema

Aplicar en orden los archivos de `supabase/migrations/`, en el SQL Editor del
panel o con la CLI de Supabase (`supabase link` + `supabase db push`).

## 3. Ping (`.github/workflows/keepalive.yml`)

La acción llama cada 3 días a `public.ping()` (migración `20261105000400_ping.sql`, devuelve
`"ok"`) con la clave pública del proyecto, que no es secreta. Probarlo con
*Actions → Mantener activo Supabase → Run workflow*. GitHub desactiva las acciones
programadas tras 60 días sin commits en el repo: si pasa, reactivarla desde la misma pantalla.

## 4. Migrar el GEDCOM

`scripts/migrate.ts` entra con el correo y la contraseña del dueño (la clave `service_role`
no se usa), así que todo pasa por RLS. Necesita en `.env.local`: `SUPABASE_URL`,
`SUPABASE_PUBLISHABLE_KEY`, `TREE_ID`, `MIGRATE_EMAIL` y `MIGRATE_PASSWORD` (ver `.env.example`).
El árbol (`trees` + fila de dueño en `tree_members`) debe existir ya.

```sh
npm run migrate -- ruta/al/archivo.ged --dry   # cuenta los cambios, no escribe
npm run migrate -- ruta/al/archivo.ged
```

- Escribe solo diferencias: repetirlo sin cambios no escribe nada ni llena `change_log`.
- Quien ya no está en el GEDCOM se retira con `deleted_at` y vuelve si reaparece.
- No es una transacción: si se corta, volver a ejecutarlo termina el trabajo.
- `media.storage_path` y `living_override` no se tocan.

## 5. Fotos y respaldos

Aplicar `supabase/migrations/20261224000000_fotos_y_respaldos.sql` (SQL Editor). Crea los buckets
privados `fotos` y `respaldos`. Hasta entonces la app sincroniza los datos igual, pero las
fotos quedan solo en cada equipo y no hay respaldo semanal.

Para restaurar un respaldo: *Storage → respaldos*, descargar el `.ged.gz`, descomprimirlo y
volver al paso 4 (`npm run migrate`, primero con `--dry`).

## 6. Entregar el árbol a otra cuenta

Cada árbol tiene **un solo dueño** (`tree_members_one_owner_idx`). Solo el dueño sincroniza
por diferencias y sube respaldos, así que conviene que lo sea quien edita a diario.

1. Hacer antes la última migración: `migrate.ts` necesita ser dueño para recalcular quién está vivo.
2. *Authentication → Users → Add user*, con correo, contraseña y "Auto Confirm User".
3. En el SQL Editor, reemplazando los dos correos y el id del árbol:

```sql
do $$
declare
  arbol uuid := 'ID-DEL-ARBOL';
  actual uuid := (select id from auth.users where email = lower('CORREO-ACTUAL'));
  nuevo uuid := (select id from auth.users where email = lower('CORREO-NUEVO'));
begin
  if nuevo is null then raise exception 'No hay una cuenta con el correo nuevo: no se cambió nada'; end if;
  update public.tree_members set role = 'editor' where tree_id = arbol and user_id = actual and role = 'owner';
  if not found then raise exception 'El correo actual no es dueño de ese árbol: no se cambió nada'; end if;
  insert into public.tree_members (tree_id, user_id, role) values (arbol, nuevo, 'owner')
  on conflict (tree_id, user_id) do update set role = 'owner';
end $$;
```

   Si un correo está mal escrito, se detiene sin cambiar nada. El dueño anterior queda como
   editor: su equipo recibe lo que escriban otros al abrir la app, como mucho cada 12 horas.

4. En el equipo de esa persona: entrar en geneatree.pages.dev, esperar la descarga y usar
   *Instalar GeneaTree* en la barra de direcciones de Chrome o Edge.
