'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useUIStore } from '@/stores/ui-store';
import { useFinanceStore } from '@/stores/finance-store';
import { toast } from '@/stores/toast-store';
import {
  ResponsiveModal,
  ResponsiveModalContent,
  ResponsiveModalHeader,
  ResponsiveModalTitle,
  ResponsiveModalDescription,
  ResponsiveModalBody,
  ResponsiveModalFooter,
} from '@/components/ui/responsive-modal';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useAutoFoco } from '@/components/ui/autofocus';
import { Textarea } from '@/components/ui/textarea';
import { Field } from '@/components/ui/field';
import { personName } from '@/components/ui/user-avatar';
import { cn } from '@/lib/utils';
import { parseAmount, formatMoney } from '@/lib/money';
import { diaDe, mostrarDia } from '@/lib/dias';
import {
  cargadosDespuesDeContar,
  cuadra,
  diferenciaVigente,
  pendienteDe,
  pistasDeArqueo,
  sobranOFaltan,
  type Pista,
} from '@/lib/arqueo';
import {
  CheckCircle2,
  AlertTriangle,
  Clock,
  CalendarClock,
  Copy,
  Wallet,
  History,
  Lightbulb,
  Search,
  FileText,
  Scale,
  ChevronRight,
} from 'lucide-react';

type Cierre = 'explained' | 'adjusted';

const ICONO_DE_PISTA: Record<Pista['tipo'], React.ElementType> = {
  'despues-de-contar': Clock,
  'fecha-de-pago': CalendarClock,
  'mismo-monto': Copy,
  'otra-billetera': Wallet,
  'desde-el-ultimo': History,
  general: Lightbulb,
};

/**
 * Arqueo de una billetera: contar, y qué hacer si no cuadra.
 *
 * Es UN solo lugar para las dos cosas, y se abre igual desde "Arquear" que
 * desde "Resolver". Antes "Resolver" abría un conteo nuevo: la diferencia sólo
 * se podía cerrar en el momento de contar, y Ariel contó siete veces la misma
 * plata en cuarenta minutos (2026-11-20). Ahora, si la billetera tiene un
 * conteo abierto, se abre en ese conteo.
 *
 * El conteo es "a ciegas": no se muestra el saldo esperado hasta después de
 * escribir lo contado. Ver el número antes sesga el conteo hacia ese número, y
 * el arqueo deja de servir para lo único que sirve.
 *
 * La diferencia que se muestra es la de HOY: lo contado contra lo que la app
 * tiene para el día del conteo con lo cargado ahora, no la foto del momento.
 * La base la recalcula de nuevo al resolver (DB/053).
 */
