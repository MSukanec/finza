'use client';

import { useFinanceStore } from '@/stores/finance-store';
import { SimpleAccordion } from '@/components/ui/simple-accordion';
import { formatMoney } from '@/lib/money';
import { getIcon } from '@/lib/icons';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Plus, Wallet, Scale, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useUIStore } from '@/stores/ui-store';
import { cn } from '@/lib/utils';
import { PageLayout } from '@/components/layout/page-layout';
import { Kpi } from '@/components/ui/panel';
import { BorrarConReemplazo } from '@/components/borrar-con-reemplazo';
import { describirUsoDeBilletera, ordenDeMoneda, totalesPorMoneda } from '@/lib/cuentas';
import { comprometido } from '@/lib/saldos';
import { mostrarMes } from '@/lib/dias';
import { cuadra, diferenciaVigente, estadoDeLaBilletera, pendienteDe, sobranOFaltan } from '@/lib/arqueo';
import type { Account, Currency } from '@/lib/types';

/**
 * Lo que la plata de arriba ya tiene destino: cheques y pagos a fecha.
 *
 * Va pegado al total porque es lo que lo hace legible. "Hay $4,2M en Bancos"
 * con $8,4M en cheques que el proveedor todavía no cobró no es "tenemos $4,2M": sin esto el
 * número de arriba se leía como plata libre.
 */
function Comprometido({
  total,
  porMes,
  moneda,
}: {
  total: number;
  porMes: { mes: string; monto: number }[];
  moneda: Currency;
}) {
  const aPagar = total > 0;
  return (
    <div className="mt-3 border-t border-border/60 pt-3 text-xs text-muted-foreground">
      <p>
        <span className="font-semibold text-foreground tabular-nums">{formatMoney(Math.abs(total), moneda)}</span>{' '}
        {aPagar ? 'ya comprometidos en cheques y pagos a fecha' : 'por cobrar a fecha'}
      </p>
      {porMes.length > 1 && (
        <p className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 tabular-nums">
          {porMes.map((m) => (
            <span key={m.mes}>
              {mostrarMes(m.mes)} <span className="text-foreground">{formatMoney(m.monto, moneda)}</span>
            </span>
          ))}
        </p>
      )}
      {porMes.length === 1 && <p className="mt-1">Vence en {mostrarMes(porMes[0].mes)}</p>}
    </div>
  );
}

