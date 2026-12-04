'use client';

import type { ReactNode } from 'react';
import { Calculator } from 'lucide-react';
import { Panel } from '@/components/ui/panel';
import { formatMoney } from '@/lib/money';
import { hoy, mostrarDia, mostrarMes, sumarDias } from '@/lib/dias';
import { cn } from '@/lib/utils';
import type { ClaveDelPuente, Puente } from '@/lib/puente';
import type { Currency } from '@/lib/types';
import type { PuenteDelReporte } from '../use-report-data';

/** A dónde lleva "No es la plata que hay" desde el indicador de Resultado. */
export const ID_PUENTE = 'de-la-ganancia-a-la-caja';

const TITULO = 'De la ganancia a la caja';
const DESCRIPCION = 'Por qué el resultado no es la plata que hay';

/**
 * El resultado, renglón por renglón, hasta la plata de las billeteras.
 *
 * Contesta la pregunta de un socio de Samurai (2026-12-04): "el resultado dice
 * $8,9M, ¿de dónde salen si tenemos $4,3M?". Cada renglón es una razón con
 * nombre y monto, y el último es el saldo que la persona ya conoce de
 * Billeteras. La cuenta la hace `puenteDeCaja`, que cierra exacto.
 */
export function PuenteDeCaja({
  puente,
  currency,
  alcance,
  currencies,
}: {
  puente: PuenteDelReporte;
  currency: Currency;
  /** El nombre de la billetera filtrada, o null si son todas. */
  alcance: string | null;
  currencies: Currency[];
}) {
  if (puente.estado === 'sin-datos') return null;

  if (puente.estado !== 'listo') {
    const codigos = puente.estado === 'varias-monedas'
      ? puente.monedas.map((m) => currencies.find((c) => c.id === m)?.code ?? m.toUpperCase())
      : [];
    return (
      <Panel id={ID_PUENTE} icon={Calculator} title={TITULO} description={DESCRIPCION}>
        <p className="text-sm text-muted-foreground">
          {puente.estado === 'con-grupo'
            ? 'Con un grupo elegido no hay con qué comparar: la plata de las billeteras no se separa por grupo de gastos. Sacá el filtro de grupo para ver de dónde sale la diferencia.'
            : `Hay billeteras en ${codigos.join(' y ')}. Sin cotizaciones reales, juntarlas sería inventar un número: elegí una billetera en el filtro para ver su cuenta.`}
        </p>
      </Panel>
    );
  }

  const hoyDia = hoy();
  const abierto = puente.corte === hoyDia;

  return (
    <Panel id={ID_PUENTE} icon={Calculator} title={TITULO} description={DESCRIPCION} padded={false}>
      <ol className="divide-y divide-border/60">
        <Fila
          etiqueta="Plata al empezar"
          detalle={`Lo que había en ${alcance ?? 'las billeteras'} al cierre del ${mostrarDia(sumarDias(puente.desde, -1))}`}
          monto={formatMoney(puente.inicio, currency)}
          extremo
        />

        {puente.filas.map((f) => {
          const { etiqueta, detalle } = textos(f.clave, f.monto, puente, abierto);
          return (
            <Fila
              key={f.clave}
              etiqueta={etiqueta}
              detalle={detalle}
              monto={`${f.monto < 0 ? '−' : '+'} ${formatMoney(Math.abs(f.monto), currency)}`}
              tono={f.clave === 'resultado' ? (f.monto < 0 ? 'expense' : 'income') : undefined}
              alerta={f.clave === 'otros'}
            >
              {f.clave === 'gastos-despues' && puente.pendientesPorMes.length > 0 && (
                <p className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground tabular-nums">
                  {puente.pendientesPorMes.map((m) => (
                    <span key={m.mes}>
                      {mostrarMes(m.mes)} <span className="text-foreground">{formatMoney(m.monto, currency)}</span>
                    </span>
                  ))}
                </p>
              )}
            </Fila>
          );
        })}

        <Fila
          etiqueta={abierto ? 'Plata disponible hoy' : `Plata al ${mostrarDia(puente.corte)}`}
          detalle={
            alcance
              ? `El saldo de ${alcance}${abierto ? '' : ' ese día'}`
              : abierto
                ? 'Lo mismo que dice Billeteras'
                : 'Lo que había en las billeteras ese día'
          }
          monto={formatMoney(puente.cierre, currency)}
          extremo
          total
        />
      </ol>
    </Panel>
  );
}

