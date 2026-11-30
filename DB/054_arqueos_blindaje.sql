-- 054 · Arqueos: lo que encontró la revisión independiente de DB/053
--
-- 2026-11-30, mismo día que DB/053. Una revisión hecha por otro agente, sin
-- ver mi razonamiento, encontró seis agujeros. Todos reales:
--
-- 1. UN AJUSTE SE PODÍA CONVERTIR EN UN GASTO ESCONDIDO. El trigger de DB/053
--    sólo miraba la columna `reconciliation_id`. Un socio podía editar un
--    ajuste existente (monto, tipo, categoría, billetera) y quedaba un gasto de
--    cualquier monto fuera del resultado, o darlo de baja —o borrarlo con un
--    DELETE, que la política de `transactions` permite— y el arqueo seguía
--    diciendo "ajustado". Ahora un ajuste no se edita ni se borra desde la app:
--    si estaba mal, se vuelve a contar y se ajusta de nuevo, que es como se
--    corrige un asiento (con otro asiento, no tachando el primero).
--
-- 2. LO QUE SE VE ES LO QUE SE ASIENTA. Mientras la app recargaba, el botón
--    podía decir "Asentar ajuste de $X" y la base asentar otro monto.
--    `resolver_arqueo` recibe la diferencia que la persona vio y se niega si
--    ya no es esa.
--
-- 3. FUSIONAR O VACIAR CAMBIA EL SENTIDO DE UN ARQUEO. Al fusionar dos
--    billeteras, la diferencia abierta de la que queda pasaba a compararse
--    contra la suma de las dos, y "ajustar" borraba la plata fusionada. Al
--    vaciar el espacio, el esperado pasaba a cero y "ajustar" asentaba todo lo
--    contado; al restaurar, esa plata contaba dos veces. Ahora las tres cosas
--    cierran las diferencias abiertas, y `wallets.arqueos_validos_desde` dice
--    desde cuándo un conteo verifica el saldo actual: lo de antes ya no.
--
-- 4. `reconciliation_summary` LE DECÍA A CUALQUIERA EL NOMBRE DE UNA BILLETERA.
--    Es SECURITY DEFINER, se podía llamar por la API (incluso sin sesión) y
--    leía `wallets.name` de cualquier uuid. Sólo la usa `log_activity`, que
--    corre como su dueño: nadie más necesita ejecutarla.
--
-- 5. CLONAR UN ESPACIO DABA SALDOS DISTINTOS. No copiaba la fecha de pago (los
--    cheques se descontaban el día de emisión), ni las subcuentas, ni los
--    arqueos, así que los ajustes del clon contaban como resultado; además
--    revivía billeteras y categorías dadas de baja. Ahora corre como función
--    de la base (los arqueos sólo se escriben así) y `check:arqueos` compara
--    los saldos del clon contra el original, billetera por billetera.
--
-- (El sexto, una transferencia de una billetera a sí misma que aparecía como
-- pista, era del lado de la app: src/lib/arqueo.ts.)
--
-- Correr con --tx. Se puede volver a correr.

-- ======================================================================= desde cuándo vale un conteo

ALTER TABLE public.wallets
    ADD COLUMN IF NOT EXISTS arqueos_validos_desde timestamp with time zone;

COMMENT ON COLUMN public.wallets.arqueos_validos_desde IS
    'Los conteos de antes de este momento no verifican el saldo actual: la billetera recibió los movimientos de otra, o el espacio se vació o se restauró (DB/054). NULL: valen todos.';

-- ======================================================================= un ajuste no se toca

