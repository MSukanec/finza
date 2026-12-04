'use client';

import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useFinanceStore } from '@/stores/finance-store';
import { haceCuanto } from '@/lib/tiempo';
import { cn } from '@/lib/utils';

/**
 * De cuándo son los datos que se ven, y un botón para traer lo último.
 *
 * Con varias personas cargando a la vez, un número de la pantalla puede ser
 * viejo. Sin esto no había forma de saberlo: un socio mandó una captura con
 * saldos de horas antes y pareció que la app sumaba mal (2026-12-04).
 */
export function DatosAlDia({ compacto, className }: { compacto?: boolean; className?: string }) {
  const cargadoEn = useFinanceStore((s) => s.cargadoEn);
  const refrescando = useFinanceStore((s) => s.refrescando);
  const refrescar = useFinanceStore((s) => s.refrescar);

  // "hace 3 min" tiene que avanzar solo, aunque nada más cambie.
  const [, setTick] = useState(0);
  useEffect(() => {
    const reloj = setInterval(() => setTick((n) => n + 1), 30_000);
    return () => clearInterval(reloj);
  }, []);

  if (!cargadoEn) return null;

  const hace = haceCuanto(new Date(cargadoEn).toISOString());
  const texto = hace === 'recién' ? 'al día' : hace;
  const titulo = `${hace === 'recién' ? 'Datos recién traídos' : `Datos traídos ${hace}`}. Tocá para traer lo último.`;

  return (
    <button
      type="button"
      onClick={() => void refrescar({ forzar: true })}
      disabled={refrescando}
      title={titulo}
      aria-label={titulo}
      className={cn(
        'flex shrink-0 items-center gap-1.5 rounded-lg text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-70',
        compacto ? 'size-8 justify-center' : 'h-7 px-2',
        className
      )}
    >
      <RefreshCw className={cn('size-3.5', refrescando && 'animate-spin')} />
      {!compacto && <span className="tabular-nums">{refrescando ? 'actualizando' : texto}</span>}
    </button>
  );
}
