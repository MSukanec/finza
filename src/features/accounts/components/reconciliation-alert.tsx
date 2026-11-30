'use client';

import { useMemo } from 'react';
import Link from 'next/link';
import { useFinanceStore } from '@/stores/finance-store';
import { useUIStore } from '@/stores/ui-store';
import { formatMoney } from '@/lib/money';
import { cn } from '@/lib/utils';
import { diaDe, diasEntre, hoy } from '@/lib/dias';
import { cuadra, diferenciaVigente, sobranOFaltan, ultimoDe } from '@/lib/arqueo';
import { AlertTriangle, Scale, ArrowRight } from 'lucide-react';

const DIAS_SIN_ARQUEO = 30;

/**
 * Aviso proactivo: la app no espera a que alguien se acuerde de revisar.
 *
 * Dos casos, en este orden de urgencia:
 *  1. Hay una diferencia sin resolver — plata que no cuadra.
 *  2. Hace mucho que no se arquea una billetera — la diferencia todavía no se
 *     detectó, y cuanto más tarde se detecte más difícil es rastrearla.
 *
 * Cada diferencia se muestra con su billetera y su moneda, y es la de HOY (con
 * lo que se cargó después de contar). Antes sumaba las de todas las billeteras
 * en pesos aunque alguna fuera en dólares, y mostraba la foto del conteo.
 */
export function ReconciliationAlert() {
  const accounts = useFinanceStore((s) => s.accounts);
  const currencies = useFinanceStore((s) => s.currencies);
  const transactions = useFinanceStore((s) => s.transactions);
  const reconciliations = useFinanceStore((s) => s.reconciliations);
  const openSheet = useUIStore((s) => s.openSheet);

  const { abiertas, olvidadas } = useMemo(() => {
    const abiertas = reconciliations
      .filter((r) => r.status === 'pending')
      .map((r) => {
        const billetera = accounts.find((a) => a.id === r.wallet_id);
        const vigente = diferenciaVigente(r, accounts, transactions);
        return {
          rec: r,
          billetera,
          diferencia: vigente ? vigente.diferencia : r.counted_amount - r.expected_amount,
          moneda: currencies.find((c) => c.id === billetera?.currency_id) || currencies[0],
        };
      })
      .filter((x) => x.billetera);

    const dia = hoy();
    const olvidadas = accounts.filter((a) => {
      // Una billetera que agrupa no se arquea: no hay una caja que contar, hay
      // varias. Sin esto aparecería siempre como "nunca arqueada".
      if (a.isGroup) return false;
      // Un conteo de antes de una fusión o un vaciado no cuenta (DB/054).
      const ultimo = ultimoDe(reconciliations, a.id, a.arqueos_validos_desde);
      if (!ultimo) return true;
      return diasEntre(diaDe(ultimo.counted_at), dia) > DIAS_SIN_ARQUEO;
    });

    return { abiertas, olvidadas };
  }, [reconciliations, accounts, transactions, currencies]);

  if (abiertas.length === 0 && olvidadas.length === 0) return null;

  if (abiertas.length > 0) {
    return (
      <Banner tone="expense" icon={AlertTriangle}>
        <p className="text-sm font-medium">
          {abiertas.length === 1
            ? 'Hay un arqueo sin resolver'
            : `Hay ${abiertas.length} arqueos sin resolver`}
        </p>
        <ul className="mt-1.5 space-y-1">
          {abiertas.map(({ rec, billetera, diferencia, moneda }) => (
            <li key={rec.id} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
              <span className="text-muted-foreground">
                {billetera!.name}:{' '}
                <span className={cn('font-medium tabular-nums', cuadra(diferencia) ? 'text-income' : 'text-expense')}>
                  {cuadra(diferencia)
                    ? 'ya cuadra, falta cerrarlo'
                    : `${sobranOFaltan(diferencia).toLowerCase()} ${formatMoney(Math.abs(diferencia), moneda)}`}
                </span>
              </span>
              <button
                onClick={() => openSheet('reconcile-wallet', { walletId: rec.wallet_id })}
                className="inline-flex min-h-8 items-center gap-1 font-medium text-primary hover:underline"
              >
                Resolver
                <ArrowRight className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      </Banner>
    );
  }

  const first = olvidadas[0];
  return (
    <Banner tone="warning" icon={Scale}>
      <p className="text-sm font-medium">
        {olvidadas.length === 1
          ? `Hace rato que no se controla «${first.name}»`
          : `Hay ${olvidadas.length} billeteras sin controlar hace rato`}
      </p>
      <p className="mt-0.5 text-sm text-muted-foreground">
        Contar la plata real y compararla con la app es lo que detecta movimientos que quedaron sin
        cargar.
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
        <button
          onClick={() => openSheet('reconcile-wallet', { walletId: first.id })}
          className="inline-flex min-h-8 items-center gap-1 text-sm font-medium text-primary hover:underline"
        >
          Arquear «{first.name}»
          <ArrowRight className="size-3.5" />
        </button>
        {olvidadas.length > 1 && (
          <Link href="/accounts" className="inline-flex min-h-8 items-center text-sm font-medium text-muted-foreground hover:underline">
            Ver todas
          </Link>
        )}
      </div>
    </Banner>
  );
}

function Banner({
  tone,
  icon: Icon,
  children,
}: {
  tone: 'expense' | 'warning';
  icon: React.ElementType;
  children: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        'flex items-start gap-3 rounded-2xl p-4',
        tone === 'expense' ? 'bg-expense/10' : 'bg-warning/10'
      )}
    >
      <span
        className={cn(
          'flex size-9 shrink-0 items-center justify-center rounded-xl',
          tone === 'expense' ? 'bg-expense/15 text-expense' : 'bg-warning/15 text-warning'
        )}
      >
        <Icon className="size-4" />
      </span>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
