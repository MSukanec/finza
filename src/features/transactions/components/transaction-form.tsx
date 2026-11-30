'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useUIStore } from '@/stores/ui-store';
import { useFinanceStore } from '@/stores/finance-store';
import {
  ResponsiveModal,
  ResponsiveModalContent,
  ResponsiveModalHeader,
  ResponsiveModalTitle,
  ResponsiveModalBody,
  ResponsiveModalFooter,
  ResponsiveModalDescription,
} from '@/components/ui/responsive-modal';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { DateInput } from '@/components/ui/date-input';
import { useAutoFoco } from '@/components/ui/autofocus';
import { Textarea } from '@/components/ui/textarea';
import { Field } from '@/components/ui/field';
import { Picker } from '@/components/ui/picker';
import { parseAmount, ofreceFechaDePago, esAjusteDeArqueo } from '@/lib/money';
import { diaDe } from '@/lib/dias';
import { AlertTriangle, Trash2 } from 'lucide-react';
import { AttachmentsField } from './attachments-field';
import { puedeCambiar } from '@/lib/autoria';
import { useGlobalDialog } from '@/components/providers/dialog-provider';
import { personName } from '@/components/ui/user-avatar';
import type { TransactionType } from '@/lib/types';

/**
 * Los cinco tipos, en un solo selector.
 *
 * Aporte y retiro van al final y aclarados: no son resultado del negocio sino
 * plata de los socios, y esa distinción es la que evita que alguien cargue un
 * aporte como si fuera una venta.
 */
