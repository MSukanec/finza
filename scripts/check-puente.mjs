// De la ganancia a la caja (src/lib/puente.ts), más los totales de Billeteras.
//
// El 2026-12-04 un socio de Samurai vio "Resultado $8,9M" con $4,3M en las
// billeteras, y arriba un "patrimonio" de $7,6M que contaba el efectivo dos
// veces. Cada caso de acá es una de las razones por las que el resultado y la
// caja no coinciden; los números esperados están hechos a mano.
const { puenteDeCaja } = await import('../src/lib/puente.ts');
const { totalesPorMoneda } = await import('../src/lib/cuentas.ts');
const { comprometido, withBalances } = await import('../src/lib/saldos.ts');
const { mostrarMes } = await import('../src/lib/dias.ts');

let fallas = 0;
const ok = (nombre, cond, detalle = '') => {
  if (cond) console.log(`OK    ${nombre}`);
  else { fallas++; console.log(`FALLA ${nombre}${detalle ? ` -> ${detalle}` : ''}`); }
};
const igual = (nombre, obtenido, esperado) =>
  ok(nombre, Math.abs(obtenido - esperado) < 0.005, `esperaba ${esperado}, dio ${obtenido}`);

const a = (dia) => `${dia}T12:00:00-03:00`;
const cuenta = (id, initial_balance, extra = {}) => ({
  id, name: id, initial_balance, balance: 0, currency_id: 'ars', type: 'bank', color: '', icon: '', created_at: '', ...extra,
});
const cuentas = [
  cuenta('banco', 5000),
  cuenta('efectivo', 0),
  cuenta('caja1', 1000, { parent_id: 'efectivo' }),
  cuenta('caja2', 0, { parent_id: 'efectivo' }),
];
const mov = (account_id, type, amount, dia, extra = {}) => ({
  account_id, type, amount, date: a(dia), settles_at: null, destination_account_id: null, reconciliation_id: null, ...extra,
});
const movimientos = [
  mov('caja1', 'income', 1000, '2026-03-05'),
  // Cheque de marzo que se cobra en abril: es gasto de marzo, sale de la caja en abril.
  mov('banco', 'expense', 300, '2026-03-10', { settles_at: a('2026-04-15') }),
  // Cheque de febrero que se cobró en marzo.
  mov('banco', 'expense', 200, '2026-02-20', { settles_at: a('2026-03-05') }),
  // Gasto de marzo pagado antes de que empezara marzo.
  mov('banco', 'expense', 150, '2026-03-02', { settles_at: a('2026-02-27') }),
  // Faltante en un arqueo: mueve caja, no es gasto.
  mov('caja2', 'expense', 50, '2026-03-12', { reconciliation_id: 'r1' }),
  mov('banco', 'contribution', 400, '2026-03-15'),
  mov('caja1', 'withdrawal', 100, '2026-03-20'),
  // Transferencia de una fila (DB/051).
  mov('banco', 'transfer', 250, '2026-03-21', { destination_account_id: 'caja1' }),
  // Transferencia vieja de dos filas: la entrante con monto negativo.
  mov('caja1', 'transfer', 80, '2026-03-22'),
  mov('caja2', 'transfer', -80, '2026-03-22'),
  // Después del período.
  mov('banco', 'income', 999, '2026-04-02'),
  // Gasto de abril pagado en marzo.
  mov('banco', 'expense', 70, '2026-04-03', { settles_at: a('2026-03-28') }),
  // De antes, y pagado antes.
  mov('banco', 'expense', 40, '2026-01-10'),
];

const HOY = '2026-04-10';
const puente = (alcance, desde = '2026-03-01', hasta = '2026-03-31') =>
  puenteDeCaja({ cuentas, movimientos, alcance, desde, hasta, hoy: HOY });
const fila = (p, clave) => p.filas.find((f) => f.clave === clave)?.monto ?? 0;
const cierra = (p) => p.inicio + p.filas.reduce((s, f) => s + f.monto, 0);
const saldoDe = (id, dia) => withBalances(cuentas, movimientos, dia).find((c) => c.id === id).balance;

console.log('\n--- todas las billeteras, marzo ---\n');
{
  const p = puente('all');
  igual('arranca con la plata del 28/2 (saldos iniciales y lo pagado antes)', p.inicio, 5810);
  igual('el resultado es ingresos menos egresos con fecha de marzo', fila(p, 'resultado'), 550);
  igual('el cheque de marzo que se cobra en abril se suma: todavía no salió', fila(p, 'gastos-despues'), 300);
  igual('el cheque de febrero pagado en marzo se resta', fila(p, 'gastos-de-antes'), -200);
  igual('lo pagado en otro período que el de su fecha va a adelantos', fila(p, 'adelantos'), 80);
  igual('el faltante del arqueo resta, aunque no sea gasto', fila(p, 'ajustes'), -50);
  igual('los aportes suman', fila(p, 'aportes'), 400);
  igual('los retiros restan', fila(p, 'retiros'), -100);
  ok('las transferencias entre billeteras propias no aparecen (de una y de dos filas)', !p.filas.some((f) => f.clave === 'transferencias'));
  igual('cierra con el saldo de las billeteras al 31/3', p.cierre, 6790);
  igual('y el cierre es la suma de las raíces de withBalances', p.cierre,
    saldoDe('banco', '2026-03-31') + saldoDe('efectivo', '2026-03-31'));
  igual('inicio + líneas = cierre', cierra(p), p.cierre);
  ok('no queda nada sin explicar', !p.filas.some((f) => f.clave === 'otros'));
  ok('los pendientes dicen en qué mes salen', JSON.stringify(p.pendientesPorMes) === JSON.stringify([{ mes: '2026-04', monto: 300 }]),
    JSON.stringify(p.pendientesPorMes));
  ok('el período cerrado se corta en su último día', p.corte === '2026-03-31');
}

