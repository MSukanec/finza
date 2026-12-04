/**
 * Arqueos (DB/053), contra la base real.
 *
 *   node scripts/check-arqueos.mjs        (o: npm run check:arqueos)
 *
 * Arma billeteras y movimientos de mentira dentro de una transacción, cuenta,
 * resuelve, ataca cada regla desde la sesión de un socio y de una encargada, y
 * hace ROLLBACK. No queda nada en la base.
 *
 * Cada bloque corresponde a algo que pasó de verdad con Bancos en Samurai el
 * 2026-11-20: un "cuadra" que dejó de cuadrar al mediodía sin que nadie tocara
 * nada, siete conteos seguidos porque "Resolver" volvía a contar, y una
 * diferencia que quedó congelada después de cargar lo que faltaba.
 */

import path from 'path';
import pg from 'pg';
import dotenv from 'dotenv';
import { fileURLToPath } from 'url';

dotenv.config({ path: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '.env.local'), quiet: true });

if (!process.env.DATABASE_URL) {
  console.log('Sin DATABASE_URL: no hay base contra la cual probar. Salteado.');
  process.exit(0);
}

const c = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await c.connect();

let fallas = 0;
const ok = (nombre, cond, detalle = '') => {
  if (cond) console.log(`OK    ${nombre}`);
  else { fallas++; console.log(`FALLA ${nombre}${detalle ? ` -> ${detalle}` : ''}`); }
};

let sp = 0;
async function negado(nombre, sql, params = [], patron = /./) {
  const punto = `p${sp++}`;
  await c.query(`savepoint ${punto}`);
  try {
    await c.query(sql, params);
    await c.query(`release savepoint ${punto}`);
    fallas++;
    console.log(`FALLA ${nombre} -> la base lo permitió`);
  } catch (e) {
    await c.query(`rollback to savepoint ${punto}`);
    if (patron.test(e.message)) console.log(`OK    ${nombre}`);
    else { fallas++; console.log(`FALLA ${nombre} -> falló por otra razón: ${e.message}`); }
  }
}

const uno = async (sql, params = []) => (await c.query(sql, params)).rows[0];
const valor = async (sql, params = []) => Object.values((await c.query(sql, params)).rows[0])[0];

async function ser(userId) {
  await c.query('reset role');
  const { auth_id } = await uno('select auth_id from public.users where id = $1', [userId]);
  await c.query('select set_config($1, $2, true)', ['request.jwt.claims', JSON.stringify({ sub: auth_id })]);
  await c.query('set local role authenticated');
}
const comoBase = () => c.query('reset role');

const WS = '06a79300-cec3-49b1-841b-de5a032754f5'; // Samurai
const COLAB = 'b1371501-5393-4b7f-b2ef-693a7a1a3352'; // dev@finza.app, que no es miembro

// Un momento del día del negocio: `hoy 23:00`, `mañana 00:30`, etc.
const momento = (dias, hora) =>
  `((public.dia_local(now()) + ${Number(dias)}) + time '${hora}') at time zone 'America/Argentina/Buenos_Aires'`;

// La cuenta de la app, la misma función que usa la pantalla. El store importa
// el cliente de Supabase, que exige estas variables: lib/saldos no, pero se
// ponen igual por si algún día lo hace.
process.env.NEXT_PUBLIC_SUPABASE_URL ||= 'http://localhost';
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||= 'anon';
const { withBalances } = await import('../src/lib/saldos.ts');

await c.query('begin');