-- Reemplaza al de DB/053. Ahora mira TODA la fila, y también el DELETE.
--
-- No es SECURITY DEFINER a propósito: desde la app `current_user` es
-- 'authenticated'; dentro de una función de la base (resolver, vaciar,
-- restaurar, borrar billetera, clonar) es su dueño, y esas sí pueden.
CREATE OR REPLACE FUNCTION public.check_ajuste_de_arqueo()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    IF current_user NOT IN ('authenticated', 'anon') THEN
        RETURN COALESCE(NEW, OLD);
    END IF;

    IF TG_OP = 'INSERT' THEN
        IF NEW.reconciliation_id IS NOT NULL THEN
            RAISE EXCEPTION 'Un ajuste por arqueo sólo lo asienta el arqueo';
        END IF;
        RETURN NEW;
    END IF;

    IF TG_OP = 'DELETE' THEN
        IF OLD.reconciliation_id IS NOT NULL THEN
            RAISE EXCEPTION 'Un ajuste por arqueo no se borra: si estaba mal, volvé a contar y ajustá de nuevo';
        END IF;
        RETURN OLD;
    END IF;

    IF NEW.reconciliation_id IS DISTINCT FROM OLD.reconciliation_id THEN
        RAISE EXCEPTION 'No se puede cambiar de qué arqueo es un ajuste';
    END IF;

    -- Lo que se puede tocar de un ajuste es lo que no cambia ni la plata ni
    -- qué es: la descripción, el comprobante, la marca de revisión.
    IF OLD.reconciliation_id IS NOT NULL AND (
           NEW.amount, NEW.type, NEW.wallet_id, NEW.destination_wallet_id, NEW.currency_code,
           NEW.exchange_rate, NEW.date, NEW.settles_at, NEW.deleted_at, NEW.category_id,
           NEW.partner_id, NEW.workspace_id, NEW.user_id
       ) IS DISTINCT FROM (
           OLD.amount, OLD.type, OLD.wallet_id, OLD.destination_wallet_id, OLD.currency_code,
           OLD.exchange_rate, OLD.date, OLD.settles_at, OLD.deleted_at, OLD.category_id,
           OLD.partner_id, OLD.workspace_id, OLD.user_id
       ) THEN
        RAISE EXCEPTION 'Un ajuste por arqueo no se edita: si estaba mal, volvé a contar y ajustá de nuevo';
    END IF;

    RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS transactions_ajuste_de_arqueo ON public.transactions;
CREATE TRIGGER transactions_ajuste_de_arqueo
    BEFORE INSERT OR UPDATE OR DELETE ON public.transactions
    FOR EACH ROW EXECUTE FUNCTION public.check_ajuste_de_arqueo();

-- ======================================================================= resolver lo que se vio

DROP FUNCTION IF EXISTS public.resolver_arqueo(uuid, text, text);

-- Igual que DB/053 más `diferencia_vista`: la que tenía la pantalla al tocar
-- el botón. Si la diferencia de la base es otra, no se cierra nada y se dice
-- cuál es. NULL la saltea (scripts y pruebas).
CREATE OR REPLACE FUNCTION public.resolver_arqueo(
    arqueo uuid,
    resolucion text,
    motivo text DEFAULT NULL::text,
    diferencia_vista numeric DEFAULT NULL::numeric
)
 RETURNS public.wallet_reconciliations
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    r        public.wallet_reconciliations%ROWTYPE;
    v_w      public.wallets%ROWTYPE;
    v_me     uuid := public.current_user_id();
    v_motivo text := NULLIF(btrim(motivo), '');
    v_esp    numeric;
    v_dif    numeric;
    v_tipo   text;
    v_nombre text;
    v_grupo  uuid;
    v_cat    uuid;
    v_tx     uuid;
