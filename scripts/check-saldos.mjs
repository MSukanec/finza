// Prueba el cálculo de saldos: subcuentas que suman al padre, cheques que
// todavía no se cobraron, y aportes que mueven caja aunque no sean resultado.
// El store importa el cliente de Supabase, que exige estas variables al
// cargarse. Acá no se hace ninguna llamada: se prueba una función pura.
process.env.NEXT_PUBLIC_SUPABASE_URL ||= 'http://localhost';
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||= 'anon';

const { withBalances } = await import('../src/stores/finance-store.ts');
const { montoParaMostrar } = await import('../src/lib/money.ts');

const HOY = Date.now();
const dias = (n) => new Date(HOY + n * 86400000).toISOString();

const cuentas = [
  { id: 'efectivo', name: 'Efectivo', initial_balance: 0, currency_id: 'ars', balance: 0, color: '', icon: '', type: 'cash', created_at: '' },
  { id: 'reg', name: 'Caja registradora', parent_id: 'efectivo', initial_balance: 1000, currency_id: 'ars', balance: 0, color: '', icon: '', type: 'cash', created_at: '' },
  { id: 'fuerte', name: 'Caja fuerte', parent_id: 'efectivo', initial_balance: 500, currency_id: 'ars', balance: 0, color: '', icon: '', type: 'cash', created_at: '' },
  { id: 'banco', name: 'Banco', initial_balance: 0, currency_id: 'ars', balance: 0, color: '', icon: '', type: 'bank', created_at: '' },
];

const movimientos = [
  { id: '1', account_id: 'reg', amount: 300, type: 'income', date: dias(-5) },
  { id: '2', account_id: 'reg', amount: 100, type: 'expense', date: dias(-4) },
  { id: '3', account_id: 'fuerte', amount: 200, type: 'contribution', date: dias(-3) },
  // Cheque emitido hace 3 días, se cobra en 10: todavía no toca la caja.
  { id: '4', account_id: 'banco', amount: 900, type: 'expense', date: dias(-3), settles_at: dias(10) },
  // Transferencia de una fila (DB/051): resta en el origen y suma en el destino.
  { id: '5', account_id: 'reg', destination_account_id: 'banco', amount: 50, type: 'transfer', date: dias(-2) },
  // Transferencia vieja, de dos filas: la entrante con monto negativo. Tiene
  // que seguir dando lo mismo que si fuera una sola.
  { id: '6', account_id: 'fuerte', amount: 30, type: 'transfer', date: dias(-2) },
  { id: '7', account_id: 'banco', amount: -30, type: 'transfer', date: dias(-2) },
];

const r = withBalances(cuentas, movimientos);
const saldo = (id) => r.find((a) => a.id === id);

const casos = [
  ['Caja registradora: 1000 + 300 - 100 - 50 transferidos', saldo('reg').balance, 1150],
  ['Caja fuerte: 500 + 200 de aporte - 30 por la transferencia vieja', saldo('fuerte').balance, 670],
  ['Efectivo es la suma de sus cajas', saldo('efectivo').balance, 1820],
  ['Efectivo queda marcada como agrupador', saldo('efectivo').isGroup, true],
  ['Banco NO descuenta el cheque y SUMA las dos transferencias (50 + 30)', saldo('banco').balance, 80],
  ['Banco muestra los 900 comprometidos', saldo('banco').committed, 900],

  // Cómo se ve en la lista. Antes el origen salía en positivo y el destino en
  // negativo: exactamente al revés de lo que pasó.
  ['Transferencia de una fila: sin signo', montoParaMostrar(movimientos[4]).signo, ''],
  ['Pata vieja que pagó: −', montoParaMostrar(movimientos[5]).signo, '−'],
  ['Pata vieja que recibió: +', montoParaMostrar(movimientos[6]).signo, '+'],
  ['Pata vieja que recibió: el monto sin el menos', montoParaMostrar(movimientos[6]).monto, 30],
  ['Un gasto sigue con −', montoParaMostrar(movimientos[1]).signo, '−'],
];

let fallas = 0;
for (const [nombre, obtenido, esperado] of casos) {
  if (obtenido === esperado) {
    console.log(`OK   ${nombre} -> ${obtenido}`);
  } else {
    fallas++;
    console.log(`FALLA ${nombre}: esperaba ${esperado}, dio ${obtenido}`);
  }
}

process.exit(fallas === 0 ? 0 : 1);
