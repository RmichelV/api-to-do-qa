# Plan: estandarizar las tablas de QA (table-updates)

Rama: `feature/table-updates` (sale de `feature/qa-records`). Cada fase se prueba y se commitea por separado, solo cuando la usuaria lo pide. Tests: `node --test --test-concurrency=1`.

## Requerimientos

**R1. Columnas, en este orden exacto**, en todas las tablas de QA (My QA, Shadow Queue, Shadow History, Admin All QA) y en los dos CSV (Admin y Shadow):

1. Name
2. ID / Task / Case Number
3. QA Status
4. QA Comment
5. QA Completed by
6. Date QA Completed
7. QA Fix Comment
8. Date
9. CMS Link (reemplaza a "Type")

Las tablas suman **al principio** la columna Action (Take / Continue / View), fija a la izquierda; no va en los CSV. Donde un rol no tiene un dato, la celda muestra "—". No se cambia ninguna lógica ni permiso existente.

**R2. Mapeo de datos** (aprobado):

| Columna | Dato |
|---|---|
| Name | **Correo** del dueño del QA (owner) |
| ID / Task / Case Number | Task ID |
| QA Status | Estado (Passed/Failed…), o "In progress" si está abierto |
| QA Comment | Comentario del Shadow |
| QA Completed by | Shadow que cerró el QA |
| Date QA Completed | Fecha de cierre |
| QA Fix Comment | Comentario del dueño (R3) |
| Date | Fecha en que se guardó el QA |
| CMS Link | URL del sitio del QA |

**R3. QA Fix Comment**: "Este campo estará disponible únicamente para el usuario dueño del QA, dentro de su historial. Solo podrá editarse una vez que la revisión del QA haya finalizado y el QA se haya cerrado después del proceso de Shadow."
- Lo escribe solo el dueño, solo con el QA cerrado, y puede volver a editarlo mientras siga cerrado.
- Admin y Shadow lo ven en solo lectura ("Si lo ven como solo lectura pero tiene que estar disponible").

**R4. CSV**: "el de descarga del csv tiene que tener las mismas columnas que ya pactamos" (las 9 de R1, en ese orden). Reemplaza el formato de D35 de qa-records.

**R5. QA Fix Comment por errores** (2026-12-17, reemplaza el texto libre de R3/F2). Pedido: "cuando el qa este cerrado quiero que me salga un lapizcito asi como el de edit al id pero en fix comment [...] que abrira lo mismo que abre view pero con un anchor que te mande al final [...] ahi en fix tendran que jalarse los errores que le levantaron en el QA 1 por fila y con la opcion a un lado de poner NA UN ESPACIO PARA POR QUE ES NA Y UN BOTON PARA FIXED SIN COMMENTARIO"; "AL MOMENTO DE GUARDAR MOSTRAR NA - FAIL - 1 , FIXED - CRITIAL - 02"; "ya cuando guarda muestra lo que guardo no pending"; "es mejor sacar los errores de los bugs y no del qa comment [...] sin crear tablas".
- Los errores salen de `qa_record_bugs` (guardados al cerrar, con su código), no del QA Comment. Sin tablas ni migraciones nuevas: el resultado se guarda como texto en `qa_fix_comment`.
- Lápiz ✎ en la columna QA Fix Comment de My QA, solo QA cerrados con errores y solo el dueño: abre View y baja a la sección.
- Una fila por error (`FAIL-01 · D · Cropped images`) con **FIXED** (sin comentario) o **N/A** (con motivo).
- Texto guardado: una línea por error, en el orden de los bugs: `FIXED - CRIT-02` / `N/A - FAIL-01: motivo`. En las tablas se muestra separado por ", ".
- Columna en tablas y CSV: QA abierto → "—"; cerrado con errores y sin completar → "Pending"; cerrado sin errores → "—"; guardado → el texto.
- Reglas aprobadas: (1) solo se guarda con **todos** los errores marcados y N/A exige motivo; (2) sin errores no hay lápiz; (3) un código repetido es una fila por bug; (4) se puede volver a editar mientras el QA siga cerrado.

## Fases

| Fase | Contenido | Estado |
|---|---|---|
| F1 | Servidor de QA Fix Comment: migración `008`, `PATCH /api/qa-records/:id/fix-comment`, campo `qaFixComment` en las respuestas | completada (commit de F1) |
| F2 | My QA: tabla con las 9 columnas + editar QA Fix Comment en la vista del QA cerrado | completada (commit de F2) |
| F3 | Shadow Queue e History: tablas con las 9 columnas (QA Fix Comment solo lectura) | completada (commit de F3) |
| F4 | Admin All QA con las 9 columnas + los dos CSV con el encabezado nuevo | completada (commit de F4) |
| F6 | R5 servidor: errores del QA en el detalle, guardado FIXED / N/A que arma el texto | completada (commit de F6–F8) |
| F7 | R5 My QA: lápiz, sección con una fila por error, guardar y reabrir con lo marcado | completada (commit de F6–F8) |
| F8 | R5 "Pending" en las 4 tablas y los 2 CSV | completada (commit de F6–F8) |
| F5 | Cierre: revisar este plan y la prueba manual completa | completada (commit de F6–F8) |