BEGIN
    SELECT * INTO r FROM public.wallet_reconciliations WHERE id = arqueo AND deleted_at IS NULL;
    IF NOT FOUND OR NOT public.can_see_all(r.workspace_id) THEN
        RAISE EXCEPTION 'El arqueo no existe o no tenés acceso';
    END IF;
    IF v_me IS NULL THEN
        RAISE EXCEPTION 'No hay sesión activa';
    END IF;
    IF resolucion IS NULL OR resolucion NOT IN ('corrected', 'explained', 'adjusted') THEN
        RAISE EXCEPTION 'Forma de resolver desconocida: %', resolucion;
    END IF;
    IF length(v_motivo) > 1000 THEN
        RAISE EXCEPTION 'El motivo es demasiado largo (máximo 1000 caracteres)';
    END IF;

    -- El mismo candado que al contar, y después la fila: dos socios que tocan
    -- a la vez no asientan dos ajustes, y nadie cuenta esa caja en el medio.
    PERFORM pg_advisory_xact_lock(hashtextextended('arqueo:' || r.wallet_id::text, 0));
    SELECT * INTO r FROM public.wallet_reconciliations WHERE id = arqueo FOR UPDATE;

    IF r.status <> 'pending' THEN
        RAISE EXCEPTION '%', CASE
            WHEN r.resolution = 'superseded' THEN 'Este arqueo ya no está abierto: lo reemplazó un conteo más nuevo'
            WHEN r.status = 'matched'        THEN 'Este arqueo cuadró: no hay nada que resolver'
            ELSE 'Este arqueo ya se resolvió'
        END;
    END IF;

    SELECT * INTO v_w FROM public.wallets WHERE id = r.wallet_id AND deleted_at IS NULL;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'La billetera de este arqueo ya no existe';
    END IF;

    v_esp := public.wallet_expected_balance(r.wallet_id, r.counted_at);
    v_dif := r.counted_amount - v_esp;

    -- Lo que la persona vio es lo que se asienta.
    IF diferencia_vista IS NOT NULL AND abs(v_dif - diferencia_vista) >= 0.01 THEN
        RAISE EXCEPTION 'La diferencia cambió mientras lo mirabas: ahora %. Revisala antes de cerrar',
            CASE WHEN abs(v_dif) < 0.01 THEN 'cuadra'
                 ELSE CASE WHEN v_dif > 0 THEN 'sobran $' ELSE 'faltan $' END
                      || translate(to_char(abs(v_dif), 'FM999,999,999,990.00'), ',.', '.,')
            END;
    END IF;

    IF resolucion = 'corrected' THEN
        IF abs(v_dif) >= 0.01 THEN
            -- En formato argentino: este mensaje lo lee la persona en pantalla.
            RAISE EXCEPTION 'Todavía no cuadra: % $%',
                CASE WHEN v_dif > 0 THEN 'sobran' ELSE 'faltan' END,
                translate(to_char(abs(v_dif), 'FM999,999,999,990.00'), ',.', '.,');
        END IF;
    ELSE
        IF abs(v_dif) < 0.01 THEN
            RAISE EXCEPTION 'Ya cuadra: con los movimientos de hoy no queda diferencia';
        END IF;
        IF v_motivo IS NULL THEN
            RAISE EXCEPTION 'Escribí el motivo: queda registrado junto al arqueo';
        END IF;
    END IF;

    IF resolucion = 'adjusted' THEN
        v_tipo   := CASE WHEN v_dif > 0 THEN 'income' ELSE 'expense' END;
        v_nombre := CASE WHEN v_dif > 0 THEN 'Sobrante de arqueo' ELSE 'Faltante de arqueo' END;

        -- La categoría sólo dice qué es. Lo que lo saca del resultado es
        -- `reconciliation_id`, no el nombre: un nombre se cambia.
        SELECT id INTO v_grupo FROM public.category_groups
         WHERE workspace_id = r.workspace_id AND lower(name) = 'ajustes' AND deleted_at IS NULL
         ORDER BY created_at LIMIT 1;
        IF v_grupo IS NULL THEN
            INSERT INTO public.category_groups (user_id, workspace_id, name, is_system)
            VALUES (v_me, r.workspace_id, 'Ajustes', false)
            RETURNING id INTO v_grupo;
        END IF;

        SELECT id INTO v_cat FROM public.categories
         WHERE workspace_id = r.workspace_id AND group_id = v_grupo
           AND type = v_tipo::public.category_type
           AND lower(name) = lower(v_nombre) AND deleted_at IS NULL
         ORDER BY created_at LIMIT 1;
        IF v_cat IS NULL THEN
            INSERT INTO public.categories (user_id, workspace_id, group_id, group_name, name, type, is_recurring)
            VALUES (v_me, r.workspace_id, v_grupo, 'Ajustes', v_nombre, v_tipo::public.category_type, false)
            RETURNING id INTO v_cat;
        END IF;

        -- Con la fecha del conteo: el faltante o sobrante existía ese día.
        INSERT INTO public.transactions
            (user_id, workspace_id, wallet_id, category_id, type, amount, currency_code,
             description, date, status, is_checkpoint, reconciliation_id)
        VALUES
            (v_me, r.workspace_id, r.wallet_id, v_cat, v_tipo::public.transaction_type, abs(v_dif),
             upper(v_w.currency_code),
             'Ajuste por arqueo del ' || to_char(public.dia_local(r.counted_at), 'DD/MM/YYYY'),
             r.counted_at, 'reviewed', false, r.id)
        RETURNING id INTO v_tx;
    END IF;

    UPDATE public.wallet_reconciliations
       SET status = 'resolved',
           resolution = resolucion,
           adjustment_transaction_id = v_tx,
           resolution_note = v_motivo,
           resolved_expected_amount = v_esp,
           resolved_by = v_me,
           resolved_at = now()
     WHERE id = r.id
    RETURNING * INTO r;

    RETURN r;
