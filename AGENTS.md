<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

# Cierre de cada pedido y de la sesión

Pedido por Mati el 2026-12-04, tomado de las reglas de Seencel
(`.agent/rules/entry.md` y `rules.md §9`) y adaptado a este repo.

**Al terminar cada pedido** que cambió algo, y después de correr sus
chequeos (los `check:*` que correspondan, `tsc`, el build si tocó pantallas):

1. **Commit sin esperar a que lo pidan**, y decir el hash. No dejar trabajo
   terminado sin commitear ni juntar varios pedidos en uno. Si Mati pide
   "commiteá todo", entra todo lo pendiente.
2. Mirar `git status` al final: tiene que quedar limpio o explicado.
3. **El push, sólo cuando Mati lo pide.** Se trabaja directo sobre `main`
   (historial lineal, sin ramas de trabajo).
4. Una regla nueva o cambiada queda escrita acá en el mismo pedido: una sesión
   nueva sólo sabe lo que está escrito.

**Al cerrar la sesión** (cuando Mati lo pide, o al final de un bloque largo):

1. Los chequeos que falten, corridos. Lo que no se pudo probar se dice: "no
   lo vi en el navegador" no es lo mismo que "anda".
2. **`PENDIENTES.md` al día**: sacar lo terminado y anotar lo que quedó
   abierto (decisiones de datos, SQL sin correr, bloqueos) como acciones
   cortas. Ordena lo que falta, no guarda historia: la historia es Git. La
   prueba: ¿una sesión nueva distinguiría lo terminado de lo pendiente?
3. Commit de todo y, si Mati lo pidió, push. `git status` limpio.
4. **El mensaje de cierre dice** qué se hizo (con los hashes), qué falta, y
   hasta cuatro cosas para mirar en la app. La prueba de Mati no es un
   pendiente: va en el mensaje, no en `PENDIENTES.md`. Lo que toca plata se
   prueba con un chequeo, no a ojo.
5. **"Lo que no preguntaste"**: de una a tres cosas que aparecieron en el
   camino y nadie pidió (código duplicado, reglas que no se cumplen, riesgos),
   con su gravedad y dónde están. Encontrarlas no es arreglarlas: se dicen, y
   las que valga la pena seguir van a `PENDIENTES.md`.

Al retomar, leer `PENDIENTES.md` antes de elegir qué sigue.

# Base de datos

Acceso directo a Supabase (rol `postgres`, ignora RLS, permite DDL) vía `DATABASE_URL` de `.env.local`:

```
node scripts/db.mjs -c "select ..."      # consulta
node scripts/db.mjs -f DB/0NN_algo.sql   # correr un archivo
node scripts/db.mjs --tx -f cambio.sql   # con rollback si falla
node scripts/introspect-db.mjs           # regenerar DB/schema/ desde la base real
```

Reglas:

1. **Todo cambio de esquema se escribe además como `DB/NNN_descripcion.sql`**, aunque ya lo hayas ejecutado. El repo es la fuente de verdad; sin esto la base se desincroniza (ya pasó con la columna `status` de `transactions`).
2. Después de un cambio de esquema, correr `node scripts/introspect-db.mjs` para actualizar `DB/schema/`.
3. **Preguntar antes de cualquier cosa destructiva**: `drop`, `truncate`, `alter ... drop column`, o `delete`/`update` sin `where` acotado. Hay datos reales (~1500 transacciones).
4. Usar `--tx` para migraciones de varios statements.
5. **Nunca identificar un espacio por su nombre en un script.** El trigger de
   alta le crea un espacio "Principal" a cada persona que se registra: al
   2026-09-10 hay cuatro, de cuatro dueños distintos. Un `where name = 'Principal'`
   escribe en la base de otro. Usar el uuid.

# Importación

Todo lo que lee una planilla vive en **`src/lib/import/`** y lo usan los dos
puntos de entrada: la vista `/importar` y `scripts/import-movimientos.mjs`. Antes
estaba escrito dos veces y las versiones se separaron — la del script sabía
detectar codificación y la de la app no, así que la app no podía leer el Excel
real. **No agregar parseo de planillas fuera de ese módulo.**

- `text.ts` — codificación (el Excel sale en Mac Roman), delimitador, CSV con CR suelto.
- `values.ts` — montos argentinos, fechas día-primero, normalización.
- `columns.ts` — encabezados reales (`FECHA PERC.`, `FECHA DEV.`) a campos.
- `match.ts` — cercanía medida de verdad, con nivel de confianza. Lo dudoso se
  sugiere, no se aplica solo.
