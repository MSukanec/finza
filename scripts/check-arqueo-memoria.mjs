// Las reglas del arqueo del lado de la app (src/lib/dias, saldos, arqueo y
// money), sin base. La base tiene las suyas en check:arqueos, con los mismos
// casos; cada uno salió de lo que pasó con Bancos en Samurai el 2026-11-20.
process.env.NEXT_PUBLIC_SUPABASE_URL ||= 'http://localhost';
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||= 'anon';

const { diaDe, hoy, sumarDias, diasEntre, mostrarDia } = await import('../src/lib/dias.ts');
const { withBalances } = await import('../src/lib/saldos.ts');
const { diferenciaVigente, estadoDeLaBilletera, pistasDeArqueo, pendienteDe } = await import('../src/lib/arqueo.ts');
const { afectaResultado, formatMoney } = await import('../src/lib/money.ts');

let fallas = 0;
const ok = (nombre, cond, detalle = '') => {
  if (cond) console.log(`OK    ${nombre}`);
  else { fallas++; console.log(`FALLA ${nombre}${detalle ? ` -> ${detalle}` : ''}`); }
};

// Un momento del día del negocio (Argentina, UTC−3, sin horario de verano).
const HOY = hoy();
const a = (dia, hora = '12:00') => new Date(`${dia}T${hora}:00-03:00`).toISOString();
const ARS = { id: 'ars', code: 'ARS', name: 'Peso', symbol: '$', decimals: 2 };
const plata = (n) => formatMoney(n, ARS);

console.log('\n--- el día del negocio ---\n');
ok('un día suelto queda como está (no se corre a ayer por UTC)', diaDe('2026-11-20') === '2026-11-20');
ok('las 23:30 del 19 en Argentina son el 19, aunque en UTC ya sea 20', diaDe('2026-11-20T02:30:00Z') === '2026-11-19');
ok('el mediodía con que se guardan las fechas cae en su día', diaDe('2026-11-20T15:00:00+00:00') === '2026-11-20');
ok('sumar días cruza fin de mes', sumarDias('2026-11-30', 1) === '2026-12-01');
ok('días entre dos fechas', diasEntre('2026-11-20', '2026-11-30') === 10 && diasEntre('2026-11-30', '2026-11-20') === -10);
ok('se muestra sin año si es de este año', mostrarDia(`${HOY.slice(0, 4)}-11-20`) === '20/11');

console.log('\n--- el saldo cuenta el día, no la hora ---\n');
const banco = { id: 'banco', name: 'Bancos', initial_balance: 1000, currency_id: 'ars', balance: 0, color: '', icon: '', type: 'bank', created_at: '' };
const base = [
  { id: 'm1', account_id: 'banco', amount: 100, type: 'expense', date: a(sumarDias(HOY, -1)) },
  // El caso de Bancos: se paga HOY, guardado a las 23:00. Cuenta hoy a cualquier hora.
  { id: 'm2', account_id: 'banco', amount: 200, type: 'expense', date: a(sumarDias(HOY, -10)), settles_at: a(HOY, '23:00') },
  // Mañana a las 00:30: no cuenta hoy.
  { id: 'm3', account_id: 'banco', amount: 300, type: 'expense', date: a(sumarDias(HOY, -10)), settles_at: a(sumarDias(HOY, 1), '00:30') },
  // Un cobro que entra mañana.
  { id: 'm4', account_id: 'banco', amount: 50, type: 'income', date: a(sumarDias(HOY, -2)), settles_at: a(sumarDias(HOY, 1)) },
];
const r = withBalances([banco], base)[0];
ok('lo que se paga hoy a las 23:00 ya está descontado', r.balance === 700, String(r.balance));
ok('comprometido: sale 300, entra 50 → 250', r.committed === 250, String(r.committed));
ok('mañana ya cuenta todo', withBalances([banco], base, sumarDias(HOY, 1))[0].balance === 450);
ok('el saldo de un día pasado no ve lo posterior', withBalances([banco], base, sumarDias(HOY, -1))[0].balance === 900);

console.log('\n--- el ajuste no es resultado ---\n');
ok('un ingreso es resultado', afectaResultado({ type: 'income' }));
ok('un aporte no', !afectaResultado({ type: 'contribution' }));
ok('un ajuste por arqueo no, aunque sea un ingreso', !afectaResultado({ type: 'income', reconciliation_id: 'r1' }));
ok('ni un faltante, aunque sea un gasto', !afectaResultado({ type: 'expense', reconciliation_id: 'r1' }));

