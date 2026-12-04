import type { Account, Transaction } from '@/lib/types';
import { afectaResultado, esAjusteDeArqueo, signoEnCaja } from '@/lib/money';
import { diaDe, sumarDias, type Dia } from '@/lib/dias';
import { withBalances } from '@/lib/saldos';
import { raices } from '@/lib/cuentas';

/**
 * De la ganancia a la caja.
 *
 * "Resultado" y "plata disponible" son dos preguntas distintas y la app las
 * mostraba sin decir cómo se relacionan. El 2026-12-04 un socio de Samurai
 * vio un resultado de $8,9M con $4,3M en las billeteras y preguntó, con
 * razón, de dónde salía la diferencia. Esto la contesta línea por línea:
 *
 *     plata al empezar
 *   + resultado del período                (ingresos − egresos, como el indicador)
 *   + gastos del período que se pagan después    (cheques, pagos a fecha)
 *   − pagos en el período de gastos anteriores
 *   ± pagos adelantados
 *   ± diferencias de arqueo                (no son resultado, sí mueven caja)
 *   + aportes − retiros de socios          (tampoco son resultado)
 *   ± transferencias con billeteras de afuera del filtro
 *   = plata al cierre                      (el saldo de las billeteras)
 *
 * Cierra EXACTO por construcción: cada movimiento cae en una sola línea, y la
 * suma de las líneas es lo que se movió la caja entre el inicio y el cierre.
 * Si alguna vez no cierra —un movimiento en una moneda distinta de su
 * billetera, una billetera borrada a medias—, la diferencia va a la línea
 * `otros` y se ve, en vez de esconderse en algún renglón.
 *
 * El inicio y el cierre salen de `withBalances`, la misma cuenta de la
 * pantalla de Billeteras y de la base (DB/053): el número de abajo es el que
 * la persona ya conoce. `check:ui` prueba cada línea y `check:arqueos` que
 * cierre con los datos reales.
 */

export type ClaveDelPuente =
  | 'resultado'
  | 'gastos-despues'
  | 'cobros-despues'
  | 'gastos-de-antes'
  | 'cobros-de-antes'
  | 'adelantos'
  | 'ajustes'
  | 'aportes'
  | 'retiros'
  | 'transferencias'
  | 'otros';

/** El orden en que se leen. */
const ORDEN: ClaveDelPuente[] = [
  'resultado',
  'gastos-despues',
  'cobros-despues',
  'gastos-de-antes',
  'cobros-de-antes',
  'adelantos',
  'ajustes',
  'aportes',
  'retiros',
  'transferencias',
  'otros',
];

type Mov = Pick<
  Transaction,
  'account_id' | 'destination_account_id' | 'amount' | 'type' | 'date' | 'settles_at' | 'reconciliation_id'
>;

export interface Puente {
  /** Primer día del período. */
  desde: Dia;
  /** Último día del período. */
  hasta: Dia;
  /**
   * Hasta qué día se cuenta la caja: el último del período o, si el período
   * sigue abierto, hoy. La plata de mañana todavía no está.
   */
  corte: Dia;
  /** La plata al cierre del día anterior a `desde`. */
  inicio: number;
  /** La plata al cierre de `corte`: el saldo de las billeteras ese día. */
  cierre: number;
  /** `resultado` siempre; el resto, sólo si no es cero. */
  filas: { clave: ClaveDelPuente; monto: number }[];
  /** De `gastos-despues`: en qué mes sale esa plata ('YYYY-MM'). */
  pendientesPorMes: { mes: string; monto: number }[];
}

const CERO = 0.005;