try {
  const { user_id: DUENIO } = await uno(
    `select user_id from public.workspace_members where workspace_id=$1 and role='owner' limit 1`, [WS]);

  // ------------------------------------------------------------------ la app y la base
  // Con los datos REALES: cada billetera de Samurai, calculada por la base y
  // por la app. Si alguna vez dan distinto, el arqueo dice "cuadra" y la fila
  // muestra otro número —lo que pasó el 2026-11-20—.
  console.log('\n--- la app y la base dan lo mismo, con los datos reales ---\n');
  {
    const billeteras = (await c.query(
      `select id, name, initial_balance, parent_id from public.wallets where workspace_id=$1 and deleted_at is null`, [WS])).rows;
    const movimientos = (await c.query(
      `select wallet_id, destination_wallet_id, amount, type, date, settles_at
         from public.transactions where workspace_id=$1 and deleted_at is null`, [WS])).rows;
    const enLaApp = withBalances(
      billeteras.map((w) => ({ id: w.id, name: w.name, initial_balance: Number(w.initial_balance), parent_id: w.parent_id, balance: 0 })),
      movimientos.map((t) => ({
        account_id: t.wallet_id,
        destination_account_id: t.destination_wallet_id,
        amount: Number(t.amount),
        type: t.type,
        date: t.date.toISOString(),
        settles_at: t.settles_at ? t.settles_at.toISOString() : null,
      }))
    );
    await ser(DUENIO);
    const distintas = [];
    for (const w of billeteras) {
      const base = Number(await valor('select public.wallet_expected_balance($1)', [w.id]));
      const app = enLaApp.find((a) => a.id === w.id).balance;
      if (Math.abs(base - app) >= 0.01) distintas.push(`${w.name}: base ${base}, app ${app}`);
    }
    ok(`las ${billeteras.length} billeteras dan lo mismo en la app y en la base`, distintas.length === 0, distintas.join(' | '));
    await comoBase();
  }

  // ------------------------------------------------------------------ de la ganancia a la caja
  // Con los datos REALES: el puente de Reportes (src/lib/puente.ts) cierra
  // exacto, sin nada "sin explicar", en varios períodos y para cada billetera.
  // Y su inicio y su cierre son los saldos que da la base para esos días: el
  // número de abajo del puente es el mismo que el de Billeteras.
  console.log('\n--- de la ganancia a la caja, con los datos reales ---\n');
  {
    const { puenteDeCaja } = await import('../src/lib/puente.ts');
    const { hoy, sumarDias } = await import('../src/lib/dias.ts');
    const billeteras = (await c.query(
      `select id, name, initial_balance, parent_id, currency_code from public.wallets where workspace_id=$1 and deleted_at is null`, [WS])).rows;
    const cuentas = billeteras.map((w) => ({
      id: w.id, name: w.name, initial_balance: Number(w.initial_balance), parent_id: w.parent_id,
      currency_id: w.currency_code.toLowerCase(), balance: 0,
    }));
    const movimientos = (await c.query(
      `select wallet_id, destination_wallet_id, amount, type, date, settles_at, reconciliation_id
         from public.transactions where workspace_id=$1 and deleted_at is null`, [WS])).rows.map((t) => ({
      account_id: t.wallet_id,
      destination_account_id: t.destination_wallet_id,
      amount: Number(t.amount),
      type: t.type,
      date: t.date.toISOString(),
      settles_at: t.settles_at ? t.settles_at.toISOString() : null,
      reconciliation_id: t.reconciliation_id,
    }));

    const HOY = hoy();
    const periodos = [
      ['desde el principio', '2025-01-01', HOY],
      ['este año', `${HOY.slice(0, 4)}-01-01`, HOY],
      ['noviembre de 2026', '2026-11-01', '2026-11-30'],
      ['un solo día', '2026-11-20', '2026-11-20'],
    ];
    const raices = billeteras.filter((w) => !w.parent_id).map((w) => w.id);
    const alcances = ['all', ...billeteras.map((w) => w.id)];
    const puente = (alcance, desde, hasta) => puenteDeCaja({ cuentas, movimientos, alcance, desde, hasta, hoy: HOY });

    const mal = [];
    for (const [nombre, desde, hasta] of periodos) {
      for (const alcance of alcances) {
        const p = puente(alcance, desde, hasta);
        if (!p) { mal.push(`${nombre}/${alcance}: sin puente`); continue; }
        const otros = p.filas.find((f) => f.clave === 'otros');
        const suma = p.inicio + p.filas.reduce((s, f) => s + f.monto, 0);
        if (otros || Math.abs(suma - p.cierre) >= 0.01) {
          mal.push(`${nombre}/${alcance}: ${otros ? `sin explicar ${otros.monto}` : 'no cierra'}`);
        }
      }
    }
    ok(`el puente cierra sin nada sin explicar (${periodos.length} períodos × ${alcances.length} alcances)`,
      mal.length === 0, mal.join(' | '));

    await ser(DUENIO);
    const saldoEnLaBase = async (dia) => {
      let s = 0;
      for (const id of raices) {
        s += Number(await valor(
          `select public.wallet_expected_balance($1, (($2::date) + time '12:00') at time zone 'America/Argentina/Buenos_Aires')`,
          [id, dia]));
      }
      return s;
    };
    const distintos = [];
    for (const [nombre, desde, hasta] of periodos) {
      const p = puente('all', desde, hasta);
      const inicio = await saldoEnLaBase(sumarDias(desde, -1));
      const cierre = await saldoEnLaBase(p.corte);
      if (Math.abs(inicio - p.inicio) >= 0.01 || Math.abs(cierre - p.cierre) >= 0.01) {
        distintos.push(`${nombre}: app ${p.inicio} → ${p.cierre}, base ${inicio} → ${cierre}`);
      }
    }
    ok('su inicio y su cierre son los saldos que da la base para esos días', distintos.length === 0, distintos.join(' | '));
    await comoBase();

    // Para leer, no para probar: el puente de este año, como lo ve la pantalla.
    const p = puente('all', `${HOY.slice(0, 4)}-01-01`, HOY);
    const plata = (n) => n.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    console.log(`      inicio ${plata(p.inicio)}`);
    for (const f of p.filas) console.log(`      ${f.clave.padEnd(16)} ${plata(f.monto)}`);
    console.log(`      cierre ${plata(p.cierre)} (al ${p.corte})`);
  }

  const billetera = async (nombre, opciones = {}) =>
    (await uno(
      `insert into public.wallets (user_id, workspace_id, name, type, currency_code, initial_balance, parent_id)
       values ($1,$2,$3,'bank','ARS',$4,$5) returning id`,
      [DUENIO, WS, nombre, opciones.saldo ?? 0, opciones.padre ?? null]
    )).id;

  // `fecha` y `sePaga` son expresiones SQL (ver `momento`).
  const movimiento = async (w, tipo, monto, fecha, sePaga = 'null') =>
    (await uno(
      `insert into public.transactions (user_id, workspace_id, wallet_id, type, amount, currency_code, description, date, settles_at)
       values ($1,$2,$3,$4,$5,'ARS','zz prueba de arqueo', ${fecha}, ${sePaga}) returning id`,
      [DUENIO, WS, w, tipo, monto]
    )).id;

  const esperado = async (w, cuando = 'now()') =>
    Number(await valor(`select public.wallet_expected_balance($1, ${cuando})`, [w]));
  const contar = async (w, monto, nota = null) =>
    uno('select * from public.record_reconciliation($1, $2, $3)', [w, monto, nota]);
  const resolver = async (id, como, motivo = null) =>
    uno('select * from public.resolver_arqueo($1, $2, $3)', [id, como, motivo]);

  // ------------------------------------------------------------------ el día
  console.log('\n--- cuenta el día, no la hora ---\n');
  const banco = await billetera('zz Banco de arqueo', { saldo: 1000 });
  await movimiento(banco, 'expense', 100, momento(-1, '09:00'));
  // El caso de Bancos: un pago con "Se paga hoy" guardado a las 23:00.
  await movimiento(banco, 'expense', 200, momento(-10, '12:00'), momento(0, '23:00'));
  await movimiento(banco, 'expense', 300, momento(-10, '12:00'), momento(1, '00:30'));

  await ser(DUENIO);
  ok('a las 00:30 ya cuenta lo que se paga hoy a las 23:00',
    (await esperado(banco, momento(0, '00:30'))) === 700, String(await esperado(banco, momento(0, '00:30'))));
  ok('a las 23:59 da lo mismo: el número no cambia durante el día',
    (await esperado(banco, momento(0, '23:59'))) === 700);
  ok('lo de mañana a las 00:30 no cuenta hoy', (await esperado(banco)) === 700);
  ok('mañana a las 00:01 sí cuenta', (await esperado(banco, momento(1, '00:01'))) === 400);

  // De los dos pagos a fecha (hoy 23:00 y mañana 00:30), sólo el de mañana
  // está pendiente: el de hoy ya está descontado del saldo.
  const pendientes = new Set((await c.query('select id from public.pending_settlements($1)', [WS])).rows.map((r) => r.id));
  const listados = (await c.query(
    `select id from public.transactions where wallet_id=$1 and settles_at is not null`, [banco])).rows
    .filter((t) => pendientes.has(t.id)).length;
  ok('"pagos programados" no lista un pago de hoy: ya está descontado del saldo', listados === 1, `lista ${listados} de 2`);

  // ------------------------------------------------------------------ contar
  console.log('\n--- contar ---\n');
  const cuadra = await contar(banco, 700);
  ok('contar lo mismo que la app: cuadra', cuadra.status === 'matched');
  ok('la hora la pone la base', Math.abs(+new Date(cuadra.counted_at) - Date.now()) < 120000);

  const p1 = await contar(banco, 900, '  conté con Joel  ');
  ok('contar de más: queda pendiente', p1.status === 'pending' && Number(p1.expected_amount) === 700);
  ok('la nota se guarda sin espacios de más', p1.note === 'conté con Joel');

  const p2 = await contar(banco, 950);
  ok('volver a contar reemplaza al pendiente anterior',
    (await valor('select resolution from public.wallet_reconciliations where id=$1', [p1.id])) === 'superseded');
  ok('y queda una sola diferencia abierta',
    Number(await valor(`select count(*) from public.wallet_reconciliations where wallet_id=$1 and status='pending'`, [banco])) === 1);
  ok('quién lo reemplazó queda escrito',
    (await valor('select resolved_by from public.wallet_reconciliations where id=$1', [p1.id])) === DUENIO);

  await negado('no acepta NaN', `select public.record_reconciliation($1, 'NaN'::numeric)`, [banco], /no es válido/);
  await negado('no acepta infinito', `select public.record_reconciliation($1, 'Infinity'::numeric)`, [banco], /no es válido/);
  await negado('la firma vieja con fecha ya no existe',
    `select public.record_reconciliation($1, 1::numeric, now() - interval '3 days', null)`, [banco], /does not exist|no existe/);

  await comoBase();
  const grupo = await billetera('zz Grupo de arqueo');
  const caja = await billetera('zz Caja del grupo', { padre: grupo });
  const descubierto = await billetera('zz Cuenta en descubierto', { saldo: -500 });
  await ser(DUENIO);
  await negado('una billetera que agrupa no se arquea', 'select public.record_reconciliation($1, 0)', [grupo], /agrupa subcuentas/);
  ok('una cuenta en rojo se puede contar en rojo', (await contar(descubierto, -500)).status === 'matched');
  void caja;

  // ------------------------------------------------------------------ nadie escribe directo
  console.log('\n--- un arqueo no se edita ---\n');
  await negado('no se cambia lo esperado a mano',
    'update public.wallet_reconciliations set expected_amount = 950 where id = $1', [p2.id], /permission denied/);
  await negado('no se cambia lo contado a mano',
    'update public.wallet_reconciliations set counted_amount = 700 where id = $1', [p2.id], /permission denied/);
  await negado('no se cierra a mano, sin pasar por resolver',
    `update public.wallet_reconciliations set status='resolved', resolution='explained' where id = $1`, [p2.id], /permission denied/);
  await negado('no se inserta un arqueo a mano',
    `insert into public.wallet_reconciliations (workspace_id, wallet_id, user_id, counted_amount, expected_amount, status)
     values ($1,$2,public.current_user_id(),1,1,'matched')`, [WS, banco], /permission denied/);

  // ------------------------------------------------------------------ resolver
  console.log('\n--- resolver ---\n');
  await negado('dejar constancia sin motivo, no', 'select public.resolver_arqueo($1, $2, $3)', [p2.id, 'explained', '   '], /motivo/);
  await negado('ajustar sin motivo, no', 'select public.resolver_arqueo($1, $2, null)', [p2.id, 'adjusted'], /motivo/);
  await negado('"ya cuadra" cuando no cuadra, no', 'select public.resolver_arqueo($1, $2)', [p2.id, 'corrected'], /Todavía no cuadra: sobran \$250,00/);
  await negado('una forma de resolver inventada, no', 'select public.resolver_arqueo($1, $2, $3)', [p2.id, 'borrado', 'x'], /desconocida/);

  // Alguien carga lo que faltaba: la diferencia se recalcula, no queda la foto.
  await comoBase();
  await movimiento(banco, 'income', 50, momento(0, '09:00'));
  await ser(DUENIO);
  const ajustado = await resolver(p2.id, 'adjusted', 'Comisiones que el banco no informa');
  const ajuste = await uno('select * from public.transactions where id = $1', [ajustado.adjustment_transaction_id]);
  ok('el ajuste es por la diferencia de HOY (200), no por la de la foto (250)', Number(ajuste.amount) === 200, ajuste.amount);
  ok('sobran: el ajuste es un ingreso', ajuste.type === 'income');
  ok('queda marcado como ajuste de ESE arqueo', ajuste.reconciliation_id === p2.id);
  ok('con la fecha del conteo', ajuste.date.getTime() === new Date(p2.counted_at).getTime());
  ok('el arqueo guarda contra qué se cerró', Number(ajustado.resolved_expected_amount) === 750);
  ok('y el motivo', ajustado.resolution_note === 'Comisiones que el banco no informa');
  ok('la foto original no se tocó', Number(ajustado.expected_amount) === 700);
  ok('después del ajuste, la app dice lo que se contó', (await esperado(banco)) === 950, String(await esperado(banco)));
  await negado('no se resuelve dos veces', 'select public.resolver_arqueo($1, $2, $3)', [p2.id, 'adjusted', 'otra vez'], /ya se resolvió/);
  await negado('uno reemplazado no se resuelve', 'select public.resolver_arqueo($1, $2, $3)', [p1.id, 'explained', 'x'], /reemplazó un conteo/);
  await negado('uno que cuadró no se resuelve', 'select public.resolver_arqueo($1, $2, $3)', [cuadra.id, 'explained', 'x'], /cuadró/);

  // Por la acción y no por fecha: dentro de una transacción todo comparte now().
  const historial = (await c.query(
    `select summary from public.activity_log
      where entity='wallet_reconciliations' and entity_id=$1 and action='update'`, [p2.id])).rows.map((r) => r.summary);
  ok('Actividad dice cuánto se ajustó y por qué',
    historial.some((s) => /^Ajustó el arqueo de zz Banco de arqueo por 200\.00: «Comisiones/.test(s)), historial.join(' | '));

  console.log('\n--- el ajuste no se falsifica ---\n');
  await negado('no se le saca la marca a un ajuste',
    'update public.transactions set reconciliation_id = null where id = $1', [ajuste.id], /No se puede cambiar/);
  const gasto = await uno(
    `insert into public.transactions (user_id, workspace_id, wallet_id, type, amount, currency_code, description, date)
     values (public.current_user_id(), $1, $2, 'expense', 10, 'ARS', 'zz gasto real', now()) returning id`, [WS, banco]);
  await negado('no se disfraza un gasto de ajuste (lo sacaría del resultado)',
    'update public.transactions set reconciliation_id = $2 where id = $1', [gasto.id, cuadra.id], /No se puede cambiar/);
  await negado('ni se carga uno nuevo ya marcado',
    `insert into public.transactions (user_id, workspace_id, wallet_id, type, amount, currency_code, description, date, reconciliation_id)
     values (public.current_user_id(), $1, $2, 'expense', 10, 'ARS', 'zz', now(), $3)`, [WS, banco, cuadra.id], /sólo lo asienta el arqueo/);
  // DB/054: lo que encontró la revisión. Un ajuste existente editado era un
  // gasto de cualquier monto fuera del resultado, con el arqueo diciendo
  // "ajustado".
  const NO_SE_EDITA = /no se edita/;
  await negado('a un ajuste no se le cambia el monto',
    'update public.transactions set amount = 5000000 where id = $1', [ajuste.id], NO_SE_EDITA);
  await negado('ni el tipo (un sobrante convertido en gasto)',
    `update public.transactions set type = 'expense' where id = $1`, [ajuste.id], NO_SE_EDITA);
  await negado('ni la categoría (un "Proveedores" escondido)',
    `update public.transactions set category_id = (select id from public.categories where workspace_id=$2 and type='income' and deleted_at is null and id <> transactions.category_id limit 1) where id = $1`,
    [ajuste.id, WS], NO_SE_EDITA);
  await negado('ni la billetera', 'update public.transactions set wallet_id = $2 where id = $1', [ajuste.id, descubierto], NO_SE_EDITA);
  await negado('ni la fecha', `update public.transactions set date = date - interval '40 days' where id = $1`, [ajuste.id], NO_SE_EDITA);
  await negado('no se da de baja', 'update public.transactions set deleted_at = now() where id = $1', [ajuste.id], NO_SE_EDITA);
  await negado('ni se borra con un DELETE (la política lo permite para lo demás)',
    'delete from public.transactions where id = $1', [ajuste.id], /no se borra/);
  ok('de un ajuste sí se corrige la descripción, que no cambia la plata',
    (await c.query(`update public.transactions set description = 'zz corregido' where id = $1`, [ajuste.id])).rowCount === 1);
  ok('y se marca como revisado',
    (await c.query(`update public.transactions set status = 'warning', is_checkpoint = true where id = $1`, [ajuste.id])).rowCount === 1);
  ok('un movimiento que no es ajuste se sigue editando como siempre',
    (await c.query('update public.transactions set amount = 11 where id = $1', [gasto.id])).rowCount === 1);
  await c.query('update public.transactions set amount = 10 where id = $1', [gasto.id]);

  console.log('\n--- corregido y constancia ---\n');
  // Ahora la app dice 940 (950 − el gasto de 10).
  const p3 = await contar(banco, 990);
  await comoBase();
  await movimiento(banco, 'income', 50, momento(0, '10:00'));
  await ser(DUENIO);
  const corregido = await resolver(p3.id, 'corrected');
  ok('cargado lo que faltaba, se cierra como corregido', corregido.resolution === 'corrected' && corregido.adjustment_transaction_id === null);

  // La app dice 990. Se cuentan 1000, y después aparece el ingreso de 10.
  const pYa = await contar(banco, 1000);
  await comoBase();
  await movimiento(banco, 'income', 10, momento(0, '11:00'));
  await ser(DUENIO);
  await negado('no se ajusta algo que ya cuadra', 'select public.resolver_arqueo($1, $2, $3)', [pYa.id, 'adjusted', 'x'], /Ya cuadra/);
  await negado('ni se deja constancia de una diferencia que no existe',
    'select public.resolver_arqueo($1, $2, $3)', [pYa.id, 'explained', 'x'], /Ya cuadra/);

  const p4 = await contar(banco, 900);
  const antes = await esperado(banco);
  // DB/054: lo que se vio es lo que se cierra. La pantalla mostraba −100.
  await negado('si la diferencia cambió desde que se miró, no cierra',
    'select public.resolver_arqueo($1, $2, $3, $4)', [p4.id, 'explained', 'x', -90], /cambió mientras lo mirabas: ahora faltan \$100,00/);
  const constancia = await uno('select * from public.resolver_arqueo($1, $2, $3, $4)', [p4.id, 'explained', 'Retiro de Nico sin cargar', -100]);
  ok('dejar constancia cierra la diferencia', constancia.status === 'resolved' && constancia.resolution === 'explained');
  ok('pero no toca el saldo', (await esperado(banco)) === antes);

  const p5 = await contar(banco, 800);
  const faltante = await resolver(p5.id, 'adjusted', 'Faltante sin explicar');
  ok('faltan: el ajuste es un gasto',
    (await valor('select type from public.transactions where id=$1', [faltante.adjustment_transaction_id])) === 'expense');

  // ------------------------------------------------------------------ invariantes de la base
  console.log('\n--- lo que la base garantiza sola ---\n');
  await comoBase();
  await c.query(`insert into public.wallet_reconciliations (workspace_id, wallet_id, user_id, counted_amount, expected_amount, status)
                 values ($1,$2,$3,1,0,'pending')`, [WS, banco, DUENIO]);
  await negado('dos diferencias abiertas en la misma billetera, no',
    `insert into public.wallet_reconciliations (workspace_id, wallet_id, user_id, counted_amount, expected_amount, status)
     values ($1,$2,$3,2,0,'pending')`, [WS, banco, DUENIO], /un_pendiente_por_billetera/);
  await negado('cerrado sin decir cómo, no',
    `insert into public.wallet_reconciliations (workspace_id, wallet_id, user_id, counted_amount, expected_amount, status)
     values ($1,$2,$3,2,0,'resolved')`, [WS, descubierto, DUENIO], /estado_coherente/);

  // Fusionar dos billeteras con una diferencia abierta cada una (DB/054): la
  // de la que queda pasaría a compararse contra la SUMA, y "ajustar" borraría
  // la plata fusionada. Se cierran las dos.
  const otraCaja = await billetera('zz Otra caja', { saldo: 300 });
  await c.query(`insert into public.wallet_reconciliations (workspace_id, wallet_id, user_id, counted_amount, expected_amount, status)
                 values ($1,$2,$3,5,0,'pending')`, [WS, otraCaja, DUENIO]);
  await ser(DUENIO);
  await c.query('select public.borrar_billetera($1, $2)', [otraCaja, banco]);
  ok('fusionar cierra las diferencias abiertas de las dos billeteras',
    Number(await valor(`select count(*) from public.wallet_reconciliations where wallet_id=$1 and status='pending'`, [banco])) === 0);
  ok('y lo contado antes ya no verifica el saldo fusionado',
    (await valor('select arqueos_validos_desde is not null from public.wallets where id=$1', [banco])) === true);

  // ------------------------------------------------------------------ clonar
  console.log('\n--- clonar el espacio da los mismos saldos ---\n');
  {
    const nuevo = await valor(`select public.clone_workspace($1, 'zz clon de prueba')`, [WS]);
    const saldos = async (ws) => Object.fromEntries((await c.query(
      `select name || ' ' || currency_code as k, public.wallet_expected_balance(id) as s
         from public.wallets where workspace_id=$1 and deleted_at is null`, [ws])).rows.map((r) => [r.k, Number(r.s)]));
    const original = await saldos(WS);
    const clon = await saldos(nuevo);
    const distintas = Object.keys(original).filter((k) => Math.abs((clon[k] ?? NaN) - original[k]) >= 0.01 || Number.isNaN(clon[k] ?? NaN));
    ok(`las ${Object.keys(original).length} billeteras del clon tienen el mismo saldo (fecha de pago, subcuentas, bajas)`,
      distintas.length === 0 && Object.keys(clon).length === Object.keys(original).length,
      distintas.map((k) => `${k}: ${original[k]} vs ${clon[k]}`).join(' | '));
    const resultado = async (ws) => Number(await valor(
      `select coalesce(sum(case when type='income' then amount else -amount end), 0) from public.transactions
        where workspace_id=$1 and deleted_at is null and type in ('income','expense') and reconciliation_id is null`, [ws]));
    ok('el clon tiene el mismo resultado: sus ajustes siguen fuera', (await resultado(nuevo)) === (await resultado(WS)));
    ok('y cada ajuste sigue atado a su arqueo',
      Number(await valor(`select count(*) from public.transactions t join public.wallet_reconciliations r
                            on r.id = t.reconciliation_id and r.adjustment_transaction_id = t.id where t.workspace_id=$1`, [nuevo]))
      === Number(await valor('select count(*) from public.transactions where workspace_id=$1 and reconciliation_id is not null', [WS])));
  }

  await negado('el resumen del historial no se puede llamar desde la app (decía el nombre de cualquier billetera)',
    `select public.reconciliation_summary(jsonb_build_object('wallet_id', $1::text), 'INSERT')`, [banco], /permission denied/);

  // ------------------------------------------------------------------ quién puede
  console.log('\n--- quién puede ---\n');
  const abierto = (await contar(banco, 12345)).id;
  await comoBase();
  await ser(COLAB);
  await negado('alguien de afuera no resuelve un arqueo', 'select public.resolver_arqueo($1, $2, $3)', [abierto, 'explained', 'x'], /no tenés acceso/);
  await negado('alguien de afuera no cuenta', 'select public.record_reconciliation($1, 1)', [banco], /no tenés acceso/);
  await comoBase();
  await c.query(`insert into public.workspace_members (workspace_id, user_id, role) values ($1,$2,'collaborator')
                 on conflict (workspace_id, user_id) do update set role='collaborator'`, [WS, COLAB]);
  await ser(COLAB);
  await negado('la encargada no resuelve un arqueo', 'select public.resolver_arqueo($1, $2, $3)', [abierto, 'adjusted', 'x'], /no tenés acceso/);
  await negado('la encargada no cuenta', 'select public.record_reconciliation($1, 1)', [banco], /no tenés acceso/);
  await negado('la encargada no clona el espacio (ahora es una función de la base)',
    `select public.clone_workspace($1, 'zz colado')`, [WS], /no encontrado/);

  // ------------------------------------------------------------------ vaciar y restaurar
  // Lo último: vacía el espacio entero (dentro de esta transacción).
  console.log('\n--- vaciar y restaurar ---\n');
  await ser(DUENIO);
  const purga = await valor(`select public.vaciar_espacio($1, 'zz prueba')`, [WS]);
  ok('vaciar cierra las diferencias abiertas (contra cero, "ajustar" asentaba todo lo contado)',
    (await valor('select status from public.wallet_reconciliations where id=$1', [abierto])) === 'resolved');
  ok('y lo contado antes deja de verificar',
    Number(await valor('select count(*) from public.wallets where workspace_id=$1 and deleted_at is null and arqueos_validos_desde is null', [WS])) === 0);
  ok('los ajustes se dan de baja con el resto (lo hace la base)',
    Number(await valor('select count(*) from public.transactions where workspace_id=$1 and reconciliation_id is not null and deleted_at is null', [WS])) === 0);
  const pVacio = await contar(banco, 777);
  await c.query('select public.restaurar_purga($1)', [purga]);
  ok('restaurar también cierra lo contado mientras estaba vacío',
    (await valor('select status from public.wallet_reconciliations where id=$1', [pVacio.id])) === 'resolved');
  ok('y devuelve los ajustes', Number(await valor(
    'select count(*) from public.transactions where workspace_id=$1 and reconciliation_id is not null and deleted_at is null', [WS])) > 0);
} finally {
  await c.query('rollback').catch(() => {});
  await c.end();
}

console.log(fallas === 0 ? '\nTodo bien: el arqueo compara días, se resuelve una vez y no se falsifica.' : `\n${fallas} falla(s).`);
process.exit(fallas === 0 ? 0 : 1);