- `index.ts` — `leerPlanilla` → `interpretar` → `emparejarTransferencias`, más
  `huella()` para deduplicar.

Reglas:

1. **`CATEGORIA` es el grupo y `SUBCATEGORIA` la categoría.** Sin subcategoría,
   la categoría se llama `General` dentro de ese grupo (`Delivery + Takeaway ›
   General`). Así está cargado en la base.
2. **Una transferencia es UNA fila** (DB/051, pedido del usuario 2026-11-12).
   El par salida/entrada de la planilla se escribe como una sola fila en la
   billetera de origen, monto positivo, con `destination_wallet_id`. Si las dos
   puntas son de monedas distintas, quedan como pases sueltos para revisar. Ver
   "Transferencias" más abajo.
3. Después de tocar el módulo, correr `npm run check:import`. Cada caso de ese
   archivo corresponde a un dato malo que llegó a la base, no a una hipótesis.

## Transferencias

Una transferencia es **una fila**: vive en la billetera de origen (`wallet_id`),
monto positivo, y `destination_wallet_id` dice a cuál fue. El origen resta
(como toda transferencia) y el destino suma. Lo calculan igual
`wallet_expected_balance` y `withBalances()`; `check:saldos` y
`check:billeteras` lo prueban.

Antes de DB/051 eran dos filas: la entrante con monto NEGATIVO en la billetera
de destino, ligada por `related_transaction_id`. Los saldos daban bien, pero la
lista mostraba el origen en positivo y el destino en negativo — se leía al
revés. DB/052 fusiona esos pares (aplicado el 2026-11-12: 23 pares). Se puede
volver a correr: sólo toma los pares que queden sin destino, por ejemplo los
que cargue una versión vieja de la app que siga abierta en algún navegador.
Para ver si queda alguno: `select count(*) from transactions where
type='transfer' and destination_wallet_id is null and deleted_at is null`. Si
queda alguna pata vieja, la cuenta la sigue tomando bien, `montoParaMostrar()`
la muestra con el signo correcto y el formulario no deja editarla sola.

- `destination_wallet_id` lo valida un trigger `SECURITY DEFINER`: mismo
  espacio, misma moneda, billetera que no agrupa. Es definer porque el
  colaborador no lee `wallets`; sin eso no podría transferir.
- Una transferencia de una billetera a sí misma NO está prohibida: no mueve
  plata, y `borrar_billetera` la produce al reemplazar una punta por la otra.
- Toda función que busque los movimientos de una billetera (borrar, clonar,
  contar uso, saldo) tiene que mirar `wallet_id` **y** `destination_wallet_id`.

## Huella y deduplicación

Cada movimiento tiene una `fingerprint` (día + monto + billetera + tipo +
detalle normalizado) que dice qué es en el mundo real, con independencia del
archivo del que vino. **La llena un trigger**, no la aplicación: `status` e
`import_batch` ya demostraron que lo que depende de que alguien se acuerde de
completarlo termina vacío.

La definición está DOS VECES —`transaction_fingerprint` en
`DB/029_huellas_y_lotes.sql` y `huella()` en `src/lib/import`— porque el
importador compara antes de escribir. Si se separan, el importador deja de
reconocer lo ya cargado y vuelve a duplicar todo, en silencio. **Después de
tocar cualquiera de las dos, correr `npm run check:huellas`**, que las compara
contra las filas reales de la base.

El índice no es único: hay 10 grupos de movimientos repetidos cargados de antes,
y resolverlos es una decisión sobre datos reales, no algo que haga una migración.

**La deduplicación compara CANTIDADES, no presencia.** En el resumen de Visa,
OSDE aparece facturado dos veces el mismo día, por el mismo importe y con la
misma referencia: dos filas idénticas hasta el byte, más su devolución. Son dos
gastos reales. Con un `Set` y un "¿ya existe?" la segunda se descartaba en
silencio y faltaban 443.055 pesos. Con un `Map` de conteos, si el archivo trae
dos y la base tiene una, entra una. No volver a un `Set`.

## Roles y qué ve cada uno

Tres roles, en `workspace_members.role`: `owner` (Administrador), `member`
(Miembro) y `collaborator` (Colaborador). Los dos primeros ven el espacio
entero; el tercero **sólo los movimientos que cargó él**.

