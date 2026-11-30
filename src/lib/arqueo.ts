import type { Account, Reconciliation, Transaction } from '@/lib/types';
import { saldoAlDia } from '@/lib/saldos';
import { diaDe, diasEntre, hoy, mostrarDia, type Dia } from '@/lib/dias';

/**
 * Las reglas del arqueo que la pantalla necesita sin esperar a la base.
 *
 * La base es la que decide (DB/053): el esperado al contar, la diferencia al
 * resolver y el ajuste los calcula ella. Esto es lo mismo con lo que tiene el
 * navegador, para la fila de la billetera y el aviso del inicio. Si alguna vez
 * dan distinto, la app recarga (`esperadoAlContar`).
 */

const CENTAVO = 0.01;

/**
 * Un ajuste por arqueo no se edita ni se borra (DB/054): si se pudiera, un
 * ajuste se convertía en un gasto de cualquier monto fuera del resultado, y el
 * arqueo seguía diciendo "ajustado". Se corrige como un asiento: con otro.
 */
export const AJUSTE_NO_SE_EDITA =
  'Es un ajuste por arqueo: no se edita ni se borra. Si estaba mal, volvé a contar la billetera y ajustá de nuevo.';

export const cuadra = (diferencia: number) => Math.abs(diferencia) < CENTAVO;

/** El arqueo abierto de una billetera. La base admite uno solo. */
export const pendienteDe = (arqueos: Reconciliation[], walletId: string) =>
  arqueos.find((r) => r.wallet_id === walletId && r.status === 'pending') ?? null;

/**
 * Si un conteo todavía dice algo sobre el saldo de HOY.
 *
 * Al fusionar dos billeteras, vaciar el espacio o restaurarlo, el saldo pasa a
 * ser otro y lo contado antes deja de verificarlo (`arqueos_validos_desde`,
 * DB/054). Sin esto, la billetera que recibió a otra seguía diciendo
 * "Arqueado hace 3 días" de un número que ya no es el suyo.
 */
export const sigueValiendo = (r: Pick<Reconciliation, 'counted_at'>, validosDesde?: string | null) =>
  !validosDesde || +new Date(r.counted_at) >= +new Date(validosDesde);

/** El último conteo de una billetera que todavía vale, cualquiera sea su estado. */
export function ultimoDe(
  arqueos: Reconciliation[],
  walletId: string,
  validosDesde?: string | null
): Reconciliation | null {
  let ultimo: Reconciliation | null = null;
  for (const r of arqueos) {
    if (r.wallet_id !== walletId || !sigueValiendo(r, validosDesde)) continue;
    if (!ultimo || +new Date(r.counted_at) > +new Date(ultimo.counted_at)) ultimo = r;
  }
  return ultimo;
}

/**
 * Cuánto no cuadra HOY un conteo: lo contado contra lo que la app tiene para
 * ese día con lo cargado ahora. No la foto: si después de contar se cargó lo
 * que faltaba, la diferencia se achica sola.
 */
export function diferenciaVigente(
  rec: Pick<Reconciliation, 'wallet_id' | 'counted_at' | 'counted_amount'>,
  accounts: Account[],
  transactions: Transaction[]
): { esperado: number; diferencia: number } | null {
  const esperado = saldoAlDia(rec.wallet_id, accounts, transactions, diaDe(rec.counted_at));
  if (esperado === null) return null;
  return { esperado, diferencia: rec.counted_amount - esperado };
}

/** "Sobran $X" / "Faltan $X", con el monto ya formateado por quien llama. */
export const sobranOFaltan = (diferencia: number) => (diferencia > 0 ? 'Sobran' : 'Faltan');

/**
 * Lo que dice la fila de una billetera debajo del saldo.
 *
 * Antes decía "Arqueado hoy" aunque el conteo no hubiera cuadrado y se
 * hubiera dejado constancia: el número de arriba se leía como verificado.
 */
