'use client';

import { useEffect } from 'react';
import { useFinanceStore } from '@/stores/finance-store';

/** Con la pestaña a la vista, cada cuánto se traen los datos de nuevo. */
const CADA_MS = 5 * 60_000;

export function StoreHydrator({ children }: { children: React.ReactNode }) {
  const isHydrated = useFinanceStore((s) => s.isHydrated);
  const hydrate = useFinanceStore((s) => s.hydrate);
  const refrescar = useFinanceStore((s) => s.refrescar);

  useEffect(() => {
    if (!isHydrated) {
      hydrate();
    }
  }, [isHydrated, hydrate]);

  /**
   * Los datos se traían una sola vez, al abrir la app. Una pestaña abierta
   * desde la mañana en la compu del local mostraba los saldos de la mañana, y
   * nadie tenía forma de saberlo (2026-12-04).
   *
   * Ahora se refrescan al volver a la pestaña, al recuperar la conexión y,
   * con la pestaña a la vista, cada cinco minutos. `refrescar` decide si
   * corresponde: no pisa una escritura en vuelo ni una hoja abierta.
   */
  useEffect(() => {
    const siSeVe = () => {
      if (document.visibilityState === 'visible') void refrescar();
    };
    document.addEventListener('visibilitychange', siSeVe);
    window.addEventListener('focus', siSeVe);
    window.addEventListener('online', siSeVe);
    const reloj = setInterval(siSeVe, CADA_MS);
    return () => {
      document.removeEventListener('visibilitychange', siSeVe);
      window.removeEventListener('focus', siSeVe);
      window.removeEventListener('online', siSeVe);
      clearInterval(reloj);
    };
  }, [refrescar]);

  return <>{children}</>;
}
