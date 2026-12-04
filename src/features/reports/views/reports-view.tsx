'use client';

import { useState } from 'react';
import { BarChart3, Scale, TrendingDown, TrendingUp, Percent, Tags, Layers, Wallet, ArrowDown } from 'lucide-react';
import { PageLayout } from '@/components/layout/page-layout';
import { formatMoney } from '@/lib/money';
import { Kpi } from '@/components/ui/panel';
import { useFinanceStore } from '@/stores/finance-store';
import { PuenteDeCaja, ID_PUENTE } from '../components/puente-de-caja';
import { GRAINS, useReportData, type ReportFilters as Filters } from '../use-report-data';
import { ReportFilters, presetRange, type Preset } from '../components/report-filters';
import {
  CompositionChart,
  CumulativeChart,
  EvolutionChart,
  NetChart,
  ResultVsCashChart,
  RankingChart,
} from '../components/report-charts';

/**
 * Una sola hoja, un solo recorte.
 *
 * Arriba se elige el rango, cómo se agrupa (día, semana, mes…) y los filtros;
 * en Evolución, con la barra de abajo, el lapso. Todo eso llega a TODOS los
 * indicadores y gráficos de la página por el mismo `useReportData`. La única
 * excepción a propósito: los rankings son totales del lapso, así que agrupar
 * por día o por mes no los cambia (la suma es la misma).
 */
export function ReportsView() {
  const [preset, setPreset] = useState<Preset>('12m');
  const [filters, setFilters] = useState<Filters>(() => ({
    grain: 'month',
    metric: 'both',
    ...presetRange('12m'),
    walletId: 'all',
    groupId: 'all',
  }));
  // Los índices del scrubber dejan de significar lo mismo si cambia el recorte:
  // la ventana recuerda en qué recorte se eligió y, si ya no es el mismo, no
  // vale. Derivado en el render, sin un efecto que la borre un render tarde.
  const signature = `${filters.grain}|${filters.from?.getTime()}|${filters.to?.getTime()}|${filters.walletId}|${filters.groupId}`;
  const [ventana, setVentana] = useState<{ firma: string; rango: [number, number] } | null>(null);
  const window = ventana && ventana.firma === signature ? ventana.rango : null;
  const setWindow = (w: [number, number] | null) =>
    setVentana(w ? { firma: signature, rango: w } : null);

  const data = useReportData(filters, window);
  const accounts = useFinanceStore((s) => s.accounts);
  const currencies = useFinanceStore((s) => s.currencies);
  const nombreDelAlcance =
    filters.walletId === 'all' ? null : (accounts.find((a) => a.id === filters.walletId)?.name ?? null);

  const patch = (p: Partial<Filters>) => setFilters((prev) => ({ ...prev, ...p }));

  // "2,7 %" y no "2.7%": el resto de la app escribe los números a la argentina.
  const porcentaje = (n: number, decimales: number) =>
    n.toLocaleString('es-AR', { minimumFractionDigits: decimales, maximumFractionDigits: decimales });
  const margen = data.savingsRate;

  const handlePreset = (p: Preset) => {
    setPreset(p);
    if (p !== 'custom') patch(presetRange(p));
  };

  const grain = GRAINS.find((g) => g.id === filters.grain)!;
  const showAvg = grain.avgWindow > 1;
  // El promedio por período es lo que cambia arriba al agrupar distinto.
  const promedio = (v: number) =>
    data.visible.length > 1 ? `${formatMoney(v, data.currency)} ${grain.per}` : undefined;

  return (
    <PageLayout
      title="Reportes"
      icon={BarChart3}
      actions={
        <ReportFilters
          filters={filters}
          preset={preset}
          onChange={patch}
          onPresetChange={handlePreset}
          resultCount={data.count}
        />
      }
    >
      {/* KPIs del lapso */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi
          icon={TrendingUp}
          label="Ingresos"
          value={formatMoney(data.totalIncome, data.currency)}
          hint={promedio(data.avgIncome)}
          tone="income"
        />
        <Kpi
          icon={TrendingDown}
          label="Egresos"
          value={formatMoney(data.totalExpense, data.currency)}
          hint={promedio(data.avgExpense)}
          tone="expense"
        />
        <Kpi
          icon={Scale}
          label="Resultado"
          value={formatMoney(data.net, data.currency)}
          hint={promedio(data.net / (data.visible.length || 1))}
          tone={data.net >= 0 ? 'income' : 'expense'}
          // Se leía como "la plata que tenemos" (2026-12-04). Lleva a la
          // tarjeta que explica la diferencia, renglón por renglón.
          detail={
            data.puente.estado === 'listo' && (
              <button
                type="button"
                onClick={() =>
                  document.getElementById(ID_PUENTE)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                }
                className="mt-2 inline-flex items-center gap-1 text-xs text-muted-foreground underline underline-offset-4 transition-colors hover:text-foreground"
              >
                No es la plata que hay
                <ArrowDown className="size-3" />
              </button>
            )
          }
        />
        {/* "Tasa de ahorro" era de finanzas personales. Para un negocio es el
            margen, y dicho en plata se entiende sin saber qué es un margen. */}
        <Kpi
          icon={Percent}
          label="Margen"
          value={margen === null ? '—' : `${porcentaje(margen, 1)} %`}
          hint={
            margen === null
              ? 'Sin ingresos en el período'
              : margen >= 0
                ? `De cada $100 que entraron, quedaron $${porcentaje(margen, 2)}`
                : `Por cada $100 que entraron, salieron $${porcentaje(100 - margen, 2)}`
          }
          tone={margen !== null && margen < 0 ? 'expense' : 'neutral'}
        />
      </div>

      <EvolutionChart
        buckets={data.buckets}
        start={data.start}
        end={data.end}
        metric={filters.metric}
        onMetricChange={(m) => patch({ metric: m })}
        currency={data.currency}
        showAvg={showAvg}
        windowed={window !== null}
        onWindowChange={setWindow}
        rangeLabel={data.rangeLabel}
      />

      {/* Pegada a Evolución: es la respuesta a lo primero que se pregunta al
          ver el resultado, "¿y dónde está esa plata?". */}
      <PuenteDeCaja
        puente={data.puente}
        currency={data.currency}
        alcance={nombreDelAlcance}
        currencies={currencies}
      />

      {/* "Ingresos vs egresos" ya no va aparte: es lo que muestra Evolución
          por defecto. Primero cuánto ganó el negocio, después cuándo se
          sintió esa plata en el banco. */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <NetChart buckets={data.visible} currency={data.currency} />
        <ResultVsCashChart buckets={data.visible} currency={data.currency} />
      </div>

      <CumulativeChart buckets={data.visible} currency={data.currency} />

      <CompositionChart
        buckets={data.visible}
        slices={data.byGroup}
        breakdown={data.groupBreakdown}
        currency={data.currency}
      />

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <RankingChart
          title="Gasto por categoría"
          subtitle="Las que más pesan en el período"
          icon={Tags}
          slices={data.byCategory}
          currency={data.currency}
          colorful
        />
        <RankingChart
          title="Gasto por grupo"
          icon={Layers}
          slices={data.byGroup}
          currency={data.currency}
          colorful
        />
        <RankingChart
          title="Gasto por billetera"
          subtitle="De dónde salió la plata"
          icon={Wallet}
          slices={data.byWallet}
          currency={data.currency}
        />
      </div>
    </PageLayout>
  );
}
