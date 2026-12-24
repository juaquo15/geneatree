# Plan de desarrollo: GeneaTree

**Meta:** entregar a un usuario de PAF 5 (regalo de Navidad, **25 dic 2026**) una app web
que se sienta como PAF, con sus ~32.500 personas en la nube, usable sin conexión y
con respaldo automático.

**Restricción clave:** el usuario final no podrá validar antes de la entrega. Por eso
cada fase tiene criterios de aceptación verificables por test o comparando contra PAF 5
(instalado en el equipo de desarrollo), en vez de depender de su opinión.

Estado: ✅ hecho · 🔶 probado en local, falta en Supabase · 🔜 siguiente · ⬜ pendiente

---

## Calendario

| Semana | Fechas | Hito |
|---|---|---|
| 1 | 3–9 nov | **H0** Fundaciones: CI, tests e2e, publicación |
| 2–3 | 10–23 nov | **H1** Edición completa (local) |
| 3–4 | 17–30 nov | **H2** Backend Supabase: esquema, RLS, login, migración |
| 5 | 1–7 dic | **H3** Sincronización offline + app instalable |
| 6 | 8–14 dic | **H4** Fotos, reportes imprimibles, exportar GEDCOM |
| 7 | 15–21 dic | **H5** Endurecimiento: seguridad, rendimiento, aceptación |
| 8 | 22–25 dic | **H6** Entrega |
| — | 2027 | **H7** Después de Navidad |

Si algo se atrasa, se recorta en este orden: H4 reportes → H4 fotos → H3 instalable.
**Nunca** se recorta: RLS, respaldos, ni la importación final de datos.

---

## H0 · Fundaciones (3–9 nov)

- ✅ Importador GEDCOM con prueba contra el archivo real (32.497 / 12.431)
- ✅ Vistas Familia, Pedigrí, Individuos; ficha de persona; IndexedDB
- ✅ CI en GitHub Actions: tipos, tests, build, auditoría, secretos, guardia de datos
- ✅ Dependabot y `SECURITY.md`
- ✅ Repo público y demo en https://geneatree.pages.dev (sin datos; pide iniciar sesión)
- ✅ Encabezados de seguridad en el servidor (`public/_headers`: CSP con `frame-ancestors`,
  HSTS, nosniff…) verificados en cada despliegue
- ✅ Tests e2e con Playwright sobre `tests/fixtures` (F-04..F-08, S-04, S-05), también en CI
- ✅ Acciones de GitHub fijadas por SHA (Dependabot las mantiene)

**Aceptación:** CI verde en `main`; el sitio publicado muestra la pantalla de entrada.

## H1 · Edición (10–23 nov)

Todo local primero (IndexedDB); la nube llega en H2/H3 sin cambiar la UI.

- ✅ Pantalla "Editar individuo" al estilo PAF (Enter o doble clic): nombres, apellido
  paterno/materno, título, sexo, apodo, sufijo, eventos estándar + otros, notas
- ✅ Campo fecha con interpretación en vivo ("4 Ago 1924 → ✓ 4 de agosto de 1924")
  y aviso si no se entiende (se guarda igual)
- ✅ Agregar padre, madre, cónyuge, hijo (apellidos sugeridos según costumbre hispana)
  o persona sin vínculos; botones "＋ Agregar" en lugares vacíos de Familia y Pedigrí
- ✅ Vincular personas existentes (buscador), eligiendo el matrimonio cuando hay varios
- ✅ Editar matrimonio/divorcio y notas de familia; quitar cónyuges/hijos; ordenar hijos
  (↑↓, Alt+↑/↓, "Ordenar por nacimiento")
- ✅ Eliminar persona con confirmación → Papelera (30 días) → Restaurar con sus vínculos
- ✅ Deshacer (Ctrl+Z, últimas 50 acciones de la sesión)
- ✅ Registro de cambios local con estado antes/después de cada edición
- ✅ Lista "Fechas por revisar" con salto al editor
- ✅ Búsqueda en nombres, lugares y notas (Ctrl+F) con fragmento resaltado
- ✅ Guardado incremental en IndexedDB (solo registros tocados) + indicador "Guardado ✓"
- ✅ Ver el historial de cambios en pantalla
- ⬜ Aceptación A-05 contra PAF (crear 3 generaciones sin mouse): se hace en H5

**Aceptación:** catálogo F-10 a F-19 verde; se puede reproducir en la app, sin mouse,
la creación de una familia de 3 generaciones hecha en PAF y el resultado coincide.

## H2 · Backend Supabase (17–30 nov)