### F1: servidor de QA Fix Comment

**Archivos:** `db/migrations/008_add_qa_fix_comment.sql`, `src/repositories/qaRecordRepository.js`, `src/services/qaRecordService.js`, `src/services/qaExportService.js`, `src/controllers/qaRecordController.js`, `src/routes/qaRecordRoutes.js`, `test/qaRecordsFixComment.test.js`, `test/migrate.test.js`.

- [x] Migración `008`: `qa_records.qa_fix_comment TEXT NULL`. Solo aditiva.
- [x] `PATCH /api/qa-records/:id/fix-comment` con `{ "qaFixComment": "..." }`:
  - solo el dueño; cualquier otro usuario (otro engineer, Shadow, Admin) → 404 `not_found`, igual que el resto de las rutas del dueño (no revela si el QA existe);
  - QA abierto → 409 `record_open`;
  - texto vacío lo borra; más de 4000 caracteres, tipo inválido, campo faltante o campos extra → 400;
  - sin sesión → 401; Origin ajeno → 403.
  - El UPDATE es atómico (`owner_id` y `closed_at IS NOT NULL` en el WHERE).
- [x] `qaFixComment` en las respuestas de My QA, el detalle del dueño, la cola e historial del Shadow y la lista del Admin.
- [x] Tests: `test/qaRecordsFixComment.test.js` (5, RED → GREEN).

**Prueba manual (cuando exista la pantalla de F2):** cerrar un QA como Shadow; como dueño, escribir el QA Fix Comment; verlo en el historial del Shadow y en All QA.

### F2: My QA

**Archivos:** `public/qa-view.js`, `public/my-qa.html`, `public/my-qa.js`, `public/styles.css`, `src/repositories/qaRecordRepository.js`, `src/services/qaRecordService.js`, `test/qaRecordsFixComment.test.js`.

- [x] Celdas compartidas: `QaView.standardCells(record)` y `QaView.STANDARD_COLUMNS` en `qa-view.js` (las reusan F3 y F4). Estilo `.qa-std-table`: columnas fijas, texto largo cortado con "…" y completo en el tooltip, scroll lateral en pantallas angostas.
- [x] `GET /api/qa-records/mine` trae el nombre del dueño y de quien cerró, y el QA Status y QA Comment **solo si el QA está cerrado** (D10: el borrador de un Shadow nunca le llega al dueño).
- [x] Tabla de My QA con las 9 columnas + Action. Un QA abierto conserva "Edit Task ID" dentro de la celda del ID.
- [x] En "View" de un QA cerrado: campo "QA Fix Comment" con "Save fix comment". Oculto si el QA está abierto. Queda fuera del PDF.
- [x] Test nuevo en `test/qaRecordsFixComment.test.js` (RED → GREEN): la lista trae los nombres y la revisión solo del QA cerrado.
- [x] Verificado en el navegador (base de test): encabezados en orden, datos del QA cerrado, guardado del QA Fix Comment y campo oculto en un QA abierto.

**Prueba manual:**
1. `npm run migrate` (aplica la 008) y reiniciar el servidor.
2. Como dueño, abrir **My QA**: ver las 9 columnas.
3. Abrir **View** de un QA cerrado → escribir el QA Fix Comment → **Save fix comment** → aparece en la columna de la tabla.
4. Abrir **View** de un QA abierto → no aparece el campo.

### F3: Shadow

**Archivos:** `public/shadow.html`, `public/shadow-queue.js`, `public/shadow-history.html`, `public/shadow-history.js`, `public/shadow-common.js`, `src/repositories/qaRecordRepository.js`, `src/services/qaRecordService.js`, `test/qaRecordsFixComment.test.js`.

- [x] Queue con las 9 columnas + Action (Take / Continue). Son QA abiertos: las columnas de revisión muestran "—".
- [x] History con las 9 columnas + Action (View). QA Fix Comment en solo lectura.
- [x] `GET /api/qa-records/history` trae también el nombre de quien cerró (test RED → GREEN).
- [x] Columna Action primera y fija a la izquierda (`.qa-cell-action`) en My QA, Queue e History. Es solo visual: Action no va en el CSV.
- [x] Texto de ayuda de My QA actualizado: con el QA cerrado, el dueño solo puede escribir el QA Fix Comment.
- [x] Verificado en el navegador (base de test).

### F4: Admin y CSV

**Archivos:** `public/admin-qa.html`, `public/admin-qa.js`, `public/styles.css`, `src/services/qaExportService.js`, `test/qaRecordsCsv.test.js`.

