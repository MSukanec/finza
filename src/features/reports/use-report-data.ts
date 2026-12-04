'use client';

import { useMemo } from 'react';
import { useFinanceStore } from '@/stores/finance-store';
import { EXCHANGE_RATES } from '@/lib/mock-data';
import { parseLocalDate } from '@/lib/utils';
import { afectaResultado } from '@/lib/money';
import { hoy, sumarDias, type Dia } from '@/lib/dias';
import { puenteDeCaja, type Puente } from '@/lib/puente';
import type { Transaction } from '@/lib/types';

export type Grain = 'day' | 'week' | 'month' | 'quarter' | 'year';
/** `both`: ingresos y egresos lado a lado, que es lo primero que se quiere ver. */
export type Metric = 'both' | 'income' | 'expense' | 'net';

export interface ReportFilters {
  grain: Grain;
  metric: Metric;
  /** null = sin límite por ese lado */
  from: Date | null;
  to: Date | null;
  walletId: string | 'all';
  groupId: string | 'all';
}

export const GRAINS: { id: Grain; label: string; per: string; avgWindow: number }[] = [
  { id: 'day', label: 'Día', per: 'por día', avgWindow: 7 },
  { id: 'week', label: 'Semana', per: 'por semana', avgWindow: 4 },
  { id: 'month', label: 'Mes', per: 'por mes', avgWindow: 3 },
  { id: 'quarter', label: 'Trimestre', per: 'por trimestre', avgWindow: 2 },
  { id: 'year', label: 'Año', per: 'por año', avgWindow: 1 },
];

export const METRICS: { id: Metric; label: string }[] = [
  { id: 'both', label: 'Ingresos y egresos' },
  { id: 'income', label: 'Ingresos' },
  { id: 'expense', label: 'Egresos' },
  { id: 'net', label: 'Neto' },
];

const MES = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];

export function bucketStart(d: Date, grain: Grain): Date {
  switch (grain) {
    case 'day':
      return new Date(d.getFullYear(), d.getMonth(), d.getDate());
    case 'week': {
      const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
      x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); // semana ISO: lunes
      return x;
    }
    case 'month':
      return new Date(d.getFullYear(), d.getMonth(), 1);
    case 'quarter':
      return new Date(d.getFullYear(), Math.floor(d.getMonth() / 3) * 3, 1);
    case 'year':
      return new Date(d.getFullYear(), 0, 1);
  }
}

function nextBucket(d: Date, grain: Grain): Date {
  const x = new Date(d);
  if (grain === 'day') x.setDate(x.getDate() + 1);
  else if (grain === 'week') x.setDate(x.getDate() + 7);
  else if (grain === 'month') x.setMonth(x.getMonth() + 1);
  else if (grain === 'quarter') x.setMonth(x.getMonth() + 3);
  else x.setFullYear(x.getFullYear() + 1);
  return x;
}

export function bucketLabel(d: Date, grain: Grain): string {
  switch (grain) {
    case 'day':
    case 'week':
      return `${d.getDate()} ${MES[d.getMonth()]}`;
    case 'month':
      return `${MES[d.getMonth()]} ${String(d.getFullYear()).slice(2)}`;
    case 'quarter':
      return `T${Math.floor(d.getMonth() / 3) + 1} ${String(d.getFullYear()).slice(2)}`;
    case 'year':
      return String(d.getFullYear());
  }
}

export const fullDate = (d: Date) =>
  d.toLocaleDateString('es-AR', { day: 'numeric', month: 'long', year: 'numeric' });

export interface Bucket {
  date: Date;
  label: string;
  income: number;
  expense: number;
  net: number;
  /**
   * El mismo neto pero fechado por cuándo se movió la plata, no por cuándo
   * ocurrió el hecho. Comparado contra `net` muestra el desfase: un mes puede
   * cerrar en positivo y la caja recién verlo dos meses después.
   */
  cash: number;
  /** El valor de la métrica elegida, para los gráficos de una serie. */
  value: number;
  avg: number | null;
  cumulative: number;
}

export interface Slice {
  key: string;
  name: string;
  value: number;
}

/**
 * De la ganancia a la caja, o por qué no se puede mostrar.
 *
 * Con un grupo elegido no hay caja contra la cual comparar (la plata no se
 * separa por grupo de gastos), y con billeteras en varias monedas habría que
 * convertir con cotizaciones que la app no tiene. En los dos casos se dice
 * por qué, en vez de mostrar un número inventado.
 */