console.log('\n--- la fila de la billetera ---\n');
const conteo = (o) => ({
  id: o.id, wallet_id: 'banco', user_id: 'u', counted_at: a(o.dia ?? HOY, '11:35'),
  counted_amount: o.contado ?? 0, expected_amount: o.esperado ?? 0,
  status: o.status ?? 'matched', resolution: o.resolution ?? null,
  adjustment_transaction_id: null, note: null, created_at: '',
});
ok('sin conteos: "Sin arquear"', estadoDeLaBilletera([], { id: 'banco' }).texto === 'Sin arquear');
ok('cuadró hoy: "Arqueado hoy"', estadoDeLaBilletera([conteo({ id: 'a' })], { id: 'banco' }).texto === 'Arqueado hoy');
ok('cuadró ayer: "Arqueado ayer"', estadoDeLaBilletera([conteo({ id: 'a', dia: sumarDias(HOY, -1) })], { id: 'banco' }).texto === 'Arqueado ayer');
ok('ajustado hace 3 días: verificado',
  estadoDeLaBilletera([conteo({ id: 'a', dia: sumarDias(HOY, -3), status: 'resolved', resolution: 'adjusted' })], { id: 'banco' }).texto === 'Arqueado hace 3 días');
// El defecto: decía "Arqueado hoy" debajo de un número que no cuadraba.
const explicado = estadoDeLaBilletera([conteo({ id: 'a', status: 'resolved', resolution: 'explained' })], { id: 'banco' });
ok('con constancia NO dice que está verificado', explicado.texto === 'Arqueado hoy · no cuadró' && !explicado.verificado, explicado.texto);
ok('con una diferencia abierta: "Según la app"', estadoDeLaBilletera([conteo({ id: 'a', status: 'pending' })], { id: 'banco' }).texto === 'Según la app');
// DB/054: después de fusionar o vaciar, lo contado antes no verifica el saldo nuevo.
ok('un conteo de antes de una fusión ya no verifica',
  estadoDeLaBilletera([conteo({ id: 'a', dia: sumarDias(HOY, -3) })], { id: 'banco', arqueos_validos_desde: a(sumarDias(HOY, -1)) }).texto === 'Sin arquear');
ok('uno de después, sí',
  estadoDeLaBilletera([conteo({ id: 'a' })], { id: 'banco', arqueos_validos_desde: a(sumarDias(HOY, -1)) }).texto === 'Arqueado hoy');

console.log('\n--- la diferencia es la de hoy, no la foto ---\n');
// Ariel contó 2.008.875,01; la app tenía 1.189.998,87 → sobran 818.876,14.
// Al día siguiente se cargó la venta de ese día (387.660): quedan 431.216,14.
const bancos = { ...banco, initial_balance: 1189998.87 };
const deAriel = conteo({ id: 'ariel', contado: 2008875.01, esperado: 1189998.87, status: 'pending' });
ok('antes de cargar la venta: sobran 818.876,14',
  Math.abs(diferenciaVigente(deAriel, [bancos], []).diferencia - 818876.14) < 0.005);
const venta = { id: 'venta', account_id: 'banco', amount: 387660, type: 'income', date: a(HOY, '00:00') };
ok('después de cargarla: sobran 431.216,14',
  Math.abs(diferenciaVigente(deAriel, [bancos], [venta]).diferencia - 431216.14) < 0.005);
ok('lo cargado DESPUÉS del día del conteo no la cambia',
  Math.abs(diferenciaVigente(deAriel, [bancos], [{ ...venta, date: a(sumarDias(HOY, 1)) }]).diferencia - 818876.14) < 0.005);
ok('hay un solo pendiente por billetera y se encuentra', pendienteDe([conteo({ id: 'x' }), deAriel], 'banco')?.id === 'ariel');

console.log('\n--- por dónde buscar ---\n');
const pistas = (diferencia, movimientos, arqueos = []) =>
  pistasDeArqueo({
    rec: deAriel, diferencia, transactions: movimientos, arqueos,
    nombreDeBilletera: (id) => ({ caja: 'Caja mayor' })[id] ?? id, formatear: plata,
  });

// El caso real: dos pagos con "Se paga" ese día; el banco debitó el IIBB y no el otro.
const gasto = { id: 'gasto', account_id: 'banco', amount: 821317, type: 'expense', description: 'Gasto', date: a(sumarDias(HOY, -65)), settles_at: a(HOY) };
const iibb = { id: 'iibb', account_id: 'banco', amount: 574566.13, type: 'expense', description: 'IIBB PBA-CABA Octubre26', date: a(sumarDias(HOY, -20)), settles_at: a(HOY) };
const deBancos = pistas(818876.14, [iibb, gasto]);
ok('la primera pista es el pago a fecha que más se parece a la diferencia',
  deBancos[0]?.tipo === 'fecha-de-pago' && deBancos[0].movimiento?.id === 'gasto', deBancos[0]?.texto);