Dos proyectos gratuitos: **`geneatree-prod`** (datos reales) y **`geneatree-test`**
(solo datos ficticios, para CI). Las claves `service_role` nunca salen del equipo
local ni de los secretos de GitHub.

- ✅ Esquema SQL versionado en `supabase/migrations/` (probado en PGlite; las migraciones del 5 de noviembre ya están aplicadas al proyecto de Supabase, `20261125000000_campos_gedcom` aplicada el 6 de dic de 2026; el ping desde GitHub también se verificó ese día).
  Incluye los campos que el GEDCOM necesita para exportar sin pérdida (orden de matrimonios,
  `CHAN`, orden y tags de fotos):
  `trees`, `tree_members (tree_id, user_id, role: owner|editor|viewer)`,
  `persons`, `families`, `family_children`, `events`, `media`, `change_log`
- ✅ RLS en **todas** las tablas; ninguna tabla accesible a `anon`
- ✅ Privacidad de vivos (vistas `*_visible`, `refresh_living`, `living_override` solo del dueño): los `viewer` ven a una persona viva solo como
  "Persona viva" + vínculos (sin fechas, lugares ni notas). Regla: sin defunción ni
  entierro y nacida (o bautizada) hace < 110 años; sin fechas, no vive
- ✅ Login con correo + contraseña, sesión larga ("recordarme"), sin pantalla de registro
- ⬜ **Antes de entregar** (el 24 de dic seguía abierto): desactivar el registro en el panel de Supabase (Authentication → Sign In / Providers →
  "Allow new users to sign up") y activar la protección de contraseñas filtradas
- ✅ Script local `scripts/migrate.ts`: GEDCOM → Supabase, idempotente por `_UID`.
  Corrido contra el proyecto real el 6 de dic de 2026 (32.497 personas, 12.431 familias): un
  segundo `--dry` sobre el mismo GEDCOM dio 0 cambios (F-41)
- ✅ `migrate.ts` reimporta escribiendo solo diferencias (`src/lib/sync/plan.ts`): repetirlo no
  escribe nada ni llena `change_log`, conserva `media.storage_path`, retira con `deleted_at` a
  quien ya no está en el GEDCOM y lo reactiva si vuelve; `--dry` muestra los cambios sin escribir.
  No es una transacción: si se corta, volver a ejecutarlo converge
- ✅ Acción programada (`.github/workflows/keepalive.yml`, cada 3 días) que llama a `public.ping()`
  para que el proyecto gratuito no se pause
- ✅ Respaldo semanal: la app del dueño sube el GEDCOM comprimido al bucket privado `respaldos`
  (quedan los 12 últimos). Buckets creados en Supabase el 24 de dic de 2026; falta ver el primer respaldo real
  El 24 de dic se corrigió el tipo del archivo (el bucket lo habría rechazado); falta ver el primer respaldo real

**Aceptación:** catálogo S-01 a S-12 verde contra `geneatree-test`; migración del
archivo real a `prod` con conteos idénticos (personas, familias, eventos, notas).

## H3 · Sincronización offline (1–7 dic)

- ✅ Bandeja de salida en IndexedDB, escrita junto con cada edición; reintentos con espera creciente
- ✅ Descarga incremental por `change_log` (incluye borrados y vínculos, que `updated_at` no muestra).
  Solo el dueño lee `change_log`: editores y lectores bajan todo cada 12 horas
- ✅ Conflictos: se combinan por campo contra la última versión común; en el mismo campo gana lo
  último enviado y el valor pisado queda en `change_log`
- ✅ Indicador: "Guardado ✓ en la nube", "Sin conexión — 3 cambios pendientes"
- ✅ PWA instalable; abre sin conexión (`src/sw.js`)
- ✅ Arranque desde IndexedDB y sincronización después; una sola ventana a la vez
- ✅ Descarga completa del proyecto real probada en solo lectura el 24 de dic de 2026:
  32.497 personas y 12.431 familias en 16 s. El **envío** solo se ha probado en PGlite y con nube simulada

**Aceptación:** F-30 a F-35 verde (incluye editar sin red, cerrar, reabrir y sincronizar).

## H4 · Fotos, reportes, exportación (8–14 dic)

