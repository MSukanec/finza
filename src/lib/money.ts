import type { TransactionType } from '@/lib/types';
import type { Currency } from './types';

/**
 * Formats a number as a currency string.
 */
export function formatMoney(
  amount: number,
  currency: Currency,
  options?: { showSign?: boolean; compact?: boolean }
): string {
  const { showSign = false, compact = false } = options || {};

  const formatted = new Intl.NumberFormat('es-AR', {
    minimumFractionDigits: compact ? 0 : currency.decimals,
    maximumFractionDigits: currency.decimals,
    ...(compact && Math.abs(amount) >= 1000
      ? { notation: 'compact', compactDisplay: 'short' }
      : {}),
  }).format(Math.abs(amount));

  const sign = amount < 0 ? '-' : amount > 0 && showSign ? '+' : '';

  return `${sign}${currency.symbol}${formatted}`;
}

/**
 * Formats an amount with color class based on sign.
 */
export function getAmountColorClass(amount: number, type?: 'income' | 'expense' | 'transfer'): string {
  if (type === 'transfer') return 'text-transfer';
  if (type === 'income' || amount > 0) return 'text-income';
  if (type === 'expense' || amount < 0) return 'text-expense';
  return 'text-foreground';
}

/**
 * Convert between currencies.
 */
export function convertCurrency(
  amount: number,
  fromRate: number,
  toRate: number
): number {
  if (fromRate === 0) return 0;
  return (amount / fromRate) * toRate;
}

/**
 * Interpreta lo que el usuario escribió como monto.
 *
 * Acepta coma o punto como decimal y tolera separadores de miles, porque acá se
 * escribe indistintamente "1234,56", "1.234,56" o "1234.56". Devuelve null si
 * no hay un número válido: eso permite distinguir "vacío" de "cero", que no son
 * lo mismo al validar.
 *
 * La versión anterior hacía `.replace(',', '.')`, que sólo reemplaza la PRIMERA
 * coma: "1.234,56" quedaba en "1.234.56" y parseFloat devolvía 1.234.
 */
export function parseAmount(value: string): number | null {
  if (typeof value !== 'string') return null;
  let s = value.trim().replace(/\s/g, '').replace(/[^\d.,\-]/g, '');
  if (!s || s === '-') return null;

  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');

  if (lastComma !== -1 && lastDot !== -1) {
    // El decimal es el separador que aparece más a la derecha.
    if (lastComma > lastDot) s = s.replace(/\./g, '').replace(',', '.');
    else s = s.replace(/,/g, '');
  } else if (lastComma !== -1) {
    // Una sola coma: decimal, salvo que separe grupos de 3 ("1,234").
    const parts = s.split(',');
    s = parts.length === 2 && parts[1].length === 3 && parts[0].length <= 3 && parts[0] !== '0'
      ? s.replace(',', '')
      : s.replace(',', '.');
  } else if (lastDot !== -1) {
    // Sólo puntos, que acá suelen ser miles: "1.234.567" es un millón y pico,
    // no 1,234. Con más de un punto no hay duda; con uno solo, tres dígitos
    // después indican miles ("1.234") y cualquier otra cantidad, decimales
    // ("1.5", "1.50").
    const parts = s.split('.');
    const soloMiles =
      parts.length > 2 || (parts.length === 2 && parts[1].length === 3 && parts[0] !== '0');
    if (soloMiles) s = s.replace(/\./g, '');
  }

  const n = parseFloat(s);
  return Number.isFinite(n) ? n : null;
}

/** @deprecated Usar parseAmount, que distingue vacío de cero. */
export function parseMoneyInput(value: string): number {
  return parseAmount(value) ?? 0;
}

// ============================================================ Resultado vs caja