**Si lo ves, lo podés corregir** (DB/050, decidido con el usuario el 2026-10-06;
da vuelta DB/045, que ató cambiar a quien lo cargó). Cambiar un movimiento
—editarlo, darlo de baja, marcarlo, adjuntarle o quitarle un comprobante— sigue
la misma regla que verlo: el administrador y los miembros corrigen todo el
espacio; la encargada queda encerrada en lo suyo porque es lo único que ve.

El motivo del cambio: entre socios, el que encuentra un gasto mal cargado tiene
que poder arreglarlo sin pedirle al otro que entre. **Lo que ordena eso no es la
prohibición, es el registro**: cada cambio queda en Actividad con quién lo hizo
y DE QUIÉN era (`activity_log.target_user_id`, que llena el trigger). Si alguna
vez se vuelve a restringir, hay que tocar la política Y `puedeCambiar()` en
`src/lib/autoria.ts`, que es la misma regla del lado de la app para no ofrecer
botones que la base rechaza.

Reorganizar categorías (`transferir_categoria`) sigue yendo por función con
guardia `can_see_all`: toca movimientos de todos de una, y es estructura del
espacio, no el contenido de un movimiento.

Un UPDATE que la RLS filtra **no da error**: sale bien sobre cero filas. Toda
escritura del store sobre movimientos pide `.select('id')` y pasa por
`exigirFilas`; si no, la pantalla muestra guardado algo que nunca se guardó.
`check:ui` falla si aparece un UPDATE sin verificar.

**El límite vive en la base, no en la pantalla.** La persona tiene un token
válido y puede consultar Supabase por fuera de la app: esconder un menú no
protege nada. Todo está en DB/034 (políticas) y DB/035 (guardias de funciones).

Dos cosas fáciles de olvidar al agregar algo nuevo:

1. **Cada tabla nueva necesita decidir si el colaborador la ve**, y la respuesta
   por defecto es que no. `is_workspace_member` significa "está en el espacio",
   NO "puede ver todo": para eso está `can_see_all(ws)`.
2. **Cada función `SECURITY DEFINER` se saltea RLS.** Es la puerta de atrás y
   es la que se olvida. Si toma un `ws` y devuelve datos del espacio, la
   guardia va con `can_see_all`, no con `is_workspace_member`.

`wallets` es la excepción explicada: el colaborador NO lee esa tabla porque la
fila lleva `initial_balance` y RLS no esconde columnas. Para elegir billetera
usa `billeteras_para_cargar(ws)`, que devuelve nombre y moneda y ningún saldo.

**Después de tocar permisos, correr `npm run check:permisos`**: arma un
colaborador de mentira, ataca cada tabla y cada función desde su sesión, y hace
rollback. Cuarenta comprobaciones, ninguna hipotética.

## Adjuntos

Los comprobantes de un movimiento (DB/044): la tabla `transaction_attachments`
dice qué es y de quién; el archivo vive en el bucket **privado** `adjuntos`, en
`<espacio>/<movimiento>/<id>-<nombre>`. Se abren con URL firmada de un minuto.

**No tienen una regla de permisos propia, y no hay que dársela: van de la mano
del movimiento.** Leer pregunta si el movimiento existe, y esa subconsulta pasa
por la RLS de `transactions` de quien consulta: quien ve el movimiento ve,
descarga, adjunta y quita sus comprobantes (DB/050). Escribir acá un
`can_see_all` o una regla de autoría es abrir la puerta a que las dos se
separen y un día digan cosas distintas.

1. `workspace_id` y `user_id` los pone un trigger. No se le cree al cliente.
2. De una fila sólo se puede cambiar `deleted_at` (GRANT por columna): quitar un
   adjunto es lógico y el archivo queda. El bucket no tiene política de UPDATE
   ni de DELETE a propósito.
3. Los límites de tamaño y tipo están en el bucket **y** en `src/lib/adjuntos.ts`,
   que los repite sólo para avisar antes. `check:ui` compara los dos.
4. Un movimiento recién creado todavía no está en la base cuando se eligen sus
   archivos: `attachFiles` espera su escritura (`escriturasPendientes`). Sin eso,
   adjuntar al cargar un gasto falla siempre.

**Después de tocar permisos de movimientos o adjuntos, correr
`npm run check:adjuntos`**: ataca la tabla y el bucket como colaborador, como
alguien de otro espacio y como administrador, y hace rollback.

## Borrar categorías y macrogrupos

Pedido del usuario (2026-09-17): toda acción destructiva confirma antes, y
borrar algo que puede estar en uso dice en qué está usado y deja reemplazarlo.