export function estadoDeLaBilletera(
  arqueos: Reconciliation[],
  cuenta: Pick<Account, 'id' | 'arqueos_validos_desde'>,
  dia: Dia = hoy()
): { texto: string; verificado: boolean } {
  const ultimo = ultimoDe(arqueos, cuenta.id, cuenta.arqueos_validos_desde);
  if (!ultimo) return { texto: 'Sin arquear', verificado: false };

  const n = diasEntre(diaDe(ultimo.counted_at), dia);
  const cuando = n <= 0 ? 'hoy' : n === 1 ? 'ayer' : `hace ${n} días`;

  // Verificado: lo que muestra la app coincidió con lo contado, de entrada o
  // después de cargar lo que faltaba o de ajustar.
  const verificado =
    ultimo.status === 'matched' || ultimo.resolution === 'adjusted' || ultimo.resolution === 'corrected';
  if (verificado) return { texto: `Arqueado ${cuando}`, verificado: true };
  if (ultimo.status === 'pending') return { texto: 'Según la app', verificado: false };
  return { texto: `Arqueado ${cuando} · no cuadró`, verificado: false };
}

// ============================================================ pistas

export interface Pista {
  /** Para ordenar y para el ícono. */
  tipo: 'despues-de-contar' | 'fecha-de-pago' | 'mismo-monto' | 'otra-billetera' | 'desde-el-ultimo' | 'general';
  texto: string;
  /** El movimiento al que apunta, para abrirlo desde la pista. */
  movimiento?: Transaction;
}

const VENTANA_FECHA_DE_PAGO = 7;
const VENTANA_MISMO_MONTO = 60;

/** Cómo pesa un movimiento en el saldo de ESTA billetera (+ entra, − sale). */
function efectoEn(t: Transaction, walletId: string): number {
  if (t.type === 'transfer' && t.destination_account_id === walletId) {
    // De una billetera a sí misma (DB/051 la permite): resta y suma lo mismo.
    return t.account_id === walletId ? 0 : Number(t.amount);
  }
  if (t.account_id !== walletId) return 0;
  return (t.type === 'income' || t.type === 'contribution' ? 1 : -1) * Number(t.amount);
}

const tocaLaBilletera = (t: Transaction, walletId: string) =>
  t.account_id === walletId || t.destination_account_id === walletId;

/**
 * Lo que se cargó DESPUÉS de contar, con fecha del día del conteo.
 *
 * El conteo se compara contra todo lo de ese día (DB/053), pero la app no
 * sabe si esos movimientos pasaron antes o después de que se contó: la caja
 * contada a las 14:00 y las ventas de la tarde cargadas a la noche. Si
 * pasaron después, NO son diferencia, y ajustar las borraría del saldo. La
 * pantalla lo dice antes de dejar ajustar. Lo encontró la revisión de DB/054.
 */
export function cargadosDespuesDeContar(
  rec: Pick<Reconciliation, 'wallet_id' | 'counted_at'>,
  transactions: Transaction[]
): { movimientos: Transaction[]; neto: number } {
  const dia = diaDe(rec.counted_at);
  const cuando = +new Date(rec.counted_at);
  const movimientos = transactions.filter(
    (t) =>
      tocaLaBilletera(t, rec.wallet_id) &&
      !!t.created_at &&
      +new Date(t.created_at) > cuando &&
      diaDe(t.settles_at ?? t.date) === dia
  );
  return { movimientos, neto: movimientos.reduce((s, t) => s + efectoEn(t, rec.wallet_id), 0) };
}

/**
 * Por dónde buscar una diferencia, de lo más probable a lo más general.
 *
 * La primera es la que faltó el 2026-11-20: Bancos tenía pagos con "Se paga
 * 20/11" que la app ya descontaba y el banco todavía no había debitado. Ariel
 * contó siete veces la misma plata y la pantalla sólo buscaba un movimiento
 * por el mismo monto exacto. Con pagos a fecha, la mayoría de las diferencias
 * son de calendario, no de plata perdida, y se arreglan cambiando la fecha de
 * pago, no con un ajuste.
 */