ok('y dice cuánto queda: la diferencia es ese pago menos $2.440,86',
  /menos \$2\.440,86/.test(deBancos[0]?.texto ?? ''), deBancos[0]?.texto);
ok('dice qué hacer: corregir la fecha si no se debitó', /corregí la fecha/.test(deBancos[0]?.texto ?? ''));

// Faltan: un pago que la app descuenta el jueves y el banco ya debitó.
const adelantado = { id: 'adel', account_id: 'banco', amount: 5000, type: 'expense', description: 'Cheque Naccato', date: a(sumarDias(HOY, -30)), settles_at: a(sumarDias(HOY, 3)) };
const faltan = pistas(-5000, [adelantado]);
ok('faltan: un pago futuro que ya salió, exacto', faltan[0]?.movimiento?.id === 'adel' && /adelantá la fecha/.test(faltan[0].texto) && /exactamente/.test(faltan[0].texto), faltan[0]?.texto);
ok('sobran: un pago futuro NO explica plata de más', !pistas(5000, [adelantado]).some((p) => p.tipo === 'fecha-de-pago'));

const repetido = { id: 'rep', account_id: 'banco', amount: 12345, type: 'expense', description: 'Verdulería', date: a(sumarDias(HOY, -2)) };
ok('el mismo monto en esta billetera: posible duplicado', pistas(12345, [repetido]).some((p) => p.tipo === 'mismo-monto' && p.movimiento?.id === 'rep'));
const enOtra = { id: 'otra', account_id: 'caja', amount: 777, type: 'income', description: 'Ingreso', date: a(sumarDias(HOY, -1)) };
ok('el mismo monto en otra billetera: lo nombra',
  pistas(-777, [enOtra]).some((p) => p.tipo === 'otra-billetera' && /Caja mayor/.test(p.texto)));

const bueno = conteo({ id: 'bueno', dia: sumarDias(HOY, -5), status: 'matched' });
const desde = pistas(100, [repetido, { ...repetido, id: 'viejo', date: a(sumarDias(HOY, -9)) }], [bueno]).find((p) => p.tipo === 'desde-el-ultimo');
ok('cuenta los movimientos desde el último conteo que cuadró (uno, no el viejo)', /hay 1 movimiento/.test(desde?.texto ?? ''), desde?.texto);
ok('sin conteo bueno antes, lo dice', /nunca cuadró/.test(pistas(100, []).find((p) => p.tipo === 'desde-el-ultimo')?.texto ?? ''));
ok('si cuadra, no hay pistas', pistas(0, [gasto]).length === 0);

// Revisión de DB/054: la caja contada a las 11:35 y una venta de ese mismo día
// cargada a la noche. La app la cuenta (es de ese día), pero no sabe si pasó
// antes o después de contar: es lo primero que tiene que decir.
const ventaDeLaTarde = {
  id: 'tarde', account_id: 'banco', amount: 300000, type: 'income', description: 'Ventas', date: a(HOY, '12:00'),
  created_at: a(HOY, '22:10'),
};
const conLaTarde = pistas(-295000, [ventaDeLaTarde, gasto]);
ok('lo cargado después de contar con fecha de ese día es la primera pista',
  conLaTarde[0]?.tipo === 'despues-de-contar' && /no ajustes, volvé a contar/.test(conLaTarde[0].texto), conLaTarde[0]?.texto);
ok('y dice cuánto pesa', /\+\$300\.000,00/.test(conLaTarde[0]?.texto ?? ''), conLaTarde[0]?.texto);
ok('lo cargado ANTES de contar no es "después"',
  !pistas(-295000, [{ ...ventaDeLaTarde, created_at: a(HOY, '10:00') }]).some((p) => p.tipo === 'despues-de-contar'));

// Una transferencia de una billetera a sí misma (DB/051 la permite) no mueve
// plata: no puede aparecer como explicación.
const aSiMisma = { id: 'misma', account_id: 'banco', destination_account_id: 'banco', amount: 5000, type: 'transfer', description: 'Pase', date: a(sumarDias(HOY, -30)), settles_at: a(HOY) };
ok('una transferencia de una billetera a sí misma no es pista', !pistas(5000, [aSiMisma]).some((p) => p.movimiento?.id === 'misma'));

// Un conteo que cuadró ANTES de una fusión no sirve de punto de partida.
const fusion = pistasDeArqueo({
  rec: deAriel, diferencia: 100, transactions: [], arqueos: [bueno], validosDesde: a(sumarDias(HOY, -2)),
  nombreDeBilletera: (id) => id, formatear: plata,
}).find((p) => p.tipo === 'desde-el-ultimo');
ok('un conteo de antes de una fusión no cuenta como "el último que cuadró"', /nunca cuadró/.test(fusion?.texto ?? ''), fusion?.texto);

process.exit(fallas === 0 ? 0 : 1);