- **Categoría**: `uso_de_categoria` cuenta movimientos (también los dados de
  baja, que un vaciado revive), deudas, presupuestos y reglas de importación.
  `borrar_categoria(cat, reemplazo)` se niega si está en uso sin reemplazo;
  con reemplazo migra todo en una transacción y recién ahí da de baja. El
  reemplazo tiene que ser del mismo espacio y del **mismo tipo** (gastos
  pasados a una de ingresos contarían como ingresos). Un presupuesto que tenía
  las dos queda con una línea con la suma de los límites.
- **Macrogrupo**: `borrar_grupo(grupo, reemplazo)` pasa sus categorías al otro
  grupo; la que ya exista ahí con el mismo nombre (sin importar mayúsculas) y
  tipo se **fusiona** con `borrar_categoria`. Los grupos de sistema no se borran.
  Un grupo sin categorías no tiene tipo: la pantalla lo muestra aparte.
- **`categories.group_name` lo pone la base** desde `group_id` (DB/047). Agrupar
  siempre por `group_id`: el texto llegó a estar desincronizado.
- `src/lib/categorias.ts` repite las mismas reglas en memoria para que la
  pantalla no espere. Si se cambia una regla, se cambia en los dos lados:
  `check:categorias` prueba la base y `check:ui` la memoria, con los mismos casos.
- El modal es `BorrarConReemplazo` y es genérico: lo próximo que se pueda borrar
  estando en uso lo usa en vez de inventar otro. `check:ui` falla si una acción
  destructiva se llama sin `dialog.confirm` o sin ese modal.
- **Billetera** (DB/048, `uso_de_billetera` / `borrar_billetera`): mismo flujo,
  con tres cosas que no tiene una categoría. El **saldo inicial** se suma al de
  la que reemplaza —el saldo es inicial más movimientos, y moverlos sin él hace
  desaparecer plata— y por eso las dos tienen que ser de la **misma moneda**.
  Los **arqueos** van con los movimientos. Las **subcuentas** quedan sueltas, no
  se borran, y la que reemplaza no puede ser una que agrupe (no recibe
  movimientos). Un saldo inicial distinto de cero ya cuenta como "en uso".
  `npm run check:billeteras`.

## Vaciar la caja

Vaciar un espacio para empezar de cero es una operación de la app, no de un
script: `vaciar_espacio(ws, motivo)` y `restaurar_purga(id)` (DB/033). Cada
vaciado es UNA fila en `purges` —quién, cuándo, por qué, cuántos movimientos y
qué saldos iniciales había— y los movimientos quedan dados de baja apuntando a
ella, así deshacerlo es una sola operación. Se ve y se deshace desde Actividad.

**El borrado es lógico. Nunca hacer esto con DELETE**: son años de datos reales
y no hay ninguna razón para que sea irreversible.

Los triggers de historial de `transactions` y `wallets` llevan una cláusula
`WHEN` que los silencia cuando `app.silenciar_historial` está en `'on'`. Es lo
que evita que un vaciado de 1500 movimientos deje 1500 entradas y vuelva el
historial inservible justo el día que más se lo necesita. El flag es local a la
transacción. Si se recrean esos triggers, **hay que volver a poner el WHEN**.

## Arqueos

Contar la plata real y compararla con la app (DB/022, DB/040, DB/053).
Revisado punta a punta el 2026-11-30 a partir de lo que pasó con Bancos en
Samurai: un "cuadra" que dejó de cuadrar al mediodía sin que nadie tocara nada,
siete conteos seguidos porque "Resolver" volvía a contar, y una diferencia que
quedó congelada después de cargar lo que faltaba.

- **Se compara el DÍA, no la hora.** `dia_local()` en la base y `diaDe()` en
  `src/lib/dias.ts`, con la misma zona. Las fechas se guardan con una hora
  arbitraria (09:00 las importadas, 12:00 las cargadas a mano): comparadas con
  `now()`, un pago con "Se paga hoy" contaba o no según la hora. Todo lo que
  decide si la plata ya se movió —saldo, arqueo, pagos programados,
  comprometido— compara días. `check:ui` falla si una fecha de pago se compara
  contra el reloj.
- **Un arqueo sólo se escribe por funciones.** `record_reconciliation(w,
  contado, nota)` —la hora la pone la base— y `resolver_arqueo(arqueo,
  'corrected' | 'explained' | 'adjusted', motivo)`. La tabla no tiene INSERT ni
  UPDATE para `authenticated`: lo contado y lo esperado son hechos.
