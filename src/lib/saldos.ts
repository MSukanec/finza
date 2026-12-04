import type { Account, Transaction } from '@/lib/types';
import { signoEnCaja } from '@/lib/money';
import { diaDe, hoy, type Dia } from '@/lib/dias';
import { ordenDeMoneda } from '@/lib/cuentas';

/**
 * El saldo de cada billetera al cierre de un día: saldo inicial más lo que se
 * movió hasta ese día inclusive. Por defecto, hoy.
 *
 * Es DERIVADO, nunca guardado: apenas se agrega un movimiento de forma
 * optimista, el saldo ya queda bien sin pedirle nada al servidor. Es la misma
 * cuenta que `wallet_expected_balance` en la base (DB/053); `check:saldos` y
 * `check:arqueos` prueban las dos.
 *
 * Con `dia` sirve también para el arqueo: cuánto tenía que haber el día que se
 * contó, con lo que está cargado HOY.
 */
export function withBalances(
  accounts: Account[],
  transactions: Pick<Transaction, 'account_id' | 'destination_account_id' | 'amount' | 'type' | 'date' | 'settles_at'>[],
  dia: Dia = hoy()
): Account[] {
  const delta = new Map<string, number>();
  const pendiente = new Map<string, number>();

  for (const tx of transactions) {
    if (!tx.account_id) continue;

    // La caja se mueve cuando se mueve la plata, no cuando ocurre el hecho: un
    // cheque emitido en julio a cobrar en septiembre no toca la billetera hasta
    // septiembre. En Samurai, sumar todo sin mirar la fecha hacía figurar a
    // Santander en −$6.912.451 cuando tenía $7.205.371.
    //
    // Y se compara el DÍA, no la hora (DB/053): lo que se paga hoy cuenta hoy,
    // a cualquier hora.
    if (diaDe(tx.settles_at ?? tx.date) > dia) {
      // Lo que va a salir, en positivo: un pago a fecha suma, un cobro resta.
      const sale = -signoEnCaja(tx.type) * Number(tx.amount);
      pendiente.set(tx.account_id, (pendiente.get(tx.account_id) ?? 0) + sale);
      continue;
    }

    // Ingresos y aportes suman; gastos, retiros, transferencias y cambios
    // restan. Un aporte mueve caja aunque no sea resultado.
    const d = signoEnCaja(tx.type) * Number(tx.amount);
    delta.set(tx.account_id, (delta.get(tx.account_id) ?? 0) + d);

    // Una transferencia es una sola fila (DB/051): resta en el origen —arriba,
    // como cualquier transferencia— y suma acá en el destino.
    if (tx.type === 'transfer' && tx.destination_account_id) {
      const destino = tx.destination_account_id;
      delta.set(destino, (delta.get(destino) ?? 0) + Number(tx.amount));
    }
  }

  const propio = accounts.map((a) => ({
    ...a,
    balance: Number(a.initial_balance ?? 0) + (delta.get(a.id) ?? 0),
    committed: pendiente.get(a.id) ?? 0,
  }));

  // Una billetera que agrupa no tiene movimientos propios: su saldo es la suma
  // de sus subcuentas. Es lo que significa "cuánto efectivo hay" cuando el
  // efectivo está repartido en tres cajas.
  const hijas = new Map<string, typeof propio>();
  for (const a of propio) {
    if (!a.parent_id) continue;
    const g = hijas.get(a.parent_id);
    if (g) g.push(a);
    else hijas.set(a.parent_id, [a]);
  }

  return propio.map((a) => {
    const sub = hijas.get(a.id);
    if (!sub) return a;
    return {
      ...a,
      isGroup: true,
      balance: a.balance + sub.reduce((s, h) => s + h.balance, 0),
      committed: (a.committed ?? 0) + sub.reduce((s, h) => s + (h.committed ?? 0), 0),
    };
  });
}

/** Lo comprometido en una moneda, y en qué mes sale cada parte. */
export interface Comprometido {
  moneda: string;
  /** Positivo: va a salir. Negativo: hay más por cobrar que por pagar. */
  total: number;
  /** Por mes ('YYYY-MM') del día en que se mueve la plata, en orden. */
  porMes: { mes: string; monto: number }[];
}

/**
 * Lo que ya está decidido y todavía no salió de la caja: cheques y pagos a
 * fecha.
 *
 * Es la otra mitad de "la plata que hay". El saldo no descuenta un cheque
 * hasta el día que se cobra, así que una billetera puede mostrar $4M con $8M
 * en cheques en camino (Bancos, en Samurai, el 2026-12-04). Es la misma regla
 * que `withBalances`: lo que se mueve HOY ya está descontado, así que no
 * figura acá.
 *
 * Una sola definición para toda la app. El inicio tenía la suya, a 30 días, y
 * Billeteras habría mostrado otro número para la misma pregunta.
 *
 * Las transferencias no comprometen nada: la plata sigue siendo propia, sólo
 * cambia de billetera. Por moneda y sin convertir, como los saldos.
 */
export function comprometido(
  accounts: Pick<Account, 'id' | 'currency_id'>[],
  transactions: Pick<Transaction, 'account_id' | 'amount' | 'type' | 'date' | 'settles_at'>[],
  dia: Dia = hoy()
): Comprometido[] {
  const monedaDe = new Map(accounts.map((a) => [a.id, a.currency_id]));
  const porMoneda = new Map<string, Map<string, number>>();

  for (const tx of transactions) {
    if (tx.type === 'transfer' || !tx.account_id) continue;
    const moneda = monedaDe.get(tx.account_id);
    if (!moneda) continue;
    const cuando = diaDe(tx.settles_at ?? tx.date);
    if (cuando <= dia) continue;

    const sale = -signoEnCaja(tx.type) * Number(tx.amount);
    const meses = porMoneda.get(moneda) ?? new Map<string, number>();
    const mes = cuando.slice(0, 7);
    meses.set(mes, (meses.get(mes) ?? 0) + sale);
    porMoneda.set(moneda, meses);
  }

  return [...porMoneda.entries()]
    .sort(([a], [b]) => ordenDeMoneda(a, b))
    .map(([moneda, meses]) => {
      const porMes = [...meses.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([mes, monto]) => ({ mes, monto }))
        .filter((m) => Math.abs(m.monto) >= 0.005);
      return { moneda, total: porMes.reduce((s, m) => s + m.monto, 0), porMes };
    })
    .filter((c) => c.porMes.length > 0);
}

/** El saldo de UNA billetera al cierre de un día. */
export function saldoAlDia(
  walletId: string,
  accounts: Account[],
  transactions: Parameters<typeof withBalances>[1],
  dia: Dia
): number | null {
  return withBalances(accounts, transactions, dia).find((a) => a.id === walletId)?.balance ?? null;
}