/**
 * Si el movimiento entra en el estado de resultados.
 *
 * Los aportes y los retiros mueven la caja pero NO son resultado: no dicen
 * nada sobre si el negocio generó o consumió plata, sólo sobre quién la puso o
 * se la llevó. Contarlos como ingreso o egreso infla las ventas y falsea el
 * margen: en Samurai, ocho aportes cargados como ingreso inflaban enero un
 * 5,1%.
 *
 * Toda pantalla que sume ingresos, egresos o resultado tiene que filtrar por
 * acá —`check:ui` lo exige—. Las transferencias tampoco son resultado: mueven
 * plata entre billeteras propias.
 *
 * Un ajuste por arqueo tampoco (DB/053, decidido con el usuario el
 * 2026-11-30): corrige lo que la app tenía mal cargado, no es una venta ni un
 * gasto. En noviembre de 2026 los ajustes llevaban el resultado de Samurai de
 * +$7,06M a +$24,95M.
 */
export function afectaResultado(t: { type: TransactionType; reconciliation_id?: string | null }): boolean {
  return (t.type === 'income' || t.type === 'expense') && !esAjusteDeArqueo(t);
}

/** Si el movimiento es el ajuste que asentó un arqueo. Lo marca la base. */
export function esAjusteDeArqueo(t: { reconciliation_id?: string | null }): boolean {
  return !!t.reconciliation_id;
}

/** Si el movimiento es plata de un socio, y no del negocio. */
export function esMovimientoDeSocio(t: { type: TransactionType }): boolean {
  return t.type === 'contribution' || t.type === 'withdrawal';
}

/**
 * Cómo pega el movimiento en el saldo de su billetera.
 *
 * Un aporte suma igual que un ingreso: la plata entró a la caja. Todo lo demás
 * resta. Es la misma regla que usa la base para calcular saldos.
 */
export function signoEnCaja(type: TransactionType): 1 | -1 {
  return type === 'income' || type === 'contribution' ? 1 : -1;
}

/**
 * Cómo se MUESTRA un movimiento en una lista: el signo y el monto a formatear.
 *
 * El signo sigue a la caja: un ingreso o un aporte entra (+), un gasto o un
 * retiro sale (−). Una transferencia no lleva signo: sale de una billetera y
 * entra en otra, y eso se lee en "Origen → Destino" (DB/051).
 *
 * Las de antes de DB/051 son dos filas, y la pata entrante tiene el monto en
 * NEGATIVO (así sube el saldo del destino). Mostradas tal cual, el origen se
 * veía en positivo y el destino en negativo: exactamente al revés de lo que
 * pasó. Se muestran por lo que hicieron: + la que recibió, − la que pagó.
 */
export function montoParaMostrar(t: {
  type: TransactionType;
  amount: number;
  destination_account_id?: string | null;
}): { signo: '+' | '−' | ''; monto: number } {
  if (t.type === 'income' || t.type === 'contribution') return { signo: '+', monto: t.amount };
  if (t.type === 'transfer') {
    if (t.destination_account_id) return { signo: '', monto: Math.abs(t.amount) };
    return { signo: t.amount < 0 ? '+' : '−', monto: Math.abs(t.amount) };
  }
  if (t.type === 'expense' || t.type === 'withdrawal') return { signo: '−', monto: t.amount };
  return { signo: '', monto: t.amount };
}

/**
 * Si un movimiento ofrece "Se paga", la fecha en que la plata sale de verdad.
 *
 * Sólo en un EGRESO y sólo desde una billetera que acepta pagos a fecha
 * (DB/046): cheques, cuenta corriente con un proveedor. Pagar con la caja del
 * mostrador es pagar en el acto. Los ingresos no la usan.
 *
 * Un gasto que YA tiene fecha de pago la sigue ofreciendo aunque su billetera
 * haya dejado de aceptar pagos a fecha: esconderla haría que guardar cualquier
 * otro cambio la borrara sin avisar.
 */
export function ofreceFechaDePago(
  type: TransactionType,
  billetera: { allows_deferred_payment?: boolean } | null | undefined,
  fechaDePagoExistente?: string | null
): boolean {
  if (type !== 'expense') return false;
  return billetera?.allows_deferred_payment === true || !!fechaDePagoExistente;
}