- **Una sola diferencia abierta por billetera** (índice único), y "Resolver"
  abre ESA, no un conteo nuevo.
- **`expected_amount` es la foto del momento y no se toca.** Lo que se resuelve
  se resuelve contra el esperado RECALCULADO para el día del conteo con lo
  cargado al resolver (`resolved_expected_amount`): si en el medio se cargó lo
  que faltaba, la diferencia se achica. El monto del ajuste lo calcula la base;
  el cliente no manda ninguno.
- **Dejar constancia y ajustar piden motivo.** 'corrected' sólo entra si ya
  cuadra.
- **Un ajuste por arqueo no es resultado** (decidido con el usuario el
  2026-11-30). `transactions.reconciliation_id` lo marca y sólo lo puede poner
  una función de la base: el trigger `check_ajuste_de_arqueo` lo rechaza si
  `current_user` es `authenticated`, así nadie esconde un gasto disfrazándolo.
  `afectaResultado()` lo excluye, y toda pantalla que sume ingresos o egresos
  tiene que pasar por ahí (`check:ui` lo exige para las que existen; una
  nueva, agregala a la lista).
- **Un ajuste no se edita ni se borra** desde la app (DB/054): ni monto, ni
  tipo, ni categoría, ni billetera, ni fecha, ni baja, ni DELETE. Si se
  pudiera, un ajuste se convertía en un gasto escondido del resultado con el
  arqueo diciendo "ajustado". Se corrige como un asiento: volviendo a contar.
  Sí se cambian la descripción, el comprobante y la marca de revisión.
- **Lo que se vio es lo que se asienta.** La pantalla manda la diferencia que
  mostraba (`diferencia_vista`) y la base se niega si la suya es otra; además
  los botones de cerrar esperan el número de la base.
- **El día del conteo incluye lo que se cargue después con esa fecha**, y la
  app no puede saber si pasó antes o después de contar. Por eso la primera
  pista y el aviso de "Ajustar" lo dicen (`cargadosDespuesDeContar`).
- **Fusionar, vaciar y restaurar cierran las diferencias abiertas** y marcan
  `wallets.arqueos_validos_desde`: lo contado antes no verifica el saldo
  nuevo. Toda función que cambie el saldo de una billetera de golpe tiene que
  hacer lo mismo.
- `clone_workspace` es SECURITY DEFINER desde DB/054 (los arqueos sólo se
  escriben así) y copia lo que cambia saldos: fecha de pago, subcuentas,
  socios, arqueos y ajustes. `check:arqueos` compara el clon con el original.
- La pantalla repite las reglas en `src/lib/arqueo.ts` (diferencia vigente,
  estado de la fila, pistas) para no esperar a la base. Si la cuenta local y la
  de la base dan distinto, la app recarga (`esperadoAlContar`).

**Después de tocar arqueos, saldos o fechas de pago, correr `npm run
check:arqueos`**: ataca cada regla como socio, como encargada y como alguien de
afuera, y compara el saldo de cada billetera real calculado por la app y por la
base. Las reglas del lado de la app están en `check:ui`
(`check-arqueo-memoria.mjs`).

## Plata disponible y resultado

Revisado con el usuario el 2026-12-04, a partir de un socio de Samurai que vio
"Resultado $8,9M" con $4,3M en las billeteras, y arriba un "patrimonio" de
$7,6M. Son dos preguntas distintas y la app no decía cómo se relacionan.

- **Dos números, dos nombres.** "Plata disponible" (Billeteras e Inicio) es el
  saldo de las billeteras hoy. "Resultado" (Reportes) es ingresos menos egresos
  del período. No usar "patrimonio" ni "balance": no restan deudas ni cheques.
- **La plata se suma por moneda y sin convertir** (`totalesPorMoneda` en
  `src/lib/cuentas.ts`). `EXCHANGE_RATES` de `mock-data` son cotizaciones de
  PRUEBA: el "patrimonio unificado" sumaba "Efectivo" y además sus cajas, y
  convertía dólares a $1.150. Reportes, con una sola moneda en el filtro, no
  convierte; con varias (un espacio mixto, "Todas") todavía convierte con las
  de prueba, y el puente se niega a mostrarse. Falta decidir de dónde sacar
  cotizaciones reales.