export type PuenteDelReporte =
  | ({ estado: 'listo' } & Puente)
  | { estado: 'con-grupo' }
  | { estado: 'varias-monedas'; monedas: string[] }
  | { estado: 'sin-datos' };

/** 'YYYY-MM-DD' de una fecha local: los cubos y los filtros son fechas locales. */
const diaLocal = (d: Date): Dia =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/**
 * Todo lo que la página de Reportes necesita, derivado de un único juego de
 * filtros. Cada gráfico consume una parte de esto, así que todos muestran
 * siempre el mismo recorte.
 *
 * `window` es el lapso elegido con la barra de abajo de Evolución, en índices
 * de período. Manda en TODA la hoja: los indicadores, cada gráfico y los
 * rankings. Antes sólo cambiaba Evolución y el resto seguía mostrando el rango
 * entero, así que la página decía dos cosas distintas a la vez.
 */
export function useReportData(filters: ReportFilters, window: [number, number] | null = null) {
  const transactions = useFinanceStore((s) => s.transactions);
  const categories = useFinanceStore((s) => s.categories);
  const accounts = useFinanceStore((s) => s.accounts);
  const currencies = useFinanceStore((s) => s.currencies);
  const primaryCurrencyId = useFinanceStore((s) => s.primaryCurrencyId);

  return useMemo(() => {
    // ---- alcance ----
    // Una billetera que agrupa no tiene movimientos propios: elegir "Efectivo"
    // en el filtro dejaba el reporte vacío. Ahora incluye a sus cajas, igual
    // que su saldo.
    const enAlcance =
      filters.walletId === 'all'
        ? null
        : new Set([filters.walletId, ...accounts.filter((a) => a.parent_id === filters.walletId).map((a) => a.id)]);
    const cuentasDelAlcance = enAlcance ? accounts.filter((a) => enAlcance.has(a.id)) : accounts;

    // Con una sola moneda no se convierte nada: se muestra en esa moneda. Las
    // cotizaciones de `mock-data` son de prueba, y elegir una billetera en
    // dólares mostraba sus gastos pasados a pesos a $1.150. Con varias monedas
    // (todas las billeteras de un espacio mixto) se sigue convirtiendo como
    // antes, hasta que haya cotizaciones reales.
    const monedas = [...new Set(cuentasDelAlcance.map((a) => a.currency_id))];
    const unica = monedas.length === 1 ? monedas[0] : null;
    const currency =
      (unica && currencies.find((c) => c.id === unica)) ||
      currencies.find((c) => c.id === primaryCurrencyId) ||
      currencies[0];

    const toPrimary = (amount: number, currencyId: string) => {
      if (unica) return amount;
      const rate = EXCHANGE_RATES[currencyId] || 1;
      const primaryRate = EXCHANGE_RATES[primaryCurrencyId] || 1;
      return (amount * rate) / primaryRate;
    };

    const categoryById = new Map(categories.map((c) => [c.id, c]));

    // ---- filtrado ----
    const enRango = (t: Transaction) => {
      const d = parseLocalDate(t.date);
      if (filters.from && d < filters.from) return false;
      if (filters.to && d > filters.to) return false;
      return true;
    };
    const filtered = transactions.filter((t: Transaction) => {
      // Sin aportes, retiros, transferencias ni ajustes por arqueo: no son resultado.
      if (!afectaResultado(t)) return false;
      if (!enRango(t)) return false;
      if (enAlcance && !enAlcance.has(t.account_id)) return false;
      if (filters.groupId !== 'all') {
        const cat = t.category_id ? categoryById.get(t.category_id) : undefined;
        if (cat?.group_id !== filters.groupId) return false;
      }
      return true;
    });

    // ---- serie temporal ----
    const raw = new Map<number, { income: number; expense: number }>();
    // Los mismos movimientos, fechados por cuándo se movió la plata. Es la
    // otra mitad de la historia: `raw` dice si el negocio funcionó, `caja` dice
    // cuándo se sintió en el banco.
    const caja = new Map<number, number>();

    for (const t of filtered) {
      const v = toPrimary(t.amount, t.currency_id);

      const key = bucketStart(parseLocalDate(t.date), filters.grain).getTime();
      const b = raw.get(key) ?? { income: 0, expense: 0 };
      if (t.type === 'income') b.income += v;
      else b.expense += v;
      raw.set(key, b);

      const kCaja = bucketStart(parseLocalDate(t.settles_at ?? t.date), filters.grain).getTime();
      caja.set(kCaja, (caja.get(kCaja) ?? 0) + (t.type === 'income' ? v : -v));
    }

    // El eje tiene que llegar hasta el último movimiento de plata, no hasta el
    // último hecho: si no, los cheques que vencen más adelante que la última
    // compra quedarían fuera del gráfico.
    const keys = [...new Set([...raw.keys(), ...caja.keys()])].sort((a, b) => a - b);
    const buckets: Bucket[] = [];

    if (keys.length) {
      // Los períodos vacíos ocupan su lugar: si no, el eje comprime el tiempo
      // y la curva de promedio miente sobre la pendiente.
      let cursor = new Date(keys[0]);
      const end = new Date(keys[keys.length - 1]);
      let running = 0;
      while (cursor <= end) {
        const b = raw.get(cursor.getTime()) ?? { income: 0, expense: 0 };
        const net = b.income - b.expense;
        running += net;
        buckets.push({
          date: new Date(cursor),
          label: bucketLabel(cursor, filters.grain),
          income: b.income,
          expense: b.expense,
          net,
          cash: caja.get(cursor.getTime()) ?? 0,
          // Con "ingresos y egresos" no hay una sola serie: el promedio, si se
          // pidiera, sería el del resultado.
          value: filters.metric === 'income' ? b.income : filters.metric === 'expense' ? b.expense : net,
          avg: null,
          cumulative: running,
        });
        cursor = nextBucket(cursor, filters.grain);
      }

      // Promedio móvil centrado: muestra la tendencia en cada punto en vez de
      // arrastrar el pasado.
      const w = GRAINS.find((g) => g.id === filters.grain)!.avgWindow;
      if (w > 1) {
        const half = Math.floor(w / 2);
        for (let i = 0; i < buckets.length; i++) {
          const from = Math.max(0, i - half);
          const to = Math.min(buckets.length - 1, i + half);
          let sum = 0;
          for (let j = from; j <= to; j++) sum += buckets[j].value;
          buckets[i].avg = sum / (to - from + 1);
        }
      }
    }

    // ---- el lapso elegido ----
    // Se acota acá y no en el gráfico: al cambiar un filtro el array nuevo
    // puede ser más corto que la ventana guardada.
    const maxIndex = Math.max(0, buckets.length - 1);
    const start = Math.min(Math.max(0, window?.[0] ?? 0), maxIndex);
    const end = Math.min(Math.max(start, window?.[1] ?? maxIndex), maxIndex);
    const desde = buckets[start]?.date ?? null;
    const hasta = buckets[end] ? nextBucket(buckets[end].date, filters.grain) : null;
    const enLapso = (t: Transaction) => {
      if (!desde || !hasta) return true;
      const k = bucketStart(parseLocalDate(t.date), filters.grain);
      return k >= desde && k < hasta;
    };

    // El acumulado arranca en cero en el primer período del lapso: es "cuánto
    // se juntó en este lapso", no arrastra lo de antes.
    let acumulado = 0;
    const visible: Bucket[] = buckets.slice(start, end + 1).map((b) => {
      acumulado += b.net;
      return { ...b, cumulative: acumulado };
    });

    const enVentana = filtered.filter(enLapso);

    // ---- cortes por dimensión (siempre sobre egresos: presupuestar ingresos
    //      por categoría no dice nada) ----
    const expenses = enVentana.filter((t) => t.type === 'expense');

    const sumBy = (getKey: (t: Transaction) => { key: string; name: string } | null): Slice[] => {
      const acc = new Map<string, Slice>();
      for (const t of expenses) {
        const k = getKey(t);
        if (!k) continue;
        const prev = acc.get(k.key) ?? { key: k.key, name: k.name, value: 0 };
        prev.value += toPrimary(t.amount, t.currency_id);
        acc.set(k.key, prev);
      }
      return [...acc.values()].sort((a, b) => b.value - a.value);
    };

    const byCategory = sumBy((t) => {
      const cat = t.category_id ? categoryById.get(t.category_id) : undefined;
      return { key: cat?.id ?? 'none', name: cat?.name ?? 'Sin categoría' };
    });

    const byGroup = sumBy((t) => {
      const cat = t.category_id ? categoryById.get(t.category_id) : undefined;
      return { key: cat?.group_id ?? 'none', name: cat?.group_name ?? 'Sin grupo' };
    });

    const byWallet = sumBy((t) => {
      const acc = accounts.find((a) => a.id === t.account_id);
      return { key: acc?.id ?? 'none', name: acc?.name ?? 'Sin billetera' };
    });

    // ---- composición por período ----
    // Un registro por cubo del lapso con el gasto de cada grupo, para el apilado.
    const bucketIndex = new Map<number, number>();
    visible.forEach((b, i) => bucketIndex.set(b.date.getTime(), i));

    const groupBreakdown: Record<string, number>[] = visible.map(() => ({}));
    for (const t of expenses) {
      const idx = bucketIndex.get(bucketStart(parseLocalDate(t.date), filters.grain).getTime());
      if (idx === undefined) continue;
      const cat = t.category_id ? categoryById.get(t.category_id) : undefined;
      const key = cat?.group_id ?? 'none';
      groupBreakdown[idx][key] = (groupBreakdown[idx][key] || 0) + toPrimary(t.amount, t.currency_id);
    }

    // ---- totales del lapso ----
    const totalIncome = visible.reduce((s, b) => s + b.income, 0);
    const totalExpense = visible.reduce((s, b) => s + b.expense, 0);
    const net = totalIncome - totalExpense;
    const periods = visible.length || 1;

    // ---- el período de verdad ----
    // Lo que cubren los indicadores: el rango elegido recortado por el lapso.
    // Evolución decía "1 de enero de 2026 — 1 de enero de 2027" para un año
    // que terminaba hoy: mostraba dónde EMPIEZA el último cubo del eje, que
    // llega a enero por los cheques que vencen entonces.
    let periodo: { desde: Dia; hasta: Dia } | null = null;
    if (desde && hasta) {
      const inicio = diaLocal(desde);
      const fin = sumarDias(diaLocal(hasta), -1);
      const d = filters.from && diaLocal(filters.from) > inicio ? diaLocal(filters.from) : inicio;
      const h = filters.to && diaLocal(filters.to) < fin ? diaLocal(filters.to) : fin;
      if (d <= h) periodo = { desde: d, hasta: h };
    }

    // ---- de la ganancia a la caja ----
    // El hecho cae en el período con el MISMO filtro que el indicador, así la
    // línea "Resultado" del puente es el número de arriba y no uno parecido.
    let puente: PuenteDelReporte;
    if (filters.groupId !== 'all') puente = { estado: 'con-grupo' };
    else if (!unica) puente = { estado: 'varias-monedas', monedas };
    else {
      const p = periodo
        ? puenteDeCaja({
            cuentas: accounts,
            movimientos: transactions,
            alcance: filters.walletId,
            desde: periodo.desde,
            hasta: periodo.hasta,
            hoy: hoy(),
            enPeriodo: (t) => enRango(t as Transaction) && enLapso(t as Transaction),
          })
        : null;
      puente = p ? { estado: 'listo', ...p } : { estado: 'sin-datos' };
    }

    return {
      currency,
      /** Todos los períodos del rango: los usa Evolución para elegir el lapso. */
      buckets,
      /** Los del lapso elegido: los usa el resto de la hoja. */
      visible,
      start,
      end,
      byCategory,
      byGroup,
      byWallet,
      groupBreakdown,
      count: enVentana.length,
      totalIncome,
      totalExpense,
      net,
      avgIncome: totalIncome / periods,
      avgExpense: totalExpense / periods,
      // Cuánto de cada peso que entra queda. Sin ingresos no es 0: es indefinido.
      savingsRate: totalIncome > 0 ? (net / totalIncome) * 100 : null,
      periodo,
      rangeLabel: periodo
        ? `${fullDate(parseLocalDate(periodo.desde))} — ${fullDate(parseLocalDate(periodo.hasta))}`
        : '',
      puente,
    };
  }, [transactions, categories, accounts, currencies, primaryCurrencyId, filters, window]);
}
