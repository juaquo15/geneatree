# GeneaTree

Árbol genealógico web, liviano y con copia local en el navegador, inspirado en
**Personal Ancestral File (PAF 5)**, el programa de FamilySearch descontinuado en 2013.

El objetivo es que quien usó PAF por años encuentre las mismas pantallas y atajos
(vistas Familia, Pedigrí e Individuos; teclas F, M, C, Ctrl+S, Ctrl+Inicio),
pero en el navegador, con respaldo en la nube y acceso de lectura para la familia.

## Estado

Funciona en local y sincronizada con la nube, también sin conexión. Lo pendiente está en
[docs/ROADMAP.md](docs/ROADMAP.md).

- [x] Importador GEDCOM 5.5 probado con un archivo real de 32.497 personas
- [x] Fechas escritas a mano en español ("4 Ago 1924", "Por 1792", "20-VII-1716"…);
      el texto original siempre se conserva
- [x] Apellido materno guardado por PAF como sufijo (`NSFX`) → campo propio
- [x] Vistas Familia, Pedigrí (5 generaciones) e Individuos (lista virtual + búsqueda)
- [x] Copia local en IndexedDB: no hace falta reimportar al abrir
- [x] Edición: personas, familias, notas, papelera, deshacer, búsqueda en notas
- [x] Exportar GEDCOM
- [x] Esquema de Supabase con roles dueño / editor / lector y RLS (`supabase/migrations`)
- [x] Login con correo y contraseña
- [x] Sincronización con Supabase: edición sin conexión y conflictos por campo
- [x] Aplicación instalable que abre sin conexión
- [x] Fotos, reportes imprimibles, historial, detección de repetidos y de lugares
- [ ] Invitar lectores desde la app

## Uso local

```sh
npm install
npm run dev
```

El sitio https://geneatree.pages.dev pide iniciar sesión. Para trabajar sin cuenta,
arranque con `VITE_AUTH=off npm run dev`, abra http://localhost:5173 y cargue un archivo
`.ged` (en PAF: *File → Export → GEDCOM 5.5*). En ese modo los datos se procesan y guardan
**solo en su navegador**.

## Pruebas

```sh
npm test
# opcional, contra un archivo real que NUNCA se sube al repo:
GED_PATH=/ruta/a/archivo.ged npm test
```

## Privacidad y seguridad

- Los archivos `.paf` y `.ged` y la carpeta `genes/` están en `.gitignore`. Las pruebas
  usan solo datos inventados (`tests/fixtures`).
- Los árboles contienen datos de personas vivas. En el esquema de Supabase, las vistas
  y las políticas RLS ocultan a los lectores las fechas, los lugares y las notas de las
  personas vivas.
- Política de seguridad de contenido (CSP) estricta: sin scripts externos.

## Licencia

[GNU AGPL-3.0](LICENSE). Si alguien publica una versión modificada como servicio web,
debe compartir su código.