console.log('\n--- una billetera sola ---\n');
{
  const p = puente('banco');
  igual('Bancos arranca con su saldo', p.inicio, 4810);
  igual('su resultado son sólo sus movimientos', fila(p, 'resultado'), -450);
  igual('la transferencia a la caja sale de Bancos', fila(p, 'transferencias'), -250);
  igual('inicio + líneas = cierre', cierra(p), p.cierre);
  igual('cierra con su saldo', p.cierre, saldoDe('banco', '2026-03-31'));
  ok('nada sin explicar', !p.filas.some((f) => f.clave === 'otros'));
}
{
  const p = puente('efectivo');
  igual('una que agrupa incluye a sus cajas', p.inicio, 1000);
  igual('el resultado es el de sus cajas', fila(p, 'resultado'), 1000);
  igual('la transferencia desde Bancos entra', fila(p, 'transferencias'), 250);
  igual('la transferencia vieja entre sus cajas no mueve nada', cierra(p), p.cierre);
  igual('cierra con su saldo', p.cierre, 2100);
}
{
  const p = puente('caja1');
  igual('una subcuenta sola ve la transferencia vieja como salida', fila(p, 'transferencias'), 250 - 80);
  igual('inicio + líneas = cierre', cierra(p), p.cierre);
}

console.log('\n--- el período que sigue abierto ---\n');
{
  const p = puente('all', '2026-04-01', '2026-04-30');
  ok('la caja se cuenta hasta hoy, no hasta fin de mes', p.corte === HOY);
  igual('el resultado incluye lo de abril', fila(p, 'resultado'), 999 - 70);
  igual('el gasto de abril pagado en marzo ya estaba descontado', fila(p, 'adelantos'), 70);
  ok('el cheque de marzo que se cobra el 15/4 no es de este período ni se cobró todavía',
    !p.filas.some((f) => f.clave === 'gastos-de-antes'));
  igual('inicio + líneas = cierre', cierra(p), p.cierre);
  ok('un período que todavía no empezó no tiene puente', puente('all', '2026-05-01', '2026-05-31') === null);
}

console.log('\n--- el resultado es el mismo número que el indicador ---\n');
{
  const soloMarzo = (t) => t.date.startsWith('2026-03');
  const p = puenteDeCaja({ cuentas, movimientos, alcance: 'all', desde: '2026-03-01', hasta: '2026-03-31', hoy: HOY, enPeriodo: soloMarzo });
  igual('con el filtro de la pantalla da lo mismo', fila(p, 'resultado'), 550);
}

console.log('\n--- los totales de Billeteras ---\n');
{
  const conSaldo = [
    { ...cuenta('efectivo', 0), balance: 3000 },
    { ...cuenta('caja1', 0, { parent_id: 'efectivo' }), balance: 2000 },
    { ...cuenta('caja2', 0, { parent_id: 'efectivo' }), balance: 1000 },
    { ...cuenta('banco', 0), balance: 500 },
    { ...cuenta('dolares', 0, { currency_id: 'usd' }), balance: 100 },
  ];
  const t = totalesPorMoneda(conSaldo);
  // El caso de la pantalla: Efectivo + sus dos cajas contaban el efectivo dos veces.
  ok('cada moneda por separado, sin contar dos veces y sin convertir',
    JSON.stringify(t) === JSON.stringify([{ moneda: 'ars', total: 3500 }, { moneda: 'usd', total: 100 }]), JSON.stringify(t));

  const usd = cuenta('dolares', 0, { currency_id: 'usd' });
  const c = comprometido([...cuentas, usd], [
    mov('banco', 'expense', 300, '2026-04-01', { settles_at: a('2026-04-15') }),
    mov('banco', 'expense', 200, '2026-04-01', { settles_at: a('2026-05-02') }),
    mov('banco', 'expense', 999, '2026-04-01', { settles_at: a(HOY) }),
    mov('banco', 'transfer', 777, '2026-04-20', { destination_account_id: 'caja1' }),
    mov('banco', 'income', 50, '2026-06-03'),
    mov('dolares', 'expense', 10, '2026-04-01', { settles_at: a('2026-04-30') }),
    mov('banco', 'expense', 5, '2026-03-01', { settles_at: a('2026-03-02') }),
  ], HOY);
  const ars = c.find((x) => x.moneda === 'ars');
  igual('lo comprometido suma lo que sale después de hoy', ars?.total ?? 0, 450);
  ok('por mes, y un cobro futuro resta',
    JSON.stringify(ars?.porMes) === JSON.stringify([{ mes: '2026-04', monto: 300 }, { mes: '2026-05', monto: 200 }, { mes: '2026-06', monto: -50 }]),
    JSON.stringify(ars?.porMes));
  igual('cada moneda aparte', c.find((x) => x.moneda === 'usd')?.total ?? 0, 10);
  ok('pesos primero', c[0]?.moneda === 'ars');
  ok('el mes se muestra con el año', mostrarMes('2026-12') === 'Dic 26' && mostrarMes('2027-01-15') === 'Ene 27');
}

process.exit(fallas === 0 ? 0 : 1);