- [x] All QA con las 9 columnas (solo lectura, sin Action). Se quitó el estilo viejo `.qa-admin-table`.
- [x] `GET /api/qa-records/admin` trae también el QA Comment (solo QA cerrados).
- [x] CSV del Admin y del Shadow con el encabezado de R1, en ese orden, "Name" con el correo (T4), QA Fix Comment incluido, sin Action. Reemplaza las columnas de D35.
- [x] `test/qaRecordsCsv.test.js` actualizado al formato nuevo (RED → GREEN): encabezado, filas, QA Fix Comment y QA Comment en la lista.
- [x] Verificado en el navegador (base de test): tabla y CSV descargado.

### F6: R5 servidor

**Archivos:** `src/repositories/qaRecordRepository.js` (`listBugsForFix`), `src/services/qaRecordService.js`, `test/qaRecordsFixComment.test.js`.

- [x] `GET /api/qa-records/:id` de un QA cerrado trae `fixItems`: un elemento por bug (id, código, dispositivo, descripción) con lo ya marcado (`fixed` / `na` + motivo) leído del texto guardado.
- [x] `PATCH /api/qa-records/:id/fix-comment` recibe `{ items: [{ id, status: "fixed" | "na", reason }] }`: todos los bugs del QA, sin repetir, N/A con motivo. El servidor arma el texto con los códigos de `qa_record_bugs`. Ya no acepta texto libre.
- [x] Mismos permisos: solo el dueño (otros → 404), solo cerrado (abierto → 409 `record_open`), QA sin errores → 409 `no_issues`. N/A: motivo de hasta 500 caracteres, espacios y saltos de línea se colapsan (una línea por error).
- [x] Tests RED → GREEN (7 en `qaRecordsFixComment.test.js`); 78/78 de QA y rutas.

### F7: R5 My QA

**Archivos:** `public/my-qa.html`, `public/my-qa.js`, `public/qa-view.js`, `public/styles.css`, `src/repositories/qaRecordRepository.js` (`issue_count` en `list`), `src/services/qaRecordService.js`, `test/qaRecordsFixComment.test.js`.

- [x] `GET /api/qa-records/mine` trae `issueCount` de cada QA cerrado (test RED → GREEN).
- [x] Lápiz "✎ Edit" en la columna QA Fix Comment, solo QA cerrado con errores; abre View y baja a la sección (al final del diálogo).
- [x] Una fila por error (`FAIL-04 · D · Missing alt text`) con FIXED / N/A; N/A muestra el campo del motivo; volver a tocar la opción marcada la desmarca. Guardar habilitado solo con todo marcado; reabre con lo guardado. QA cerrado sin errores: "No issues to fix".
- [x] Se quitó el cuadro de texto libre de F2.
- [x] Con texto largo, el texto se corta con "…" (completo al pasar el mouse) y el lápiz queda siempre visible (corrección del 2026-12-17).
- [x] Todas las tablas muestran las líneas guardadas en una sola línea separadas por ", " (el CSV guarda una línea por error dentro de la celda).
- [x] Verificado en el navegador (base de test).

### F8: R5 "Pending"

**Archivos:** `src/repositories/qaRecordRepository.js` (`ISSUE_COUNT` en `list`, `listHistory`, `listForExport`), `src/services/qaRecordService.js`, `src/services/qaExportService.js`, `public/qa-view.js`, `public/styles.css`, `test/qaRecordsFixComment.test.js`, `test/qaRecordsCsv.test.js`.

- [x] History y All QA traen `issueCount` (test RED → GREEN).
- [x] "Pending" (en naranja) en My QA, History y All QA para un QA cerrado con errores sin QA Fix Comment; en Queue siempre "—" (son QA abiertos).
- [x] Los 2 CSV escriben "Pending" en ese caso (test RED → GREEN).
- [x] 79/79 de QA y rutas; verificado en el navegador (base de test) en las 4 vistas y el CSV.

### F5: cierre

- [x] Prueba manual completa con los tres roles (hecha por la usuaria el 2026-12-17).
- [x] Plan actualizado.

## Decisiones

- **T4.** La columna se llama "Name" pero muestra el **correo** del dueño, en todas las tablas y en los CSV (corrección de la usuaria, 2026-12-16). "QA Completed by" sigue mostrando el nombre del Shadow.
- **T1.** Un usuario que no es el dueño recibe 404 (no 403) al escribir un QA Fix Comment, igual que el resto de las rutas del dueño: así no se puede averiguar si un QA existe.
- **T2.** "Una vez que" se leyó como "cuando": el QA Fix Comment se puede editar las veces que haga falta mientras el QA esté cerrado.
- **T3.** `GET /api/qa-records/mine` ahora trae el QA Status y el QA Comment de los QA **cerrados** (antes nunca, regla de F3/D33), porque la tabla de My QA los muestra. Un QA abierto no trae esas claves: el borrador del Shadow sigue sin llegarle al dueño (D10). Se actualizó el test de `qaRecordsApi.test.js` que fijaba la regla vieja.