export function AccountsView() {
  const reconciliations = useFinanceStore((s) => s.reconciliations);
  const accountUsage = useFinanceStore((s) => s.accountUsage);
  const removeAccount = useFinanceStore((s) => s.removeAccount);
  const [borrando, setBorrando] = useState<Account | null>(null);

  const accounts = useFinanceStore((s) => s.accounts);
  const transactions = useFinanceStore((s) => s.transactions);

  /**
   * La diferencia ABIERTA de cada billetera, la de hoy: lo contado contra lo
   * que la app tiene para ese día con lo cargado ahora. Antes la fila mostraba
   * la foto del momento de contar, y después de cargar lo que faltaba seguía
   * diciendo "sobran $818.876" cuando eran $431.216.
   */
  const abiertas = useMemo(() => {
    const out = new Map<string, number>();
    for (const a of accounts) {
      const rec = pendienteDe(reconciliations, a.id);
      if (!rec) continue;
      const vigente = diferenciaVigente(rec, accounts, transactions);
      out.set(a.id, vigente ? vigente.diferencia : rec.counted_amount - rec.expected_amount);
    }
    return out;
  }, [accounts, reconciliations, transactions]);
  const currencies = useFinanceStore((s) => s.currencies);
  const openSheet = useUIStore((s) => s.openSheet);

  /**
   * Un total por moneda y nada más arriba. Antes había un "patrimonio total
   * unificado" que sumaba la lista entera —"Efectivo" y además sus dos cajas—
   * y convertía con cotizaciones de prueba: en Samurai decía $7.626.903 con
   * $4.318.854 en las billeteras (2026-12-04). Y "patrimonio" no era: no
   * descuenta los cheques que ya están firmados. Por eso abajo va lo
   * comprometido, con la misma cuenta que el inicio.
   */
  const totales = useMemo(() => totalesPorMoneda(accounts), [accounts]);
  const pendientes = useMemo(() => comprometido(accounts, transactions), [accounts, transactions]);
  const monedaDe = (id: string) =>
    currencies.find((c) => c.id === id) ?? { id, code: id.toUpperCase(), symbol: '$', name: id.toUpperCase(), decimals: 2 };

  const accountTypeLabels: Record<string, string> = {
    cash: 'Efectivo',
    bank: 'Banco',
    digital: 'Billetera Digital',
  };

  // Group accounts by currency
  /**
   * Con qué se puede reemplazar una billetera al borrarla.
   *
   * Misma moneda (los saldos se suman) y sólo las que reciben movimientos: una
   * que agrupa subcuentas no puede, y la base lo rechaza.
   */
  const opcionesDeReemplazo = (cuenta: Account) => {
    const agrupan = new Set(accounts.map((a) => a.parent_id).filter(Boolean) as string[]);
    const nombrePadre = new Map(accounts.map((a) => [a.id, a.name]));
    return accounts
      .filter((a) => a.id !== cuenta.id && a.currency_id === cuenta.currency_id && !agrupan.has(a.id))
      .map((a) => ({
        value: a.id,
        label: a.parent_id ? `${nombrePadre.get(a.parent_id) ?? ''} › ${a.name}` : a.name,
      }))
      .sort((x, y) => x.label.localeCompare(y.label));
  };

  const groupedAccounts = useMemo(() => {
     // Sin total: el de cada moneda está arriba, una sola vez (`totales`).
     const groupsMap = new Map<string, { currency: any, accounts: any[] }>();

     accounts.forEach(acc => {
         if (!groupsMap.has(acc.currency_id)) {
             const curr = currencies.find(c => c.id === acc.currency_id);
             groupsMap.set(acc.currency_id, {
                 currency: curr || { id: acc.currency_id, code: acc.currency_id, symbol: '$', name: 'Moneda' },
                 accounts: []
             });
         }
         groupsMap.get(acc.currency_id)!.accounts.push(acc);
     });

     // Cada subcuenta queda debajo de su madre, alfabético dentro de cada
     // nivel. El orden se arma acá y NO se vuelve a tocar después: un sort
     // alfabético plano posterior mezclaba las cajas con las billeteras de
     // arriba, y como las subcuentas van sangradas quedaban colgando de la que
     // les tocara al lado.
     const porNombre = (a: any, b: any) => a.name.localeCompare(b.name);
     for (const group of groupsMap.values()) {
         const raiz = group.accounts.filter((a) => !a.parent_id).sort(porNombre);
         const hijas = group.accounts.filter((a) => a.parent_id).sort(porNombre);
         group.accounts = raiz.flatMap((madre) => [
             madre,
             ...hijas.filter((h) => h.parent_id === madre.id),
         ]);
     }

     // El mismo orden que los totales de arriba: pesos, dólares, el resto.
     return Array.from(groupsMap.values()).sort((a, b) => ordenDeMoneda(a.currency.id, b.currency.id));
  }, [accounts, currencies]);

  return (
    <PageLayout
      title="Billeteras"
      description="Tocá una billetera para editarla, o Arquear para registrar cuánta plata hay de verdad"
      icon={Wallet}
      actions={
        <Button size="sm" className="gap-2" onClick={() => openSheet('new-account')}>
          <Plus className="size-4" />
          <span className="hidden sm:inline">Nueva cuenta</span>
        </Button>
      }
    >

      {totales.length > 0 && (
        <div className={cn('grid grid-cols-1 gap-3', totales.length > 1 && 'sm:grid-cols-2 xl:grid-cols-3')}>
          {totales.map(({ moneda, total }) => {
            const curr = monedaDe(moneda);
            const pend = pendientes.find((p) => p.moneda === moneda);
            return (
              <Kpi
                key={moneda}
                icon={Wallet}
                label={totales.length > 1 ? `Plata disponible · ${curr.code}` : 'Plata disponible'}
                value={formatMoney(total, curr)}
                tone={total < 0 ? 'expense' : 'neutral'}
                hint={
                  totales.length > 1
                    ? `Lo que hay hoy en las billeteras en ${curr.code}`
                    : 'Lo que hay hoy en todas las billeteras'
                }
                detail={pend && <Comprometido total={pend.total} porMes={pend.porMes} moneda={curr} />}
              />
            );
          })}
        </div>
      )}

      <div className="space-y-4 animate-in fade-in slide-in-from-bottom-2 duration-500">
         {groupedAccounts.map(group => (
             <SimpleAccordion
                key={group.currency.id}
                defaultOpen={true}
                title={
                    <div className="flex items-center gap-2">
                       <Wallet className="size-4 text-muted-foreground" />
                       <span className="font-semibold text-xs tracking-wide uppercase text-muted-foreground">Cuentas en {group.currency.name}</span>
                    </div>
                }
             >
               <div className="space-y-0.5 p-2">
                 {group.accounts.map(acc => {
                     const Icon = getIcon(acc.icon);
                     return (
                         <div
                             key={acc.id}
                             onClick={() => openSheet('edit-account', { account: acc })}
                             className={cn(
                                 "group flex flex-col sm:flex-row sm:items-center justify-between p-3 rounded-xl hover:bg-accent/50 cursor-pointer transition-colors",
                                 // La subcuenta se sangra para que se lea que
                                 // cuelga de la de arriba y no es una más.
                                 acc.parent_id && "ml-5 border-l border-border/60 rounded-l-none pl-4"
                             )}
                         >
                             <div className="flex items-center gap-3.5 min-w-0 flex-1 mb-2 sm:mb-0">
                                 <div className="flex size-10 items-center justify-center rounded-xl shrink-0 bg-accent text-accent-foreground transition-transform group-hover:scale-105">
                                    <Icon className="size-5" />
                                  </div>
                                  <div className="min-w-0">
                                      <p className="font-medium text-sm truncate text-foreground">{acc.name}</p>
                                      <p className="text-xs text-muted-foreground truncate">
                                        {acc.isGroup
                                          ? `Suma de ${group.accounts.filter((h: any) => h.parent_id === acc.id).length} cajas`
                                          : `${accountTypeLabels[acc.type]} · ${group.currency.code}`}
                                        {/* Se ve acá y no sólo al editarla: es lo que
                                            decide si un egreso desde esta billetera
                                            pregunta "Se paga" (DB/046). */}
                                        {acc.allows_deferred_payment && !acc.isGroup && ' · pagos a fecha'}
                                      </p>
                                  </div>
                             </div>

                             <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1.5 text-right">
                                 {/* Arriba SIEMPRE el saldo que calcula la app; abajo, qué
                                     tan confiable es ese número. "Arqueado" sólo cuando
                                     la app quedó igual a lo contado: antes lo decía
                                     aunque el conteo no hubiera cuadrado.
                                     La diferencia abierta va como TEXTO y no como una
                                     pastilla de color: parecía un tercer botón. */}
                                 {(() => {
                                     const abierta = abiertas.get(acc.id);
                                     const estado = estadoDeLaBilletera(reconciliations, acc);
                                     return (
                                         <div className="flex min-w-[80px] flex-col items-end text-sm font-semibold tabular-nums">
                                             <span className={cn(acc.balance < 0 ? "text-expense" : "")}>
                                                 {formatMoney(acc.balance, group.currency)}
                                             </span>
                                             <span className="text-[11px] font-normal text-muted-foreground">
                                                {acc.isGroup ? 'Se arquea por caja' : estado.texto}
                                             </span>
                                             {abierta !== undefined && (
                                                 <span className={cn('text-[11px] font-medium', cuadra(abierta) ? 'text-income' : 'text-expense')}>
                                                     {cuadra(abierta)
                                                         ? 'Ya cuadra: falta cerrar el arqueo'
                                                         : `${sobranOFaltan(abierta)} ${formatMoney(Math.abs(abierta), group.currency)} sin resolver`}
                                                 </span>
                                             )}
                                         </div>
                                     );
                                 })()}

                                 {/* Arqueo es una acción propia y separada de editar la
                                     billetera: registrar cuánto hay hoy no es lo mismo que
                                     cambiar con cuánto se arrancó.
                                     Con una diferencia abierta dice "Resolver" y abre ESE
                                     conteo, no uno nuevo: antes volvía a contar, y Ariel
                                     contó siete veces la misma plata (2026-11-20).
                                     Una billetera que agrupa no se arquea: no hay
                                     una caja que contar, hay tres. */}
                                 {!acc.isGroup && (
                                 <button
                                     onClick={(e) => {
                                         e.stopPropagation();
                                         openSheet('reconcile-wallet', { walletId: acc.id });
                                     }}
                                     title={abiertas.has(acc.id)
                                         ? 'Ver la diferencia abierta y decidir qué hacer'
                                         : 'Contar la plata real y compararla con la app'}
                                     aria-label={abiertas.has(acc.id) ? `Resolver el arqueo de ${acc.name}` : `Arquear ${acc.name}`}
                                     className={cn(
                                        'flex h-9 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-sm font-medium transition-colors',
                                        abiertas.has(acc.id)
                                            ? 'border-expense/30 bg-expense/10 text-expense hover:bg-expense/20'
                                            : 'border-border text-muted-foreground hover:bg-accent hover:text-foreground'
                                     )}
                                 >
                                     <Scale className="size-4" />
                                     <span className="hidden sm:inline">
                                        {abiertas.has(acc.id) ? 'Resolver' : 'Arquear'}
                                     </span>
                                 </button>
                                 )}

                                 {/* Borrar una billetera no es borrar un nombre: se lleva
                                     movimientos, arqueos y el saldo inicial. Por eso pasa
                                     por el modal que dice en qué está usada y pide con cuál
                                     reemplazarla (DB/048). */}
                                 <button
                                     onClick={(e) => {
                                         e.stopPropagation();
                                         setBorrando(acc);
                                     }}
                                     aria-label={`Eliminar ${acc.name}`}
                                     title="Eliminar billetera"
                                     className="flex size-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
                                 >
                                     <Trash2 className="size-4" />
                                 </button>
                             </div>
                         </div>
                     );
                 })}
               </div>
             </SimpleAccordion>
         ))}

         {borrando && (
             <BorrarConReemplazo
                 abierto
                 onCerrar={() => setBorrando(null)}
                 titulo="Eliminar billetera"
                 nombre={borrando.name}
                 cargarUso={async () => {
                     const uso = await accountUsage(borrando.id);
                     return { total: uso.total, descripcion: describirUsoDeBilletera(uso) };
                 }}
                 opciones={opcionesDeReemplazo(borrando)}
                 etiquetaReemplazo="Pasar todo a"
                 explicacionReemplazo="Sus movimientos, arqueos y su saldo inicial pasan a la que elijas; sus subcuentas, si tiene, quedan sueltas."
                 sinOpciones={`No hay otra billetera en ${borrando.currency_id.toUpperCase()} que pueda recibir sus movimientos. Creá una primero.`}
                 onConfirmar={(reemplazo) => void removeAccount(borrando.id, reemplazo)}
             />
         )}

         {groupedAccounts.length === 0 && (
             <div className="text-center py-12 border border-dashed border-border rounded-2xl">
                 <p className="text-sm text-muted-foreground">Aún no hay billeteras cargadas.</p>
             </div>
         )}
      </div>
    </PageLayout>
  );
}