- **Lo comprometido tiene una sola definición**: `comprometido()` en
  `src/lib/saldos.ts`, todo lo que falta salir (cheques, pagos a fecha) por
  moneda y por mes. El inicio contaba sólo 30 días; ahora es la misma cuenta
  que Billeteras.
- **El puente** (`puenteDeCaja` en `src/lib/puente.ts`, tarjeta "De la
  ganancia a la caja" en Reportes) va del resultado a la plata: inicio +
  resultado + gastos que se pagan después − pagos de gastos anteriores ±
  adelantos ± diferencias de arqueo + aportes − retiros ± transferencias con
  billeteras fuera del filtro = cierre. Cierra EXACTO por construcción y su
  cierre es el saldo de `withBalances`. Si aparece la línea `otros` ("Sin
  explicar"), hay un movimiento que la cuenta no sabe ubicar: es un bug, no un
  dato. La línea "Resultado" usa el mismo filtro que el indicador de arriba.
- El filtro "Billetera" de Reportes incluye las subcuentas: elegir una que
  agrupa ("Efectivo") daba un reporte vacío.

**La app se refresca sola** (`refrescar` en el store, disparado por
`StoreHydrator`): al volver a la pestaña, al recuperar la conexión y cada cinco
minutos con la pestaña a la vista. Antes cargaba una vez al abrirse, y una
pestaña abierta desde la mañana mostraba saldos viejos sin que nadie lo
supiera; el pie de la barra lateral dice de cuándo son los datos.
`hydrate({ silencioso: true })` nunca muestra la pantalla de error, nunca crea
ni escribe nada, y **descarta lo que trajo** si alguna consulta falló, si hay
una escritura en vuelo (`enVuelo`: toda escritura optimista y la subida de
adjuntos) o si los datos en memoria cambiaron mientras viajaba
(`cambiosEnMemoria`). Tampoco corre con una hoja abierta. Una escritura nueva
que no pase por `optimistic()` tiene que envolverse en `enVuelo`.

**Toda carga paginada desempata por `id`.** Ordenar sólo por fecha no fija el
orden entre filas de la misma fecha (cientos: 09:00 las importadas, 12:00 las
manuales), y una fila puede salir en dos páginas y otra en ninguna.

`check:ui` prueba cada línea del puente y los totales (`check-puente.mjs`) y
las reglas de arriba (`check-componentes.mjs`). `check:arqueos` arma el puente
con los datos reales de Samurai en varios períodos y billeteras, y compara su
inicio y su cierre con `wallet_expected_balance` de la base.

## Adaptadores

`src/lib/import/pdf.ts` extrae texto con posiciones de un PDF, sin dependencias
—usa el `DecompressionStream` del runtime— y `visa.ts` convierte el resumen de
Visa en los mismos `Movimiento` que produce una planilla, así las reglas, la
huella y la pantalla de revisión funcionan sin enterarse.

`pdf.ts` NO es un lector de PDF de propósito general y no debe convertirse en
uno: falla fuerte antes que devolver texto a medias. Los resúmenes traen el
`/ToUnicode` vacío, así que los extractores genéricos devuelven basura; lo que
sirve es el `/Differences` de cada fuente, con nombres de glifo sobre posiciones
EBCDIC. El archivo trae varios mapas y **dos de ellos se contradicen**: sólo se
usan los que describen texto, y si dos chocan se corta.

Modelo de la tarjeta, decidido con el usuario el 2026-09-10: **la tarjeta es una
billetera** (su saldo es la deuda), **una por moneda**, **de una compra en cuotas
entra sólo la cuota del mes**, y **el pago del resumen no se importa** porque es
una transferencia y de qué cuenta salió no figura en el PDF — se avisa en pantalla.

La prueba que vale para el adaptador está en `check:import`: la aritmética del
resumen tiene que cerrar (saldo anterior + movimientos − pago = total impreso).
Si un cambio rompe el parseo, ese número deja de dar.

## Reglas de mapeo

`import_rules` (DB/030) guarda lo que una persona afirmó una vez: que tal texto
significa tal categoría o tal billetera. Se escriben solas al importar y ganan
sobre el emparejamiento por parecido — una afirmación pesa más que una
heurística. `src/lib/import/rules.ts` decide cuál gana cuando hay varias.

Los `field` son `categoria` (el par grupo|categoría de una planilla), `detalle`
(la descripción libre, que es lo único que traen los resúmenes de tarjeta) y
`billetera`. La vista usa hoy `categoria` y `billetera`; `detalle` está
implementado en el motor y probado, esperando a los adaptadores de resumen.