END;
$function$;

REVOKE ALL ON FUNCTION public.resolver_arqueo(uuid, text, text, numeric) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.resolver_arqueo(uuid, text, text, numeric) TO authenticated;

-- ======================================================================= fusionar billeteras

-- Igual que DB/053, con dos cambios: se cierran las diferencias abiertas de
-- LAS DOS billeteras (la de la que queda pasaría a compararse contra la suma),
-- y los conteos anteriores dejan de verificar el saldo de la que queda.
CREATE OR REPLACE FUNCTION public.borrar_billetera(billetera uuid, reemplazo uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_w    public.wallets%ROWTYPE;
    v_dest public.wallets%ROWTYPE;
    v_uso  jsonb;
BEGIN
    SELECT * INTO v_w FROM public.wallets WHERE id = billetera AND deleted_at IS NULL;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Billetera no encontrada';
    END IF;

    -- También verifica el acceso.
    v_uso := public.uso_de_billetera(billetera);

    IF reemplazo IS NULL THEN
        IF (v_uso->>'total')::int > 0 THEN
            RAISE EXCEPTION 'La billetera "%" está en uso: elegí con cuál reemplazarla', v_w.name;
        END IF;
    ELSE
        SELECT * INTO v_dest FROM public.wallets WHERE id = reemplazo AND deleted_at IS NULL;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'La billetera de reemplazo no existe';
        END IF;
        IF v_dest.id = v_w.id THEN
            RAISE EXCEPTION 'Una billetera no se puede reemplazar por sí misma';
        END IF;
        IF v_dest.workspace_id <> v_w.workspace_id THEN
            RAISE EXCEPTION 'La billetera de reemplazo es de otro espacio';
        END IF;
        IF v_dest.currency_code <> v_w.currency_code THEN
            RAISE EXCEPTION 'No se puede reemplazar una billetera en % por una en %: los saldos no se pueden sumar',
                v_w.currency_code, v_dest.currency_code;
        END IF;
        -- Una billetera que agrupa no recibe movimientos (DB/037): la base los
        -- rechazaría de a uno y quedaría todo a medias.
        IF EXISTS (SELECT 1 FROM public.wallets h WHERE h.parent_id = v_dest.id AND h.deleted_at IS NULL) THEN
            RAISE EXCEPTION 'La billetera "%" agrupa subcuentas y no recibe movimientos: elegí una de sus cajas', v_dest.name;
        END IF;

        -- Nadie cuenta ninguna de las dos mientras se fusionan.
        PERFORM pg_advisory_xact_lock(hashtextextended('arqueo:' || billetera::text, 0));
        PERFORM pg_advisory_xact_lock(hashtextextended('arqueo:' || reemplazo::text, 0));

        UPDATE public.transactions SET wallet_id = reemplazo WHERE wallet_id = billetera;
        -- Lo que recibía por transferencia lo recibe ahora la que la reemplaza
        -- (DB/051). Si la transferencia era entre las dos, queda de una
        -- billetera a sí misma: no mueve plata, igual que antes de fusionarlas.
        UPDATE public.transactions SET destination_wallet_id = reemplazo WHERE destination_wallet_id = billetera;

        -- DB/054: las diferencias abiertas de las dos se cierran como
        -- reemplazadas. Ninguna sigue teniendo sentido contra la suma.
        UPDATE public.wallet_reconciliations
           SET status = 'resolved', resolution = 'superseded',
               resolved_by = public.current_user_id(), resolved_at = now()
         WHERE wallet_id IN (billetera, reemplazo) AND status = 'pending' AND deleted_at IS NULL;
        UPDATE public.wallet_reconciliations SET wallet_id = reemplazo WHERE wallet_id = billetera;
        UPDATE public.import_rules SET wallet_id = reemplazo WHERE wallet_id = billetera;

        -- La plata que había antes del primer movimiento sigue existiendo. Y
        -- lo que se contó antes ya no verifica este saldo, que es otro.
        UPDATE public.wallets
           SET initial_balance = initial_balance + v_w.initial_balance,
               arqueos_validos_desde = now()
         WHERE id = reemplazo;
    END IF;

    -- Las subcuentas quedan sueltas, con su saldo. Va después de mover los
    -- movimientos: si la que reemplaza fuera una de ellas, primero recibe y
    -- después deja de colgar de la que se borra.
    UPDATE public.wallets SET parent_id = NULL WHERE parent_id = billetera;

    UPDATE public.wallets SET deleted_at = now() WHERE id = billetera;

    RETURN v_uso;
END;
$function$;

-- ======================================================================= vaciar y restaurar

-- Igual que DB/033, más: las diferencias abiertas se cierran (contra un
-- esperado de cero, "ajustar" asentaba todo lo contado) y los conteos de
-- antes dejan de verificar.
CREATE OR REPLACE FUNCTION public.vaciar_espacio(ws uuid, motivo text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_id     uuid;
    v_saldos jsonb;
    v_filas  integer;
BEGIN
    IF NOT public.is_workspace_owner(ws) THEN
        RAISE EXCEPTION 'Solo el administrador del espacio puede vaciarlo';
    END IF;

    PERFORM set_config('app.silenciar_historial', 'on', true);

    SELECT coalesce(jsonb_agg(jsonb_build_object('wallet_id', id, 'initial_balance', initial_balance)), '[]'::jsonb)
      INTO v_saldos
      FROM public.wallets
     WHERE workspace_id = ws AND deleted_at IS NULL AND initial_balance <> 0;

    INSERT INTO public.purges (workspace_id, user_id, reason, balances)
    VALUES (ws, public.current_user_id(), nullif(btrim(coalesce(motivo, '')), ''), v_saldos)
    RETURNING id INTO v_id;

    UPDATE public.transactions
       SET deleted_at = now(), purge_id = v_id
     WHERE workspace_id = ws AND deleted_at IS NULL;
    GET DIAGNOSTICS v_filas = ROW_COUNT;

    UPDATE public.wallets
       SET initial_balance = 0
     WHERE workspace_id = ws AND deleted_at IS NULL AND initial_balance <> 0;

    -- DB/054.
    UPDATE public.wallet_reconciliations
       SET status = 'resolved', resolution = 'superseded',
           resolved_by = public.current_user_id(), resolved_at = now()
     WHERE workspace_id = ws AND status = 'pending' AND deleted_at IS NULL;
    UPDATE public.wallets SET arqueos_validos_desde = now()
     WHERE workspace_id = ws AND deleted_at IS NULL;

    UPDATE public.purges SET transactions_count = v_filas WHERE id = v_id;

    RETURN v_id;
END;
$function$;

-- Igual que DB/033, más lo mismo que al vaciar: los saldos vuelven a cambiar,
-- así que lo contado mientras estaba vacío tampoco verifica nada.
CREATE OR REPLACE FUNCTION public.restaurar_purga(purga uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_ws    uuid;
    v_hecho timestamptz;
    v_filas integer;
BEGIN
    SELECT workspace_id, restored_at INTO v_ws, v_hecho FROM public.purges WHERE id = purga;

    IF v_ws IS NULL OR NOT public.is_workspace_owner(v_ws) THEN
        RAISE EXCEPTION 'El vaciado no existe, o solo el administrador puede deshacerlo';
    END IF;
    IF v_hecho IS NOT NULL THEN
        RAISE EXCEPTION 'Ese vaciado ya se restauró el %', v_hecho::date;
    END IF;

    PERFORM set_config('app.silenciar_historial', 'on', true);

    UPDATE public.transactions
       SET deleted_at = NULL
     WHERE purge_id = purga AND deleted_at IS NOT NULL;
    GET DIAGNOSTICS v_filas = ROW_COUNT;

    UPDATE public.wallets w
       SET initial_balance = (b.valor->>'initial_balance')::numeric
      FROM (SELECT jsonb_array_elements(balances) AS valor FROM public.purges WHERE id = purga) b
     WHERE w.id = (b.valor->>'wallet_id')::uuid;

    -- DB/054.
    UPDATE public.wallet_reconciliations
       SET status = 'resolved', resolution = 'superseded',
           resolved_by = public.current_user_id(), resolved_at = now()
     WHERE workspace_id = v_ws AND status = 'pending' AND deleted_at IS NULL;
    UPDATE public.wallets SET arqueos_validos_desde = now()
     WHERE workspace_id = v_ws AND deleted_at IS NULL;

    UPDATE public.purges SET restored_at = now() WHERE id = purga;

    RETURN v_filas;
END;
$function$;

-- ======================================================================= el resumen del historial

-- Sólo la llama `log_activity`, que es SECURITY DEFINER y corre como su
-- dueño: no necesita que nadie más pueda ejecutarla.
REVOKE ALL ON FUNCTION public.reconciliation_summary(jsonb, text) FROM public, anon, authenticated;

-- ======================================================================= clonar

-- Pasa a SECURITY DEFINER: los arqueos sólo se escriben desde funciones de la
-- base, y sin ellos los ajustes del clon contaban como resultado. La guardia
-- es la misma de antes: hay que ver el espacio entero para clonarlo, y el
-- espacio nuevo queda a nombre de quien clona (`handle_new_workspace`).
--
-- Además copia lo que antes se perdía y cambiaba los saldos: la fecha de pago,
-- las subcuentas, los pagos a fecha, las bajas. Y los socios: sin ellos, clonar
-- un espacio con aportes o retiros FALLABA siempre (`transactions_socio_coherente`
-- exige socio en un aporte), y Samurai no se podía clonar. Lo encontró
-- `check:arqueos` al probar el clon.
CREATE OR REPLACE FUNCTION public.clone_workspace(source_ws uuid, new_name text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_user UUID;
    v_new  UUID;
BEGIN
    v_user := public.current_user_id();
    IF v_user IS NULL THEN RAISE EXCEPTION 'Usuario no encontrado'; END IF;

    IF NOT public.can_see_all(source_ws) THEN
        RAISE EXCEPTION 'Espacio de origen no encontrado';
    END IF;

    INSERT INTO public.workspaces (user_id, name) VALUES (v_user, new_name) RETURNING id INTO v_new;

    CREATE TEMP TABLE _gmap ON COMMIT DROP AS
        SELECT id AS old_id, gen_random_uuid() AS new_id
        FROM public.category_groups WHERE workspace_id = source_ws;
    CREATE TEMP TABLE _cmap ON COMMIT DROP AS
        SELECT id AS old_id, gen_random_uuid() AS new_id
        FROM public.categories WHERE workspace_id = source_ws;
    CREATE TEMP TABLE _wmap ON COMMIT DROP AS
        SELECT id AS old_id, gen_random_uuid() AS new_id
        FROM public.wallets WHERE workspace_id = source_ws;
    CREATE TEMP TABLE _tmap ON COMMIT DROP AS
        SELECT id AS old_id, gen_random_uuid() AS new_id
        FROM public.transactions WHERE workspace_id = source_ws;
    CREATE TEMP TABLE _pmap ON COMMIT DROP AS
        SELECT id AS old_id, gen_random_uuid() AS new_id
        FROM public.partners WHERE workspace_id = source_ws;
    CREATE TEMP TABLE _rmap ON COMMIT DROP AS
        SELECT id AS old_id, gen_random_uuid() AS new_id
        FROM public.wallet_reconciliations WHERE workspace_id = source_ws;

    INSERT INTO public.category_groups (id, user_id, name, is_system, workspace_id, deleted_at)
        SELECT m.new_id, v_user, g.name, g.is_system, v_new, g.deleted_at
        FROM public.category_groups g JOIN _gmap m ON m.old_id = g.id;

    INSERT INTO public.categories (id, user_id, name, type, group_name, group_id, is_recurring, workspace_id, deleted_at)
        SELECT cm.new_id, v_user, c.name, c.type, c.group_name,
               COALESCE(gm.new_id, c.group_id), c.is_recurring, v_new, c.deleted_at
        FROM public.categories c
        JOIN _cmap cm ON cm.old_id = c.id
        LEFT JOIN _gmap gm ON gm.old_id = c.group_id;

    INSERT INTO public.partners (id, workspace_id, user_id, name, ownership_pct, notes, joined_at, deleted_at)
        SELECT pm.new_id, v_new, p.user_id, p.name, p.ownership_pct, p.notes, p.joined_at, p.deleted_at
        FROM public.partners p JOIN _pmap pm ON pm.old_id = p.id;

    -- Primero sin madre y después se cuelgan: `check_wallet_depth` mira que la
    -- madre exista, y en un solo INSERT puede no existir todavía.
    INSERT INTO public.wallets
        (id, user_id, name, type, currency_code, bank_name, initial_balance, workspace_id,
         is_default, allows_deferred_payment, arqueos_validos_desde, deleted_at)
        SELECT wm.new_id, v_user, w.name, w.type, w.currency_code, w.bank_name, w.initial_balance, v_new,
               w.is_default, w.allows_deferred_payment, w.arqueos_validos_desde, w.deleted_at
        FROM public.wallets w JOIN _wmap wm ON wm.old_id = w.id;
    UPDATE public.wallets nw
       SET parent_id = pm.new_id
      FROM public.wallets ow
      JOIN _wmap wm ON wm.old_id = ow.id
      JOIN _wmap pm ON pm.old_id = ow.parent_id
     WHERE nw.id = wm.new_id;

    -- Los arqueos, antes que los movimientos: el ajuste apunta a su arqueo.
    INSERT INTO public.wallet_reconciliations
        (id, workspace_id, wallet_id, user_id, counted_at, counted_amount, expected_amount, status,
         resolution, note, resolution_note, resolved_expected_amount, resolved_by, resolved_at, deleted_at)
        SELECT rm.new_id, v_new, wm.new_id, v_user, r.counted_at, r.counted_amount, r.expected_amount, r.status,
               r.resolution, r.note, r.resolution_note, r.resolved_expected_amount,
               CASE WHEN r.resolved_by IS NULL THEN NULL ELSE v_user END, r.resolved_at, r.deleted_at
        FROM public.wallet_reconciliations r
        JOIN _rmap rm ON rm.old_id = r.id
        JOIN _wmap wm ON wm.old_id = r.wallet_id;

    INSERT INTO public.transactions
        (id, user_id, wallet_id, destination_wallet_id, category_id, type, amount, currency_code, exchange_rate,
         description, date, settles_at, reference, status, related_transaction_id, invoiced_at, import_batch,
         deleted_at, is_checkpoint, period_month, workspace_id, reconciliation_id, partner_id)
        SELECT tm.new_id, v_user, wm.new_id, wd.new_id, cm.new_id, t.type, t.amount, t.currency_code, t.exchange_rate,
               t.description, t.date, t.settles_at, t.reference, t.status, NULL, t.invoiced_at, t.import_batch,
               t.deleted_at, t.is_checkpoint, t.period_month, v_new, rm.new_id, pp.new_id
        FROM public.transactions t
        JOIN _tmap tm ON tm.old_id = t.id
        LEFT JOIN _wmap wm ON wm.old_id = t.wallet_id
        LEFT JOIN _wmap wd ON wd.old_id = t.destination_wallet_id
        LEFT JOIN _cmap cm ON cm.old_id = t.category_id
        LEFT JOIN _rmap rm ON rm.old_id = t.reconciliation_id
        LEFT JOIN _pmap pp ON pp.old_id = t.partner_id;

    UPDATE public.transactions nt
        SET related_transaction_id = tmr.new_id
        FROM public.transactions ot
        JOIN _tmap tm  ON tm.old_id = ot.id
        JOIN _tmap tmr ON tmr.old_id = ot.related_transaction_id
        WHERE nt.id = tm.new_id AND ot.related_transaction_id IS NOT NULL;

    UPDATE public.wallet_reconciliations nr
        SET adjustment_transaction_id = tm.new_id
        FROM public.wallet_reconciliations orr
        JOIN _rmap rm ON rm.old_id = orr.id
        JOIN _tmap tm ON tm.old_id = orr.adjustment_transaction_id
        WHERE nr.id = rm.new_id;

    INSERT INTO public.debts (id, user_id, category_id, total_amount, currency_code, description, workspace_id)
        SELECT gen_random_uuid(), v_user, cm.new_id, d.total_amount, d.currency_code, d.description, v_new
        FROM public.debts d JOIN _cmap cm ON cm.old_id = d.category_id
        WHERE d.workspace_id = source_ws;

    RETURN v_new;
END $function$;

REVOKE ALL ON FUNCTION public.clone_workspace(uuid, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.clone_workspace(uuid, text) TO authenticated;

NOTIFY pgrst, 'reload schema';