export function puenteDeCaja({
  cuentas,
  movimientos,
  alcance,
  desde,
  hasta,
  hoy,
  enPeriodo,
}: {
  cuentas: Account[];
  movimientos: Mov[];
  /** 'all', o el id de una billetera. Una que agrupa incluye a sus subcuentas. */
  alcance: string;
  desde: Dia;
  hasta: Dia;
  hoy: Dia;
  /**
   * Si el HECHO cae en el período. Reportes pasa el mismo filtro con el que
   * calcula su indicador, así la línea "Resultado" es ese mismo número. Por
   * defecto, la fecha del movimiento entre `desde` y `hasta`.
   */
  enPeriodo?: (t: Mov) => boolean;
}): Puente | null {
  // Un período que todavía no empezó no tiene caja que explicar.
  if (desde > hoy || hasta < desde) return null;
  const corte = hasta < hoy ? hasta : hoy;

  // Las raíces del alcance y sus subcuentas: exactamente lo que suma el saldo
  // de esas raíces en `withBalances` (una agrupadora es ella más sus hijas).
  const deRaiz = alcance === 'all' ? raices(cuentas) : cuentas.filter((a) => a.id === alcance);
  if (deRaiz.length === 0) return null;
  const idsRaiz = new Set(deRaiz.map((a) => a.id));
  const ids = new Set([
    ...idsRaiz,
    ...cuentas.filter((a) => a.parent_id && idsRaiz.has(a.parent_id)).map((a) => a.id),
  ]);

  const saldo = (dia: Dia) =>
    withBalances(cuentas, movimientos, dia)
      .filter((a) => idsRaiz.has(a.id))
      .reduce((s, a) => s + a.balance, 0);

  // Cuánto mueve un movimiento la plata del alcance. Una transferencia entre
  // dos billeteras del alcance da cero: no entró ni salió nada.
  const efecto = (t: Mov) => {
    if (!t.account_id) return 0;
    let e = ids.has(t.account_id) ? signoEnCaja(t.type) * Number(t.amount) : 0;
    if (t.type === 'transfer' && t.destination_account_id && ids.has(t.destination_account_id)) {
      e += Number(t.amount);
    }
    return e;
  };

  const delPeriodo =
    enPeriodo ??
    ((t: Mov) => {
      const d = diaDe(t.date);
      return d >= desde && d <= hasta;
    });

  const sumas = new Map<ClaveDelPuente, number>();
  const sumar = (k: ClaveDelPuente, v: number) => sumas.set(k, (sumas.get(k) ?? 0) + v);
  const pendientes = new Map<string, number>();

  for (const t of movimientos) {
    const e = efecto(t);
    if (e === 0) continue;

    const caja = diaDe(t.settles_at ?? t.date);
    const moviCaja = caja >= desde && caja <= corte;

    if (afectaResultado(t)) {
      const gasto = t.type === 'expense';
      if (delPeriodo(t)) {
        sumar('resultado', e);
        if (moviCaja) continue;
        if (caja > corte) {
          // Ya contó como gasto (o ingreso), pero la plata se mueve después.
          sumar(gasto ? 'gastos-despues' : 'cobros-despues', -e);
          if (gasto) pendientes.set(caja.slice(0, 7), (pendientes.get(caja.slice(0, 7)) ?? 0) - e);
        } else {
          // Se pagó antes de que empezara el período: ya estaba descontado del inicio.
          sumar('adelantos', -e);
        }
      } else if (moviCaja) {
        if (diaDe(t.date) < desde) sumar(gasto ? 'gastos-de-antes' : 'cobros-de-antes', e);
        else sumar('adelantos', e);
      }
      continue;
    }

    if (!moviCaja) continue;
    if (esAjusteDeArqueo(t)) sumar('ajustes', e);
    else if (t.type === 'contribution') sumar('aportes', e);
    else if (t.type === 'withdrawal') sumar('retiros', e);
    else sumar('transferencias', e);
  }

  const inicio = saldo(sumarDias(desde, -1));
  const cierre = saldo(corte);
  const explicado = inicio + [...sumas.values()].reduce((s, v) => s + v, 0);
  if (Math.abs(cierre - explicado) >= CERO) sumar('otros', cierre - explicado);

  return {
    desde,
    hasta,
    corte,
    inicio,
    cierre,
    filas: ORDEN.filter((k) => k === 'resultado' || Math.abs(sumas.get(k) ?? 0) >= CERO).map((clave) => ({
      clave,
      monto: sumas.get(clave) ?? 0,
    })),
    pendientesPorMes: [...pendientes.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([mes, monto]) => ({ mes, monto })),
  };
}