export function pistasDeArqueo(args: {
  rec: Pick<Reconciliation, 'id' | 'wallet_id' | 'counted_at'>;
  diferencia: number;
  transactions: Transaction[];
  arqueos: Reconciliation[];
  /** Desde cuándo vale un conteo de esta billetera (DB/054). */
  validosDesde?: string | null;
  nombreDeBilletera: (id: string) => string;
  formatear: (monto: number) => string;
}): Pista[] {
  const { rec, diferencia, transactions, arqueos, validosDesde, nombreDeBilletera, formatear } = args;
  if (cuadra(diferencia)) return [];

  const dia = diaDe(rec.counted_at);
  const abs = Math.abs(diferencia);
  const w = rec.wallet_id;
  const pistas: Pista[] = [];
  const usados = new Set<string>();
  const nombre = (t: Transaction) => `«${t.description?.trim() || 'Sin descripción'}»`;
  const igual = (a: number, b: number) => Math.abs(a - b) < CENTAVO;

  // 0. Lo cargado después de contar con fecha de ese día: primero, porque si
  //    pasó después de contar no hay nada que buscar ni que ajustar.
  const despues = cargadosDespuesDeContar(rec, transactions);
  if (despues.movimientos.length > 0) {
    const n = despues.movimientos.length;
    const neto = despues.neto;
    pistas.push({
      tipo: 'despues-de-contar',
      texto:
        `Después de contar se ${n === 1 ? 'cargó un movimiento' : `cargaron ${n} movimientos`} con fecha del ${mostrarDia(dia)}` +
        (cuadra(neto) ? '' : ` (${neto > 0 ? '+' : '−'}${formatear(Math.abs(neto))} en esta billetera)`) +
        `. La app ${n === 1 ? 'lo cuenta' : 'los cuenta'} porque ${n === 1 ? 'es' : 'son'} de ese día. Si ${n === 1 ? 'pasó' : 'pasaron'} después de que se contó, la diferencia viene de ahí: no ajustes, volvé a contar.`,
      movimiento: n === 1 ? despues.movimientos[0] : undefined,
    });
    for (const t of despues.movimientos) usados.add(t.id);
  }

  // 1. Pagos a fecha alrededor del día del conteo, en la dirección que
  //    explicaría la diferencia:
  //    - sobra plata: algo que la app ya descontó y todavía no salió
  //      (o un cobro que la app espera más adelante y ya entró);
  //    - falta plata: algo que la app descuenta más adelante y ya salió.
  const aFecha = transactions
    .filter((t) => t.settles_at && tocaLaBilletera(t, w) && !usados.has(t.id))
    .map((t) => ({ t, diaPago: diaDe(t.settles_at!), efecto: efectoEn(t, w) }))
    .filter(({ diaPago, efecto }) => {
      if (efecto === 0) return false;
      if (Math.abs(diasEntre(dia, diaPago)) > VENTANA_FECHA_DE_PAGO) return false;
      const yaContado = diaPago <= dia;
      // Si ya está contado y "deshacerlo" explica la diferencia: el efecto
      // tiene el signo contrario a ella. Si todavía no, el mismo signo.
      return yaContado ? Math.sign(efecto) === -Math.sign(diferencia) : Math.sign(efecto) === Math.sign(diferencia);
    })
    .sort((a, b) => {
      // Primero el que más se parece a la diferencia; después el más cercano.
      const pa = Math.abs(Math.abs(a.efecto) - abs) / abs;
      const pb = Math.abs(Math.abs(b.efecto) - abs) / abs;
      if (Math.abs(pa - pb) > 0.001) return pa - pb;
      return Math.abs(diasEntre(dia, a.diaPago)) - Math.abs(diasEntre(dia, b.diaPago));
    })
    .slice(0, 3);

  for (const { t, diaPago, efecto } of aFecha) {
    const monto = Math.abs(efecto);
    const yaContado = diaPago <= dia;
    const sale = efecto < 0;
    const resto = abs - monto;
    const parecido = igual(monto, abs)
      ? ' Es exactamente la diferencia.'
      : Math.abs(resto) / abs < 0.02
        ? ` La diferencia es este monto ${resto > 0 ? 'más' : 'menos'} ${formatear(Math.abs(resto))}.`
        : '';
    const texto = yaContado
      ? `${nombre(t)} ${formatear(monto)} · se ${sale ? 'paga' : 'cobra'} el ${mostrarDia(diaPago)}. La app ya lo cuenta: si todavía no ${sale ? 'se debitó' : 'se acreditó'}, corregí la fecha y la diferencia se va.${parecido}`
      : `${nombre(t)} ${formatear(monto)} · se ${sale ? 'paga' : 'cobra'} el ${mostrarDia(diaPago)}. La app recién lo cuenta ese día: si ya ${sale ? 'se debitó' : 'se acreditó'}, adelantá la fecha.${parecido}`;
    pistas.push({ tipo: 'fecha-de-pago', texto, movimiento: t });
    usados.add(t.id);
  }

  // 2. Un movimiento de esta billetera por el mismo monto: duplicado, signo
  //    cambiado o tipo equivocado.
  const mismo = transactions
    // Por el efecto en ESTA billetera, no por el monto: una transferencia de la
    // billetera a sí misma tiene monto y no mueve plata.
    .filter((t) => !usados.has(t.id) && igual(Math.abs(efectoEn(t, w)), abs))
    .filter((t) => {
      const d = diasEntre(diaDe(t.date), dia);
      return d >= 0 && d <= VENTANA_MISMO_MONTO;
    })
    .sort((a, b) => +new Date(b.date) - +new Date(a.date))[0];
  if (mismo) {
    pistas.push({
      tipo: 'mismo-monto',
      texto: `La diferencia es exactamente ${nombre(mismo)} del ${mostrarDia(diaDe(mismo.date))}: fijate si quedó cargado dos veces, con el tipo equivocado o en la billetera equivocada.`,
      movimiento: mismo,
    });
    usados.add(mismo.id);
  }

  // 3. El mismo monto cargado en OTRA billetera, cerca del día del conteo.
  const enOtra = transactions
    .filter((t) => !usados.has(t.id) && !tocaLaBilletera(t, w) && t.type !== 'transfer')
    .filter((t) => igual(Number(t.amount), abs) && Math.abs(diasEntre(diaDe(t.date), dia)) <= VENTANA_FECHA_DE_PAGO)[0];
  if (enOtra) {
    pistas.push({
      tipo: 'otra-billetera',
      texto: `${nombre(enOtra)} del ${mostrarDia(diaDe(enOtra.date))}, por el mismo monto, está cargado en ${nombreDeBilletera(enOtra.account_id)}: ¿no era de esta billetera?`,
      movimiento: enOtra,
    });
  }

  // 4. Desde el último conteo que dejó la app igual a la realidad: la
  //    diferencia está en lo que se cargó después, y no antes.
  const anteriorBueno = arqueos
    .filter((r) => r.wallet_id === w && r.id !== rec.id && +new Date(r.counted_at) < +new Date(rec.counted_at))
    // Un conteo de antes de una fusión o un vaciado no dice nada del saldo de ahora.
    .filter((r) => sigueValiendo(r, validosDesde))
    .filter((r) => r.status === 'matched' || r.resolution === 'adjusted' || r.resolution === 'corrected')
    .sort((a, b) => +new Date(b.counted_at) - +new Date(a.counted_at))[0];
  if (anteriorBueno) {
    const desde = diaDe(anteriorBueno.counted_at);
    const entre = transactions.filter((t) => {
      if (!tocaLaBilletera(t, w)) return false;
      const d = diaDe(t.settles_at ?? t.date);
      return d > desde && d <= dia;
    }).length;
    pistas.push({
      tipo: 'desde-el-ultimo',
      texto:
        entre === 0
          ? `El ${mostrarDia(desde)} cuadró y desde entonces no se movió nada en esta billetera: falta cargar algo de estos días.`
          : `El ${mostrarDia(desde)} cuadró. Desde entonces hay ${entre} ${entre === 1 ? 'movimiento' : 'movimientos'} en esta billetera: la diferencia está ahí o en algo que falta cargar.`,
    });
  } else {
    pistas.push({
      tipo: 'desde-el-ultimo',
      texto: 'Esta billetera nunca cuadró: la diferencia puede venir de cualquier momento desde que se creó.',
    });
  }

  // 5. Lo general, al final.
  pistas.push({
    tipo: 'general',
    texto:
      diferencia > 0
        ? 'Si no es nada de lo anterior: puede faltar cargar un ingreso, o hay un gasto cargado de más o en esta billetera por error.'
        : 'Si no es nada de lo anterior: lo más común es un gasto que se pagó y no se cargó, o una comisión o un impuesto del banco.',
  });

  return pistas;
}