- ✅ Cargador masivo: elegir la carpeta `genes\`, emparejar con las rutas `OBJE` y reducir a 1600 px.
  Falta correrlo con las 286 fotos reales
- ✅ Bucket privado `fotos` con políticas por rol; copia local para verlas sin conexión (migración aplicada el 24 de dic de 2026)
- ✅ Agregar fotos desde la ficha y elegir la principal
- ✅ Reportes para imprimir: hoja de grupo familiar, antepasados, descendientes, ficha individual
- ✅ Exportar GEDCOM 5.5 (vuelve a poner el materno en `NSFX` para compatibilidad), con botón en la barra
- ⬜ Comprobar que el GEDCOM exportado abre en PAF 5 sin errores

**Aceptación:** prueba de ida y vuelta (F-40): importar → exportar → importar da los
mismos datos; el GEDCOM exportado abre en PAF 5 sin errores.

## H5 · Endurecimiento (15–21 dic)

- ⬜ Revisión de seguridad completa (catálogo S-*), incluida revisión manual de políticas RLS
- 🔶 Rendimiento en "computador lento": Chrome con CPU ×6 más lenta.
  Metas: abrir < 3 s desde caché, cambiar de persona < 100 ms, buscar < 200 ms.
  Medido el 24 de dic: abrir 2,1–2,6 s (versión anterior, alternando en el mismo equipo: 2,3–2,9 s); con el equipo cargado llegó a 5 s
- 🔶 Accesibilidad: contraste AA calculado para los colores del tema y letra de 20 px; falta la sesión completa solo con teclado (A-05)
- ⬜ Prueba de aceptación completa contra PAF (A-*), con capturas lado a lado
- ✅ Guía de una página (`docs/guia.pdf`, y en la app en *Ayuda*)

### Dominio propio

- ✅ Migrado de `juaquo15.github.io` a Cloudflare Pages (`geneatree.pages.dev`); GitHub Pages apagado
- ⬜ Opcional: dominio propio conectado a Cloudflare Pages (actualizar URLs permitidas en Supabase Auth)

## H6 · Entrega (22–25 dic)

1. Pedir al usuario un **último export GEDCOM** de PAF (él sigue editando hasta entonces)
2. `scripts/migrate.ts` a `prod`; verificar conteos contra el diálogo de PAF
3. Crear su cuenta y transferirle el árbol (solo puede haber un `owner`: ver `docs/SUPABASE.md`, paso 6); instalar la app en su Chrome/Edge; dejar sesión iniciada
4. Mantener PAF instalado como respaldo durante enero
5. Entregar la guía impresa

## H7 · Después de Navidad

- ✅ Detección y unión de personas repetidas · unificar lugares · búsqueda por sonido · descendencia (reporte)
- ⬜ Invitar lectores desde la app · reportes adicionales

---

## Catálogo de tests

### Funcionales (Vitest = unidad, Playwright = e2e con datos ficticios)

| ID | Qué se prueba | Tipo | Estado |
|---|---|---|---|
| F-01 | Fechas: 47 formatos reales en español se interpretan; los inválidos no inventan fecha | unidad | ✅ |
| F-02 | Importador: conteos, NSFX→materno, NPFX→título, CONC/CONT, `_UID`, tags conservados | unidad | ✅ |
| F-03 | Importador contra archivo real (solo local, `GED_PATH`) sin referencias rotas | unidad | ✅ |
| F-04 | Vista Familia muestra padres, cónyuge, hijos y matrimonio del fixture | e2e | ✅ |
| F-05 | Teclas F, M, C, Inicio, Ctrl+Inicio, Ctrl+S navegan como PAF | e2e | ✅ |
| F-06 | Pedigrí: 5 generaciones, flechas de continuación, RePág/AvPág | e2e | ✅ |
| F-07 | Individuos: orden por nombre/RIN, búsqueda por apellido y RIN | e2e | ✅ |
| F-08 | Recargar la página conserva el árbol (IndexedDB) | e2e | ✅ |
| F-10–19 | Edición: editar, fecha en vivo, agregar madre/hijo, vincular existente, papelera, deshacer, persistencia, buscar en notas, fechas por revisar | e2e | ✅ |
| F-20 | Motor de edición: vínculos siempre bidireccionales, deshacer exacto, restaurar sin pisar ediciones posteriores | unidad | ✅ |
| F-30–35 | Nube simulada: bajar, editar sin red, reabrir, sincronizar, conflicto, árbol local previo, lector | e2e | ✅ |
| F-36 | Dos equipos contra el esquema real: conflictos, cortes, RIN repetidos, restaurar | integración (PGlite) | ✅ |
| F-40 | Ida y vuelta GEDCOM sin pérdida (`tests/export.test.ts`; con el archivo real solo en local, `GED_PATH`) | unidad | ✅ |
| F-41 | Migración idempotente: correrla dos veces no duplica | integración (PGlite) | ✅ |
| F-50–55 | Reportes, historial, fotos, repetidos, lugares, instalable | e2e | ✅ |
| F-60–69 | Editores: Esc pregunta, cancelar el selector de fotos no cierra, no se pisa lo llegado de otro equipo ni se pierden eventos sin interpretar; una sola ventana guarda; aviso de versión nueva, copia local bloqueada, Salir con pendientes | e2e | ✅ |
| F-70 | Al traspasar el árbol, el equipo del dueño anterior sigue recibiendo cambios; el SQL de `docs/SUPABASE.md` se detiene si un correo está mal | e2e + integración (PGlite) | ✅ |
| P-01 | Archivo real (32k) con CPU ×6 (medidas en H5): abrir supera la meta de 3 s en el equipo actual | e2e local (`GED_PATH`) | 🔶 |

### Seguridad

| ID | Qué se prueba | Cómo | Estado |
|---|---|---|---|
| S-01 | Ningún `.ged`/`.paf`/foto real entra al repo | CI (guardia de rutas) | ✅ |
| S-02 | Sin secretos en el historial | CI (gitleaks) | ✅ |
| S-03 | Dependencias sin vulnerabilidades altas/críticas | CI (`npm audit`) + Dependabot | ✅ |
| S-04 | XSS: una nota GEDCOM con `<script>`, `<img onerror>` o `javascript:` se muestra como texto | e2e | ✅ |
| S-05 | CSP activa: sin scripts inline ni externos; `connect-src` solo a Supabase | e2e | ✅ |
| S-06 | Usuario anónimo no lee ninguna tabla | integración (PGlite); mismas políticas en Supabase (24 de dic) | ✅ |
| S-07 | Usuario de otro árbol no lee ni escribe este árbol | integración (PGlite); mismas políticas en Supabase (24 de dic) | ✅ |
| S-08 | `viewer` no puede escribir; no ve fechas/lugares/notas de vivos | integración (PGlite); mismas políticas en Supabase (24 de dic) | ✅ |
| S-09 | `editor` no puede cambiar roles ni borrar el árbol | integración (PGlite); mismas políticas en Supabase (24 de dic) | ✅ |
| S-10 | Registro público deshabilitado | integración | ⬜ |
| S-11 | Fotos y respaldos: buckets privados, acceso por rol, lector sin fotos de vivos | integración (PGlite; falta en Supabase) | 🔶 |
| S-12 | `change_log` no editable por usuarios (solo inserción vía trigger) | integración (PGlite); mismas políticas en Supabase (24 de dic) | ✅ |
| S-13 | Archivo GEDCOM malicioso (enorme, niveles absurdos, refs circulares) no cuelga la app | unidad | ✅ |
| S-14 | La clave `service_role` no aparece en el bundle publicado | CI (busca en `dist/`) | ✅ |
| S-16 | Lo retirado (papelera) no llega a los lectores (`20261224120000_retirados_ocultos.sql`) | integración (PGlite); aplicada en Supabase el 24 de dic | ✅ |
| S-15 | Revisión manual de RLS + `/security-review` antes de entregar | manual | ⬜ |

### Aceptación contra PAF (sustituye la validación del usuario)

| ID | Escenario | Estado |
|---|---|---|
| A-01 | 10 personas al azar: nombre, fechas, lugares y notas idénticos a PAF | ⬜ |
| A-02 | Misma navegación F/M/C desde RIN 1 lleva a las mismas personas que en PAF | ⬜ |
| A-03 | Personas con 2+ cónyuges y adoptados se muestran como en PAF | ⬜ |
| A-04 | Conteo final en la nube = diálogo de exportación de PAF | ⬜ |
| A-05 | Uso completo solo con teclado de una sesión típica (buscar, ver, editar nota) | ⬜ |

---

## Decisiones tomadas

- **Svelte 5 + Vite + TypeScript**: bundle principal de ~97 KB gzip hoy.
- **Supabase gratis + ping programado**; frontend en **Cloudflare Pages** (`geneatree.pages.dev`, gratis,
  despliegue desde GitHub Actions solo si CI pasa).
- **AGPL-3.0**.
- Nunca se pierde lo escrito: fechas como texto original + interpretación; tags
  desconocidos guardados en `extra`.

## Riesgos

| Riesgo | Mitigación |
|---|---|
| El usuario sigue editando PAF hasta Navidad | Migración idempotente; se reimporta el último export el 22–24 dic |
| Proyecto Supabase gratuito se pausa | Ping cada 3 días; GitHub avisa por correo si falla |
| Computador lento | Presupuesto de rendimiento P-01 (solo local, `GED_PATH`); listas virtuales; Web Worker |
| Correo de login no llega (SMTP gratuito limitado) | Contraseña en vez de enlace mágico; sesión larga |
| Pérdida de datos | Nube + copia local + respaldo semanal GEDCOM + PAF conservado en enero |
| Fotos no disponibles a tiempo | H4 fotos es recortable; las rutas quedan guardadas para después |