export function ReconciliationForm() {
  const router = useRouter();
  const activeSheet = useUIStore((s) => s.activeSheet);
  const sheetData = useUIStore((s) => s.sheetData);
  const closeSheet = useUIStore((s) => s.closeSheet);
  const openSheet = useUIStore((s) => s.openSheet);

  const accounts = useFinanceStore((s) => s.accounts);
  const currencies = useFinanceStore((s) => s.currencies);
  const transactions = useFinanceStore((s) => s.transactions);
  const reconciliations = useFinanceStore((s) => s.reconciliations);
  const people = useFinanceStore((s) => s.people);
  const recordReconciliation = useFinanceStore((s) => s.recordReconciliation);
  const esperadoAlContar = useFinanceStore((s) => s.esperadoAlContar);
  const resolveReconciliation = useFinanceStore((s) => s.resolveReconciliation);

  const isOpen = activeSheet === 'reconcile-wallet';
  const walletId = (sheetData?.walletId as string) || '';
  const wallet = accounts.find((a) => a.id === walletId);
  const currency = currencies.find((c) => c.id === wallet?.currency_id) || currencies[0];
  const plata = useCallback((n: number) => formatMoney(n, currency), [currency]);

  const [paso, setPaso] = useState<'contar' | 'resultado'>('contar');
  const [recId, setRecId] = useState<string | null>(null);
  const [esperadoBase, setEsperadoBase] = useState<number | null>(null);
  // Hasta tener el número de la base no se cierra nada: mientras la app
  // recarga, la cuenta local puede estar vieja, y el botón diría un monto y la
  // base asentaría otro (revisión de DB/054).
  const [estadoBase, setEstadoBase] = useState<'cargando' | 'listo' | 'sin-red'>('cargando');
  const [vuelta, setVuelta] = useState(0);
  const [counted, setCounted] = useState('');
  const [note, setNote] = useState('');
  const [cierre, setCierre] = useState<Cierre | null>(null);
  const [motivo, setMotivo] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // En el teléfono no se enfoca solo: el teclado taparía el formulario
  // antes de que se llegue a ver.
  const autoFoco = useAutoFoco();

  // Al abrir: si hay un conteo abierto, se va directo a él.
  useEffect(() => {
    if (!isOpen) return;
    setCounted('');
    setNote('');
    setCierre(null);
    setMotivo('');
    setError(null);
    setSubmitting(false);
    setEsperadoBase(null);
    const abierto = pendienteDe(useFinanceStore.getState().reconciliations, walletId);
    setRecId(abierto?.id ?? null);
    setPaso(abierto ? 'resultado' : 'contar');
  }, [isOpen, walletId]);

  // Se lee del store y no de una copia: si se resuelve o se reemplaza, la
  // pantalla lo ve.
  const rec = reconciliations.find((r) => r.id === recId) ?? null;
  const abierto = rec?.status === 'pending';

  // El esperado de la base para el día del conteo, con lo cargado hoy. Si la
  // cuenta local da otra cosa, `esperadoAlContar` recarga la app.
  const recIdAbierto = abierto ? rec!.id : null;
  useEffect(() => {
    if (!isOpen || !recIdAbierto) return;
    const r = useFinanceStore.getState().reconciliations.find((x) => x.id === recIdAbierto);
    if (!r) return;
    let vigente = true;
    setEsperadoBase(null);
    setEstadoBase('cargando');
    esperadoAlContar(r)
      .then((v) => {
        if (!vigente) return;
        setEsperadoBase(v);
        setEstadoBase('listo');
      })
      // Sin red se sigue con la cuenta local. No hay riesgo: la base recibe la
      // diferencia que se mostró y se niega si la suya es otra.
      .catch(() => vigente && setEstadoBase('sin-red'));
    return () => {
      vigente = false;
    };
  }, [isOpen, recIdAbierto, esperadoAlContar, vuelta]);

  const local = rec && abierto ? diferenciaVigente(rec, accounts, transactions) : null;
  const esperado = abierto ? (esperadoBase ?? local?.esperado ?? rec!.expected_amount) : (rec?.expected_amount ?? 0);
  const diferencia = rec ? rec.counted_amount - esperado : 0;
  const diferenciaAlContar = rec ? rec.counted_amount - rec.expected_amount : 0;
  const cambioDesdeQueSeConto = abierto && !cuadra(diferencia - diferenciaAlContar);
  const diaDelConteo = rec ? diaDe(rec.counted_at) : null;
  // Sin la persona en el mapa no se nombra a nadie: "por Sistema" sería falso.
  const quienConto = rec && people[rec.user_id] ? personName(people[rec.user_id]) : '';

  const pistas = useMemo(() => {
    if (!rec || !abierto || cuadra(diferencia)) return [];
    return pistasDeArqueo({
      rec,
      diferencia,
      transactions,
      arqueos: reconciliations,
      validosDesde: wallet?.arqueos_validos_desde,
      nombreDeBilletera: (id) => accounts.find((a) => a.id === id)?.name ?? 'otra billetera',
      formatear: plata,
    });
  }, [rec, abierto, diferencia, transactions, reconciliations, accounts, plata, wallet?.arqueos_validos_desde]);

  // Lo cargado después de contar con fecha de ese día: la app no sabe si pasó
  // antes o después del conteo, y ajustar lo borraría del saldo si fue después.
  const despuesDeContar = useMemo(
    () => (rec && abierto ? cargadosDespuesDeContar(rec, transactions).movimientos.length : 0),
    [rec, abierto, transactions]
  );
  const recalculando = abierto && estadoBase === 'cargando';

  const parsed = parseAmount(counted);

  const contar = async () => {
    if (submitting) return;
    if (parsed === null) return setError('Anotá cuánto contaste.');
    if (!wallet) return setError('No se encontró la billetera.');
    setError(null);
    setSubmitting(true);
    try {
      const guardado = await recordReconciliation(wallet.id, parsed, note.trim() || undefined);
      setRecId(guardado.id);
      setCierre(null);
      setMotivo('');
      setPaso('resultado');
    } catch (e: any) {
      setError(e?.message || 'No se pudo registrar el arqueo.');
    } finally {
      setSubmitting(false);
    }
  };

  const cerrar = async (como: 'corrected' | Cierre) => {
    if (!rec || submitting) return;
    if (como !== 'corrected' && !motivo.trim()) return setError('Escribí el motivo: queda registrado junto al arqueo.');
    setError(null);
    setSubmitting(true);
    try {
      await resolveReconciliation(rec.id, como, como === 'corrected' ? undefined : motivo.trim(), diferencia);
      toast.success(
        como === 'adjusted'
          ? `${wallet?.name}: ajuste asentado. La app ahora dice lo que se contó.`
          : como === 'explained'
            ? `${wallet?.name}: quedó la constancia.`
            : `${wallet?.name}: arqueo cerrado, ya cuadra.`
      );
      closeSheet();
    } catch (e: any) {
      // La base explica por qué (ya se resolvió, ya cuadra, falta el motivo,
      // la diferencia cambió). Si cambió, se vuelve a pedir el número.
      const mensaje: string = e?.message || 'No se pudo cerrar el arqueo.';
      setError(mensaje);
      if (/cambió mientras lo mirabas/.test(mensaje)) setVuelta((v) => v + 1);
    } finally {
      setSubmitting(false);
    }
  };

  const buscar = () => {
    closeSheet();
    router.push(`/transactions?wallet=${walletId}`);
  };

  const volverAContar = () => {
    setCounted('');
    setCierre(null);
    setMotivo('');
    setError(null);
    setPaso('contar');
  };

  // ---------------------------------------------------------------- qué se ve
  const ya = abierto && cuadra(diferencia);
  const titulo = `Arqueo de ${wallet?.name ?? 'billetera'}`;
  const descripcion =
    paso === 'contar'
      ? 'Contá la plata que hay ahora y anotala. No mires el saldo de la app antes de contar.'
      : abierto
        ? `Contado el ${mostrarDia(diaDelConteo!)}${quienConto ? ` por ${quienConto}` : ''}.`
        : 'Comparación con lo que la app tenía calculado.';

  return (
    <ResponsiveModal open={isOpen} onOpenChange={(open) => !open && closeSheet()}>
      <ResponsiveModalContent>
        <ResponsiveModalHeader>
          <ResponsiveModalTitle>{titulo}</ResponsiveModalTitle>
          <ResponsiveModalDescription>{descripcion}</ResponsiveModalDescription>
        </ResponsiveModalHeader>

        <ResponsiveModalBody className="space-y-4">
          {paso === 'contar' && (
            <>
              {/* La billetera ya está en el título del modal: repetirla acá
                  hacía una etiqueta tan larga que se comía la fila entera. */}
              <Field label="Contás" htmlFor="arqueo-monto">
                <Input
                  id="arqueo-monto"
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="0,00"
                  value={counted}
                  onChange={(e) => setCounted(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && contar()}
                  className="text-base font-semibold tabular-nums"
                  autoFocus={autoFoco}
                />
              </Field>

              <Field label="Nota" htmlFor="arqueo-nota">
                <Textarea
                  id="arqueo-nota"
                  placeholder="Ej: contado con Joel al cierre"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  maxRows={3}
                />
              </Field>

              <ul className="space-y-1.5 rounded-xl bg-muted p-3 text-xs leading-relaxed text-muted-foreground">
                {/* La regla del día (DB/053): sin esto, alguien cuenta a la
                    mañana con las ventas de hoy ya cargadas y no cuadra. */}
                <li>
                  Se compara con todo lo que tiene fecha <strong className="text-foreground">hasta hoy</strong>,
                  inclusive. Si hoy entró o salió plata que todavía no está cargada, cargala antes.
                </li>
                {wallet?.allows_deferred_payment && (
                  <li>
                    Anotá lo disponible hoy en {currency.code}: sin cheques a cobrar ni plata en otra moneda.
                  </li>
                )}
                <li>Si está en rojo (descubierto, cuenta corriente), anotalo con signo menos.</li>
                <li>
                  No cambia el saldo inicial: queda registrado con fecha y autor.
                  {rec && abierto && (
                    <> Reemplaza al conteo del {mostrarDia(diaDelConteo!)}, que sigue sin resolver.</>
                  )}
                </li>
              </ul>
            </>
          )}

          {paso === 'resultado' && rec && (
            <>
              <Resumen
                tono={rec.status !== 'pending' || ya ? 'bien' : 'mal'}
                titulo={
                  rec.status === 'matched'
                    ? 'Cuadra'
                    : rec.status === 'resolved'
                      ? 'Este arqueo ya está cerrado'
                      : ya
                      ? 'Ya cuadra'
                      : `${sobranOFaltan(diferencia)} ${plata(Math.abs(diferencia))}`
                }
                texto={
                  rec.status === 'matched'
                    ? 'Lo contado coincide con lo que tiene la app. Queda registrado.'
                    : rec.status === 'resolved'
                      ? rec.resolution === 'superseded'
                        ? 'Lo reemplazó un conteo más nuevo.'
                        : 'Lo cerró otra persona mientras lo tenías abierto. Queda en Actividad.'
                      : ya
                      ? 'Con lo que se cargó o corrigió después de contar, la app da lo mismo que se contó. Cerralo para que quede registrado.'
                      : cambioDesdeQueSeConto
                        ? `Al contar eran ${plata(Math.abs(diferenciaAlContar))}. Después se cargaron o corrigieron movimientos de ese día o anteriores.`
                        : 'La app tiene otro número. Abajo, por dónde buscar y qué hacer.'
                }
              />

              <dl className="space-y-2 text-sm">
                <Fila etiqueta={abierto ? 'Se contó' : 'Contaste'} valor={plata(rec.counted_amount)} />
                <Fila
                  etiqueta={abierto ? `La app, al ${mostrarDia(diaDelConteo!)}` : 'La app calculaba'}
                  valor={plata(esperado)}
                />
                <Fila
                  etiqueta="Diferencia"
                  valor={plata(diferencia)}
                  tono={cuadra(diferencia) ? undefined : diferencia < 0 ? 'expense' : 'income'}
                />
              </dl>

              {pistas.length > 0 && (
                <section aria-labelledby="arqueo-pistas" className="space-y-2">
                  <h3 id="arqueo-pistas" className="text-xs font-medium text-muted-foreground">
                    Por dónde buscar
                  </h3>
                  <ul className="space-y-2">
                    {pistas.map((p, i) => {
                      const Icono = ICONO_DE_PISTA[p.tipo];
                      return (
                        <li key={i} className="flex gap-2.5 rounded-xl bg-muted/60 p-3">
                          <Icono className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                          <div className="min-w-0 flex-1 space-y-1.5">
                            <p className="text-sm leading-snug">{p.texto}</p>
                            {p.movimiento && (
                              <button
                                type="button"
                                onClick={() => openSheet('edit-transaction', { transaction: p.movimiento })}
                                className="inline-flex min-h-8 items-center gap-1 text-sm font-medium text-primary hover:underline"
                              >
                                Abrir el movimiento
                                <ChevronRight className="size-3.5" />
                              </button>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              )}

              {abierto && !ya && (
                <section aria-labelledby="arqueo-que-hacer" className="space-y-2">
                  <h3 id="arqueo-que-hacer" className="text-xs font-medium text-muted-foreground">
                    Qué hacer con la diferencia
                  </h3>

                  <Opcion
                    icono={Search}
                    titulo="Buscar lo que falta cargar"
                    texto="La diferencia queda abierta. Cuando cargues o corrijas el movimiento, tocá Resolver en la billetera: se recalcula sola."
                    onClick={buscar}
                    navega
                  />

                  <Opcion
                    icono={FileText}
                    titulo="Dejar constancia del motivo"
                    texto="Para cuando sabés por qué no cuadra y no hay nada que cargar. El saldo de la app no cambia: el próximo conteo va a volver a dar esta diferencia."
                    elegida={cierre === 'explained'}
                    onClick={() => setCierre(cierre === 'explained' ? null : 'explained')}
                  />

                  <Opcion
                    icono={Scale}
                    titulo="Ajustar la app a lo contado"
                    texto={`Se carga ${diferencia > 0 ? 'un ingreso «Sobrante de arqueo»' : 'un gasto «Faltante de arqueo»'} por ${plata(Math.abs(diferencia))} con fecha ${mostrarDia(diaDelConteo!)}, y el saldo pasa a ser lo que se contó. No cuenta como venta ni como gasto en el resultado, y después no se edita ni se borra. Usalo sólo si no vas a encontrar la causa.`}
                    aviso={
                      despuesDeContar > 0
                        ? `Ojo: después de contar se ${despuesDeContar === 1 ? 'cargó un movimiento' : `cargaron ${despuesDeContar} movimientos`} con fecha de ese día. Si pasaron después del conteo, ajustar los borraría del saldo: mejor volver a contar.`
                        : undefined
                    }
                    elegida={cierre === 'adjusted'}
                    onClick={() => setCierre(cierre === 'adjusted' ? null : 'adjusted')}
                  />

                  {cierre && (
                    <Field label="Motivo" htmlFor="arqueo-motivo">
                      <Textarea
                        id="arqueo-motivo"
                        placeholder={
                          cierre === 'adjusted'
                            ? 'Ej: diferencia vieja, no se puede rastrear'
                            : 'Ej: el cheque de Naccato todavía no se debitó'
                        }
                        value={motivo}
                        onChange={(e) => setMotivo(e.target.value)}
                        maxRows={3}
                      />
                    </Field>
                  )}

                  <button
                    type="button"
                    onClick={volverAContar}
                    className="inline-flex min-h-9 items-center text-sm font-medium text-muted-foreground hover:text-foreground hover:underline"
                  >
                    ¿Se contó mal? Volver a contar
                  </button>
                </section>
              )}
            </>
          )}

          {error && (
            <p role="alert" className="rounded-xl bg-destructive/10 p-3 text-sm text-destructive">
              {error}
            </p>
          )}
        </ResponsiveModalBody>

        {/* El footer es UN botón (ver check:ui): el que corresponde a lo que
            se eligió arriba. Sin elegir nada, cerrar deja la diferencia
            abierta, y lo dice. */}
        <ResponsiveModalFooter>
          {paso === 'contar' ? (
            <Button onClick={contar} disabled={submitting || parsed === null}>
              {submitting ? 'Registrando…' : 'Registrar arqueo'}
            </Button>
          ) : !abierto ? (
            <Button onClick={closeSheet}>Listo</Button>
          ) : ya ? (
            <Button onClick={() => cerrar('corrected')} disabled={submitting || recalculando}>
              {recalculando ? 'Recalculando…' : submitting ? 'Cerrando…' : 'Cerrar el arqueo'}
            </Button>
          ) : cierre === 'explained' ? (
            <Button onClick={() => cerrar('explained')} disabled={submitting || recalculando || !motivo.trim()}>
              {recalculando ? 'Recalculando…' : submitting ? 'Guardando…' : 'Guardar la constancia'}
            </Button>
          ) : cierre === 'adjusted' ? (
            <Button onClick={() => cerrar('adjusted')} disabled={submitting || recalculando || !motivo.trim()}>
              {recalculando
                ? 'Recalculando…'
                : submitting
                  ? 'Asentando…'
                  : `Asentar ajuste de ${plata(Math.abs(diferencia))}`}
            </Button>
          ) : (
            <Button variant="secondary" onClick={closeSheet}>
              Resolver después
            </Button>
          )}
        </ResponsiveModalFooter>
      </ResponsiveModalContent>
    </ResponsiveModal>
  );
}

function Resumen({ tono, titulo, texto }: { tono: 'bien' | 'mal'; titulo: string; texto: string }) {
  const Icono = tono === 'bien' ? CheckCircle2 : AlertTriangle;
  return (
    <div className={cn('rounded-2xl p-4', tono === 'bien' ? 'bg-income/10' : 'bg-expense/10')}>
      <div className="flex items-start gap-3">
        <Icono className={cn('mt-0.5 size-5 shrink-0', tono === 'bien' ? 'text-income' : 'text-expense')} />
        <div className="min-w-0">
          <p className={cn('font-semibold tabular-nums', tono === 'bien' ? 'text-income' : 'text-expense')}>
            {titulo}
          </p>
          <p className="mt-0.5 text-sm text-muted-foreground">{texto}</p>
        </div>
      </div>
    </div>
  );
}

/**
 * Una salida posible, con lo que hace dicho en una línea.
 *
 * Antes eran tres botones sueltos ("Asentar ajuste", "Ya sé por qué",
 * "Resolver después") y no se entendía qué hacía cada uno: el más grande era
 * el de más consecuencias, y "Ya sé por qué" cerraba sin preguntar por qué.
 */
function Opcion({
  icono: Icono,
  titulo,
  texto,
  aviso,
  onClick,
  elegida,
  navega,
}: {
  icono: React.ElementType;
  titulo: string;
  texto: string;
  /** Algo que hay que saber ANTES de elegirla. */
  aviso?: string;
  onClick: () => void;
  elegida?: boolean;
  /** Lleva a otra pantalla en vez de elegirse. */
  navega?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={navega ? undefined : !!elegida}
      className={cn(
        'flex w-full items-start gap-3 rounded-xl border p-3 text-left transition-colors',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        elegida ? 'border-primary bg-primary/5' : 'border-border/60 hover:bg-muted/60'
      )}
    >
      <Icono className={cn('mt-0.5 size-4 shrink-0', elegida ? 'text-primary' : 'text-muted-foreground')} />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">{titulo}</span>
        <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">{texto}</span>
        {aviso && (
          <span className="mt-1.5 flex items-start gap-1 text-xs leading-relaxed text-warning">
            <AlertTriangle className="mt-0.5 size-3 shrink-0" />
            {aviso}
          </span>
        )}
      </span>
      {navega ? (
        <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      ) : (
        <span
          aria-hidden
          className={cn(
            'mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border',
            elegida ? 'border-primary' : 'border-muted-foreground/40'
          )}
        >
          {elegida && <span className="size-2 rounded-full bg-primary" />}
        </span>
      )}
    </button>
  );
}

function Fila({ etiqueta, valor, tono }: { etiqueta: string; valor: string; tono?: 'income' | 'expense' }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-border/60 pb-2 last:border-0">
      <dt className="text-muted-foreground">{etiqueta}</dt>
      <dd
        className={cn(
          'font-semibold tabular-nums',
          tono === 'income' && 'text-income',
          tono === 'expense' && 'text-expense'
        )}
      >
        {valor}
      </dd>
    </div>
  );
}