function Fila({
  etiqueta,
  detalle,
  monto,
  tono,
  extremo,
  total,
  alerta,
  children,
}: {
  etiqueta: string;
  detalle: string;
  monto: string;
  tono?: 'income' | 'expense';
  /** El primero y el último: los saldos, no los movimientos. */
  extremo?: boolean;
  total?: boolean;
  alerta?: boolean;
  children?: ReactNode;
}) {
  return (
    <li className={cn('flex items-start justify-between gap-4 px-4 py-3 md:px-5', total && 'bg-muted/30')}>
      <div className="min-w-0">
        <p className={cn('text-sm', extremo ? 'font-semibold' : 'font-medium', alerta && 'text-expense')}>{etiqueta}</p>
        <p className="mt-0.5 text-xs text-muted-foreground">{detalle}</p>
        {children}
      </div>
      <p
        className={cn(
          'shrink-0 text-right text-sm tabular-nums',
          extremo ? 'font-semibold' : 'font-medium',
          tono === 'income' && 'text-income',
          tono === 'expense' && 'text-expense',
          alerta && 'text-expense'
        )}
      >
        {monto}
      </p>
    </li>
  );
}

function textos(
  clave: ClaveDelPuente,
  monto: number,
  p: Puente,
  abierto: boolean
): { etiqueta: string; detalle: string } {
  const corte = mostrarDia(p.corte);
  const desde = mostrarDia(p.desde);
  switch (clave) {
    case 'resultado':
      return { etiqueta: 'Resultado del período', detalle: 'Ingresos menos egresos: el número de arriba' };
    case 'gastos-despues':
      return {
        etiqueta: abierto ? 'Gastos que todavía no se pagaron' : `Gastos que se pagaron después del ${corte}`,
        detalle: 'Cheques y pagos a fecha: ya cuentan como gasto, pero la plata sale después',
      };
    case 'cobros-despues':
      return {
        etiqueta: abierto ? 'Ventas que todavía no se cobraron' : `Ventas que se cobraron después del ${corte}`,
        detalle: 'Ya cuentan como ingreso, pero la plata entra después',
      };
    case 'gastos-de-antes':
      return {
        etiqueta: 'Pagos de gastos anteriores',
        detalle: `Cheques y pagos a fecha de antes del ${desde} que salieron en el período`,
      };
    case 'cobros-de-antes':
      return {
        etiqueta: 'Cobros de ventas anteriores',
        detalle: `Ventas de antes del ${desde} que se cobraron en el período`,
      };
    case 'adelantos':
      return {
        etiqueta: 'Pagos adelantados',
        detalle: 'Gastos que se pagaron en un período distinto al de su fecha',
      };
    case 'ajustes':
      // Es lo que no se sabe: si fue un gasto sin cargar, la ganancia real es
      // menor que la de arriba. Se dice, en vez de esconderlo en la caja.
      return monto < 0
        ? {
            etiqueta: 'Diferencias de arqueo',
            detalle: 'Al contar faltaba plata. No cuenta como gasto, pero si fue algo que no se cargó, la ganancia real es menor',
          }
        : {
            etiqueta: 'Diferencias de arqueo',
            detalle: 'Al contar sobraba plata. No cuenta como ingreso, pero si fue una venta que no se cargó, la ganancia real es mayor',
          };
    case 'aportes':
      return { etiqueta: 'Aportes de socios', detalle: 'Plata que pusieron los socios: entra a la caja, pero no es ganancia' };
    case 'retiros':
      return { etiqueta: 'Retiros de socios', detalle: 'Plata que se llevaron los socios: sale de la caja, pero no es gasto' };
    case 'transferencias':
      return {
        etiqueta: 'Transferencias con otras billeteras',
        detalle: 'Lo que entró o salió hacia billeteras que no están en el filtro',
      };
    case 'otros':
      return {
        etiqueta: 'Sin explicar',
        detalle: 'La cuenta no pudo ubicar esta diferencia. No debería pasar: avisá para revisarlo',
      };
  }
}