const TYPES = [
  { value: 'income' as const, label: 'Ingreso' },
  { value: 'expense' as const, label: 'Egreso' },
  { value: 'transfer' as const, label: 'Transferencia' },
  { value: 'contribution' as const, label: 'Aporte', hint: 'de un socio' },
  { value: 'withdrawal' as const, label: 'Retiro', hint: 'de un socio' },
];

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export function TransactionForm() {
  const activeSheet = useUIStore((s) => s.activeSheet);
  const sheetData = useUIStore((s) => s.sheetData);
  const closeSheet = useUIStore((s) => s.closeSheet);

  const accounts = useFinanceStore((s) => s.accounts);
  const categories = useFinanceStore((s) => s.categories);
  const currencies = useFinanceStore((s) => s.currencies);
  const addTransaction = useFinanceStore((s) => s.addTransaction);
  const updateTransaction = useFinanceStore((s) => s.updateTransaction);
  const attachFiles = useFinanceStore((s) => s.attachFiles);
  const removeTransaction = useFinanceStore((s) => s.removeTransaction);
  const dialog = useGlobalDialog();

  const isEdit = activeSheet === 'edit-transaction';
  const isOpen = activeSheet === 'new-transaction' || isEdit;
  const editing = isEdit ? (sheetData?.transaction as any) : null;

  /**
   * Movimiento de otra persona: se abre para VERLO y descargar sus
   * comprobantes, no para cambiarlo. Cada uno edita lo que cargó (DB/045).
   *
   * Se abre igual, en vez de no abrirse, porque ver es un derecho de quien ve
   * el movimiento: el detalle completo y la factura son justamente lo que
   * alguien quiere mirar de un gasto que cargó otro.
   */
  const appUserId = useFinanceStore((s) => s.appUserId);
  const previewRole = useFinanceStore((s) => s.previewRole);
  const people = useFinanceStore((s) => s.people);
  const currentRole = useFinanceStore((s) => s.currentRole);
  // Un ajuste por arqueo se abre para mirarlo, no para editarlo (DB/054).
  const esAjuste = isEdit && !!editing && esAjusteDeArqueo(editing);
  const soloLectura = isEdit && !!editing && (esAjuste || !puedeCambiar(editing, appUserId, previewRole ?? currentRole));
  const autor = editing?.user_id ? people[editing.user_id] : undefined;

  /**
   * Una pata de una transferencia vieja, de las que se guardaban en dos filas
   * (antes de DB/051). Cambiar una sola pata descuadra el saldo: la otra sigue
   * ahí moviendo plata. DB/052 las fusiona; esto cubre la que haya quedado.
   */
  const pataVieja = isEdit && editing?.type === 'transfer' && !editing?.destination_account_id;

  const [type, setType] = useState<TransactionType>('expense');
  // En el teléfono no se enfoca solo: el teclado taparía el formulario
  // antes de que se llegue a ver.
  const autoFoco = useAutoFoco();
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [date, setDate] = useState(today);
  const [accountId, setAccountId] = useState('');
  const [destinationAccountId, setDestinationAccountId] = useState('');
  const [groupName, setGroupName] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [periodMonth, setPeriodMonth] = useState('');
  const [partnerId, setPartnerId] = useState('');
  // Vacío = contado. Sólo se completa cuando la plata se mueve otro día.
  const [settlesAt, setSettlesAt] = useState('');
  const [reference, setReference] = useState('');
  /** Comprobantes elegidos para un movimiento que todavía no se guardó. */
  const [pendientes, setPendientes] = useState<File[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /**
   * Inicialización.
   *
   * La clave es qué NO está en las dependencias. Antes acá estaban `categories`
   * y `sheetData`: cualquier `hydrate()` con el modal abierto —o simplemente un
   * render nuevo del store— reconstruía esos objetos y el formulario se
   * reseteaba borrando lo que el usuario venía escribiendo.
   *
   * Ahora se dispara sólo al abrir, y se identifica el movimiento por su id.
   */
  const initedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!isOpen) {
      initedFor.current = null;
      return;
    }

    const key = editing?.id ?? 'new';
    if (initedFor.current === key) return;
    initedFor.current = key;

    setError(null);
    setSubmitting(false);
    setPendientes([]);

    if (editing) {
      setType(editing.type);
      setAmount(String(editing.amount ?? ''));
      setDescription(editing.description || '');
      // El día en la zona del negocio, no el de UTC: un movimiento guardado
      // después de las 21:00 (un ajuste por arqueo lleva la hora del conteo)
      // se abría con el día siguiente, y guardarlo lo corría un día.
      setDate(editing.date ? diaDe(editing.date) : today());
      setAccountId(editing.account_id || '');
      setDestinationAccountId(editing.destination_account_id || '');
      setPeriodMonth(editing.period_month || '');
      setCategoryId(editing.category_id || '');
      setPartnerId(editing.partner_id || '');
      setSettlesAt(editing.settles_at ? diaDe(editing.settles_at) : '');
      setReference(editing.reference || '');
      setGroupName(
        categories.find((c) => c.id === editing.category_id)?.group_name || ''
      );
    } else {
      const d = sheetData ?? {};
      setType((d.type as TransactionType) || 'expense');
      setPartnerId((d.partner_id as string) || '');
      setSettlesAt('');
      setReference('');
      setAmount(d.amount != null ? String(d.amount) : '');
      setDescription((d.description as string) || '');
      setDate((d.date as string) || today());
      setPeriodMonth((d.periodMonth as string) || '');
      setCategoryId((d.categoryId as string) || '');
      setGroupName((d.groupName as string) || '');
      setDestinationAccountId('');
      // Quien abre el formulario puede sugerir la billetera (Recurrentes usa
      // la de la última vez que se pagó esa categoría).
      setAccountId((d.accountId as string) || '');
    }
  }, [isOpen, editing, sheetData, categories]);

  // ---------------------------------------------------------------- derivado
  //
  // Nada de sincronizar estado con efectos: se DERIVA en cada render. Antes,
  // al pasar de Ingreso a Gasto el grupo guardado seguía siendo uno de ingresos
  // —el Select lo mostraba tal cual— y la lista de categorías quedaba vacía.
  // Derivando, un valor que dejó de ser válido simplemente deja de usarse.

  const isTransfer = type === 'transfer';
  // Aporte y retiro: la plata es de un socio, no del negocio.
  const isEquity = type === 'contribution' || type === 'withdrawal';
  // Sólo un gasto o un ingreso tienen un comprobante de un tercero (factura,
  // ticket). Una transferencia entre billeteras propias, no.
  const conReferencia = type === 'income' || type === 'expense';

  const typeCategories = useMemo(
    () => (isTransfer || isEquity ? [] : categories.filter((c) => c.type === type)),
    [categories, type, isTransfer, isEquity]
  );

  const groups = useMemo(
    () =>
      Array.from(new Set(typeCategories.map((c) => c.group_name || 'General'))).sort((a, b) =>
        a.localeCompare(b)
      ),
    [typeCategories]
  );

  /** El grupo elegido, o el primero disponible si el guardado ya no aplica. */
  const group = groups.includes(groupName) ? groupName : (groups[0] ?? '');

  const partners = useFinanceStore((s) => s.partners);
  const partnerOptions = useMemo(
    () =>
      partners.map((p) => ({
        value: p.id,
        label: p.name,
        hint: p.ownership_pct > 0 ? `${p.ownership_pct}%` : undefined,
      })),
    [partners]
  );

  const groupCategories = useMemo(
    () =>
      typeCategories
        .filter((c) => (c.group_name || 'General') === group)
        .sort((a, b) => a.name.localeCompare(b.name)),
    [typeCategories, group]
  );

  /** La categoría elegida sólo si sigue perteneciendo al grupo vigente. */
  const category = groupCategories.find((c) => c.id === categoryId) ?? null;
  const isRecurring = category?.is_recurring ?? false;

  /**
   * Sólo las hojas.
   *
   * Una billetera con subcuentas agrupa y no recibe movimientos —la base lo
   * rechaza—, así que ofrecerla en el formulario sólo confunde: si el efectivo
   * está repartido en tres cajas, la que se elige es la caja.
   *
   * Se deriva de `parent_id` acá mismo y no de la marca `isGroup` que calcula
   * el store: así no depende de que ese cálculo haya corrido.
   */
  const sortedAccounts = useMemo(() => {
    const agrupa = new Set(accounts.map((a) => a.parent_id).filter(Boolean) as string[]);
    return accounts
      .filter((a) => !agrupa.has(a.id))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [accounts]);

  /** La primera billetera es un valor por defecto, no una elección del usuario. */
  const account =
    sortedAccounts.find((a) => a.id === accountId) ?? (isEdit ? null : sortedAccounts[0] ?? null);
  const destination = sortedAccounts.find((a) => a.id === destinationAccountId) ?? null;

  // "Se paga" sólo en un egreso desde una billetera que acepta pagos a fecha.
  const muestraPago = ofreceFechaDePago(type, account, editing?.settles_at);

  const parsedAmount = parseAmount(amount);

  // Transferir entre monedas distintas necesita una cotización que el formulario
  // todavía no pide, así que se avisa en vez de guardar algo incorrecto.
  const currencyMismatch =
    isTransfer && !!destination && !!account && destination.currency_id !== account.currency_id;

  // Las listas del formulario, ya con la moneda como texto secundario.
  // El nombre de la madre va como contexto: distingue "Efectivo › Caja fuerte"
  // de cualquier otra caja suelta que se llame parecido.
  const walletOptions = useMemo(() => {
    const nombrePadre = new Map(accounts.map((a) => [a.id, a.name]));
    return sortedAccounts
      .map((acc) => ({
        value: acc.id,
        label: acc.parent_id
          ? `${nombrePadre.get(acc.parent_id) ?? ''} › ${acc.name}`
          : acc.name,
        hint: [
          currencies.find((c) => c.id === acc.currency_id)?.code,
          // Anticipa que elegirla va a preguntar "Se paga".
          acc.allows_deferred_payment && type === 'expense' ? 'a fecha' : null,
        ]
          .filter(Boolean)
          .join(' · '),
      }));
  }, [sortedAccounts, accounts, currencies, type]);

  const groupOptions = useMemo(() => groups.map((g) => ({ value: g, label: g })), [groups]);

  const categoryOptions = useMemo(
    () => groupCategories.map((c) => ({ value: c.id, label: c.name })),
    [groupCategories]
  );

  // ---------------------------------------------------------------- guardar

  /**
   * Eliminar, desde acá.
   *
   * En el teléfono la fila no tiene acciones —son `hidden md:flex`, aparecen al
   * pasar el mouse—, así que sin esto no había ninguna forma de borrar un
   * movimiento desde un celular.
   */
  const handleDelete = async () => {
    if (!editing || soloLectura) return;
    const ok = await dialog.confirm(
      'Eliminar movimiento',
      `Se elimina "${editing.description || 'este movimiento'}". Sus comprobantes se van con él.`,
      { confirmar: 'Eliminar' }
    );
    if (!ok) return;
    await removeTransaction(editing.id);
    closeSheet();
  };

  const handleSubmit = async () => {
    if (submitting || soloLectura) return;

    if (pataVieja) {
      return setError(
        'Esta transferencia está guardada en dos movimientos, como se hacía antes. Para cambiarla, eliminá los dos y cargala de nuevo.'
      );
    }

    if (parsedAmount === null || parsedAmount <= 0) {
      return setError('Ingresá un monto mayor a cero.');
    }
    if (!account) return setError('Elegí una billetera.');
    if (isEquity && !partnerId) {
      return setError(type === 'contribution' ? 'Elegí quién aportó.' : 'Elegí quién retiró.');
    }
    if (isTransfer) {
      if (!destination) return setError('Elegí la billetera de destino.');
      if (destination.id === account.id) {
        return setError('El origen y el destino no pueden ser la misma billetera.');
      }
      if (currencyMismatch) {
        return setError('Todavía no se pueden transferir montos entre monedas distintas.');
      }
    } else if (!isEquity && !category) {
      return setError('Elegí una categoría.');
    }

    setError(null);
    setSubmitting(true);
    try {
      const payload = {
        type,
        amount: parsedAmount,
        currency_id: account.currency_id,
        // Un aporte o un retiro no lleva categoría: el plan de categorías es
        // para resultados, y esto es patrimonio.
        category_id: isTransfer || isEquity ? null : category!.id,
        partner_id: isEquity ? partnerId : null,
        // Mediodía local, igual que `date`, para que no se corra un día.
        settles_at:
          muestraPago && settlesAt ? new Date(`${settlesAt}T12:00:00`).toISOString() : null,
        // Mismo criterio que la fecha de pago: sólo donde hay un comprobante de
        // por medio. Una transferencia entre billeteras propias no tiene factura.
        reference: conReferencia ? reference.trim() || null : null,
        account_id: account.id,
        destination_account_id: isTransfer ? destination!.id : null,
        description: description.trim() || defaultDescription(type),
        // Mediodía local, no medianoche: 'YYYY-MM-DD' con new Date() se lee como
        // medianoche UTC y en GMT-3 el movimiento caía un día antes.
        date: new Date(`${date}T12:00:00`).toISOString(),
        period_month: !isTransfer && !isEquity && isRecurring && periodMonth ? periodMonth : undefined,
      };

      if (isEdit && editing) {
        await updateTransaction(editing.id, payload);
      } else {
        const id = await addTransaction(payload);
        // Sin await: el modal cierra ya y los archivos terminan de subir con la
        // lista a la vista, marcados como "subiendo". `attachFiles` espera sola
        // a que el movimiento exista en la base.
        if (pendientes.length) void attachFiles(id, pendientes);
      }

      closeSheet();
    } catch (e: any) {
      setError(e?.message || 'No se pudo guardar el movimiento.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ResponsiveModal open={isOpen} onOpenChange={(open) => !open && closeSheet()}>
      <ResponsiveModalContent>
        <ResponsiveModalHeader>
          <ResponsiveModalTitle>
            {soloLectura ? 'Movimiento' : isEdit ? 'Editar movimiento' : 'Nuevo movimiento'}
          </ResponsiveModalTitle>
          {soloLectura && (
            <ResponsiveModalDescription>
              {esAjuste
                ? 'Ajuste por arqueo: mueve el saldo pero no cuenta en el resultado. No se edita ni se borra; si estaba mal, volvé a contar la billetera y ajustá de nuevo.'
                : `Lo cargó ${personName(autor)}. Sólo quien lo cargó puede cambiarlo.`}
            </ResponsiveModalDescription>
          )}
        </ResponsiveModalHeader>

        <ResponsiveModalBody className="space-y-2">
          {/* Un `fieldset disabled` nativo bloquea TODOS los controles de adentro
              —inputs, desplegables, botones— sin tener que acordarse de cada uno:
              un campo nuevo agregado mañana queda bloqueado solo.
              `!opacity-100` porque se está leyendo, no es un campo apagado: el
              texto gris al 50% no se lee.
              Los comprobantes van AFUERA: abrir y descargar sigue andando. */}
          <fieldset
            disabled={soloLectura}
            className="min-w-0 space-y-2 [&_:disabled]:cursor-default [&_:disabled]:!opacity-100"
          >
          {/* El orden sigue cómo se piensa un gasto y qué depende de qué:
              la fecha casi nunca se toca; el tipo decide qué campos hay; la
              billetera decide si aparece "Se paga" (DB/046), así que va
              pegado debajo de ella y no arriba —cambiar de billetera no hace
              aparecer ni desaparecer nada por encima de donde se está tocando—;
              recién después la clasificación. */}
          <Field label="Fecha" htmlFor="tx-fecha">
            <DateInput id="tx-fecha" value={date} onChange={setDate} />
          </Field>

          <Field label="Tipo">
            <Picker
              value={type}
              onValueChange={(v) => {
                const nuevo = v as TransactionType;
                setType(nuevo);
                // Cada tipo usa campos distintos: lo que deja de aplicar se
                // limpia, para no guardar un destino o una categoría de un
                // tipo anterior.
                if (nuevo !== 'transfer') setDestinationAccountId('');
                if (nuevo === 'transfer' || nuevo === 'contribution' || nuevo === 'withdrawal') {
                  setCategoryId('');
                }
                if (nuevo !== 'contribution' && nuevo !== 'withdrawal') setPartnerId('');
                if (nuevo !== 'expense') setSettlesAt('');
              }}
              options={TYPES}
              searchable={false}
            />
          </Field>

          <Field label={isTransfer ? 'Desde' : 'Billetera'}>
            <Picker
              value={account?.id}
              onValueChange={setAccountId}
              options={walletOptions}
              placeholder="Elegir billetera"
            />
          </Field>

          {isTransfer && (
            <Field label="Hasta">
              <Picker
                value={destination?.id}
                onValueChange={setDestinationAccountId}
                options={walletOptions.filter((o) => o.value !== account?.id)}
                placeholder="Elegir billetera"
              />
            </Field>
          )}

          {/* La segunda fecha: la del cheque o el pago a cuenta. Cuándo
              aparece, en `muestraPago`. */}
          {muestraPago && (
            <Field label="Se paga" htmlFor="tx-pago">
              {/* Vacío es contado: el placeholder lo dice. Para volver a
                  contado se borra la fecha desde el calendario.
                  Sin `min`: pagar por adelantado existe. En los datos hay un
                  servicio de mayo pagado en marzo por $666.000. */}
              <DateInput id="tx-pago" value={settlesAt} onChange={setSettlesAt} placeholder="Contado" />
            </Field>
          )}

          {/* Monto. Texto y no number: un input numérico rechaza la coma, así
              que "1.234,56" quedaba vacío. Se parsea con parseAmount. */}
          <Field label="Monto" htmlFor="tx-monto">
            <Input
              id="tx-monto"
              type="text"
              inputMode="decimal"
              autoComplete="off"
              placeholder="0,00"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleSubmit()}
              className="font-semibold tabular-nums"
              autoFocus={autoFoco}
            />
          </Field>

          {isEquity && (
            <Field
              label={type === 'contribution' ? 'Aporta' : 'Retira'}
              error={partners.length === 0 ? 'Todavía no cargaste socios.' : null}
            >
              <Picker
                value={partnerId}
                onValueChange={setPartnerId}
                options={partnerOptions}
                placeholder="Elegir socio"
                emptyMessage="No hay socios cargados"
              />
            </Field>
          )}

          {!isTransfer && !isEquity && (
            <>
              <Field label="Macrogrupo">
                <Picker
                  value={group}
                  onValueChange={(v) => {
                    setGroupName(v);
                    setCategoryId(''); // el grupo cambió: la categoría anterior ya no aplica
                    setPeriodMonth('');
                  }}
                  options={groupOptions}
                  placeholder="Sin grupos"
                />
              </Field>

              <Field label="Categoría">
                <Picker
                  value={category?.id}
                  onValueChange={setCategoryId}
                  options={categoryOptions}
                  placeholder="Elegir"
                />
              </Field>
            </>
          )}

          {isRecurring && !isTransfer && !isEquity && (
            <Field label="Período" htmlFor="tx-periodo">
              <DateInput id="tx-periodo" type="month" value={periodMonth} onChange={setPeriodMonth} />
            </Field>
          )}

          <Field label="Descripción" htmlFor="tx-desc">
            <Textarea
              id="tx-desc"
              placeholder={isTransfer ? 'Motivo' : '¿En qué fue?'}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              // Enter hace salto de línea; se guarda con Ctrl/Cmd + Enter.
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  handleSubmit();
                }
              }}
              maxRows={4}
            />
          </Field>

          {conReferencia && (
            <Field label="Referencia" htmlFor="tx-ref">
              <Input
                id="tx-ref"
                placeholder="FC 1083"
                autoComplete="off"
                value={reference}
                onChange={(e) => setReference(e.target.value)}
              />
            </Field>
          )}

          </fieldset>

          {/* En todos los tipos: una transferencia también tiene su captura. */}
          {isEdit && editing ? (
            <AttachmentsField transactionId={editing.id} soloLectura={soloLectura} />
          ) : (
            <AttachmentsField pendientes={pendientes} onPendientesChange={setPendientes} />
          )}

          {isEquity && (
            <p className="px-1 text-xs text-muted-foreground">
              {type === 'contribution'
                ? 'Un aporte suma a la caja pero no es un ingreso del negocio: no entra al resultado del mes.'
                : 'Un retiro saca plata de la caja pero no es un gasto del negocio: no entra al resultado del mes.'}
            </p>
          )}

          {isTransfer && currencyMismatch && (
            <p className="flex items-start gap-1.5 rounded-xl bg-warning/10 p-2.5 text-xs text-warning">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              Son monedas distintas. Todavía no se puede convertir en la transferencia:
              registralo como un gasto y un ingreso por separado.
            </p>
          )}

          {groups.length === 0 && !isTransfer && !isEquity && (
            <p className="px-1 text-xs text-muted-foreground">
              No tenés categorías de {type === 'income' ? 'ingreso' : 'gasto'}. Creá una desde
              Categorías.
            </p>
          )}

          {error && (
            <p role="alert" className="rounded-xl bg-destructive/10 p-3 text-sm text-destructive">
              {error}
            </p>
          )}
        </ResponsiveModalBody>

        {/* Eliminar va en el cuerpo y no en el pie: el pie es UN botón, el de
            la acción principal. */}
        {isEdit && !soloLectura && (
          <div className="shrink-0 border-t border-border/60 px-4 py-2">
            <button
              type="button"
              onClick={() => void handleDelete()}
              className="flex min-h-11 w-full items-center justify-center gap-1.5 rounded-xl text-sm font-medium text-destructive transition-colors hover:bg-destructive/10"
            >
              <Trash2 className="size-4" />
              Eliminar movimiento
            </button>
          </div>
        )}

        <ResponsiveModalFooter>
          {soloLectura ? (
            <Button variant="secondary" onClick={closeSheet}>
              Cerrar
            </Button>
          ) : (
            <Button onClick={handleSubmit} disabled={submitting}>
              {submitting ? 'Guardando…' : isEdit ? 'Guardar cambios' : 'Guardar movimiento'}
            </Button>
          )}
        </ResponsiveModalFooter>
      </ResponsiveModalContent>
    </ResponsiveModal>
  );
}

function defaultDescription(type: TransactionType): string {
  const etiquetas: Record<TransactionType, string> = {
    income: 'Ingreso',
    expense: 'Gasto',
    transfer: 'Transferencia',
    contribution: 'Aporte',
    withdrawal: 'Retiro',
  };
  return etiquetas[type] ?? 'Movimiento';
}
