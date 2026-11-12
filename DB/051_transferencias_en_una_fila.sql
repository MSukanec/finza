-- 051 · Una transferencia es UNA fila
--
-- Pedido del usuario (2026-11-12): una transferencia entre billeteras tiene que
-- ser un solo movimiento, con origen y destino, no dos.
--
-- Hasta acá se guardaba como dos filas: la saliente en la billetera de origen
-- con monto positivo, y la entrante en la de destino con monto NEGATIVO, porque
-- el saldo resta el monto de toda transferencia y el negativo era lo que hacía
-- subir el destino. La cuenta daba bien, pero en la lista el origen aparecía
-- con el monto en positivo y el destino en negativo: se leía exactamente al
-- revés de lo que pasó, y además el mismo hecho figuraba dos veces.
--
-- Ahora la fila vive en la billetera de ORIGEN, con monto positivo, y dice a
-- dónde fue en `destination_wallet_id`:
--
--   origen   →  resta el monto (como cualquier transferencia, sin cambios)
--   destino  →  suma el monto
--
-- Las filas viejas de dos patas siguen dando bien con la misma cuenta (no
-- tienen destino, así que cada una pesa sólo en su billetera). DB/052 las
-- fusiona en una.
--
-- Una transferencia de una billetera a sí misma NO se prohíbe con un CHECK: no
-- mueve plata (resta y suma lo mismo), y prohibirla haría fallar
-- `borrar_billetera` cuando se reemplaza una billetera por la otra punta de una
-- transferencia. La pantalla no deja elegir la misma de los dos lados.

-- ------------------------------------------------------------------ columna

ALTER TABLE public.transactions
    ADD COLUMN IF NOT EXISTS destination_wallet_id uuid REFERENCES public.wallets(id);

COMMENT ON COLUMN public.transactions.destination_wallet_id IS
    'Sólo en transferencias: la billetera que recibe. La fila vive en la de origen (wallet_id), que es la que resta (DB/051).';

ALTER TABLE public.transactions
    DROP CONSTRAINT IF EXISTS transactions_destino_solo_en_transferencias;
ALTER TABLE public.transactions
    ADD CONSTRAINT transactions_destino_solo_en_transferencias
    CHECK (destination_wallet_id IS NULL OR type = 'transfer');

CREATE INDEX IF NOT EXISTS transactions_destination_wallet_idx
    ON public.transactions (destination_wallet_id)
    WHERE destination_wallet_id IS NOT NULL;

-- ------------------------------------------------------------------ destino válido
--
-- SECURITY DEFINER porque el colaborador no lee `wallets` (DB/034): con los
-- permisos de quien inserta, la billetera de destino "no existiría" y no
-- podría transferir nunca. Es un trigger, no devuelve datos.
--
-- Sin esta guardia, cualquiera que conozca el uuid de una billetera de OTRO
-- espacio podría inflarle el saldo con una transferencia hacia ella, porque el
-- saldo suma todo lo que tenga a esa billetera como destino.

CREATE OR REPLACE FUNCTION public.check_destino_de_transferencia()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_dest public.wallets%ROWTYPE;
BEGIN
    IF NEW.destination_wallet_id IS NULL THEN
        RETURN NEW;
    END IF;

    SELECT * INTO v_dest FROM public.wallets
     WHERE id = NEW.destination_wallet_id AND deleted_at IS NULL;

    -- Mismo mensaje para "no existe" y "es de otro espacio": distinguirlos
    -- convertiría el trigger en un detector de billeteras ajenas.
    IF NOT FOUND OR v_dest.workspace_id <> NEW.workspace_id THEN
        RAISE EXCEPTION 'La billetera de destino no existe en este espacio';
    END IF;

    -- Igual que el origen (DB/037): una billetera que agrupa no recibe
    -- movimientos, los reciben sus cajas.
    IF EXISTS (SELECT 1 FROM public.wallets h WHERE h.parent_id = v_dest.id AND h.deleted_at IS NULL) THEN
        RAISE EXCEPTION 'La billetera "%" agrupa subcuentas: la transferencia va a una de sus cajas', v_dest.name;
    END IF;

    -- El monto es uno solo: sale y entra lo mismo. Entre monedas distintas
    -- haría falta una cotización que la fila no tiene.
    IF upper(v_dest.currency_code) <> upper(NEW.currency_code) THEN
        RAISE EXCEPTION 'No se puede transferir de % a %: son monedas distintas', NEW.currency_code, v_dest.currency_code;
    END IF;

    RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS transactions_destino ON public.transactions;
CREATE TRIGGER transactions_destino
    BEFORE INSERT OR UPDATE OF destination_wallet_id, currency_code ON public.transactions
    FOR EACH ROW EXECUTE FUNCTION public.check_destino_de_transferencia();

-- ------------------------------------------------------------------ saldo esperado
--
-- Lo que entra por transferencia se suma aparte. Además las dos partes se
-- acotan al espacio de la billetera: un movimiento de otro espacio no puede
-- mover este saldo, aunque apunte a ella.

CREATE OR REPLACE FUNCTION public.wallet_expected_balance(w uuid, at_time timestamp with time zone DEFAULT now())
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_ws  uuid;
    v_bal numeric;
BEGIN
    SELECT workspace_id INTO v_ws FROM public.wallets WHERE id = w;

    -- Mismo mensaje para "no existe" y "no sos miembro": distinguirlos
    -- convertiría la función en un detector de billeteras ajenas.
    IF v_ws IS NULL OR NOT public.can_see_all(v_ws) THEN
        RAISE EXCEPTION 'La billetera no existe o no tenés acceso';
    END IF;

    WITH alcance AS (
        -- La propia más sus subcuentas. Para una hoja, sólo la propia.
        SELECT id, initial_balance FROM public.wallets
         WHERE (id = w OR parent_id = w) AND deleted_at IS NULL
    )
    SELECT COALESCE(SUM(a.initial_balance), 0)
         -- Lo que sale o entra por la billetera de la fila.
         + COALESCE((
             SELECT SUM(
                 CASE WHEN t.type IN ('income', 'contribution') THEN t.amount ELSE -t.amount END
             )
               FROM public.transactions t
              WHERE t.wallet_id IN (SELECT id FROM alcance)
                AND t.workspace_id = v_ws
                AND t.deleted_at IS NULL
                AND COALESCE(t.settles_at, t.date) <= at_time
           ), 0)
         -- Lo que entra por transferencia desde otra billetera (DB/051).
         + COALESCE((
             SELECT SUM(t.amount)
               FROM public.transactions t
              WHERE t.destination_wallet_id IN (SELECT id FROM alcance)
                AND t.type = 'transfer'
                AND t.workspace_id = v_ws
                AND t.deleted_at IS NULL
                AND COALESCE(t.settles_at, t.date) <= at_time
           ), 0)
      INTO v_bal
      FROM alcance a;

    RETURN v_bal;
END;
$function$;

-- ------------------------------------------------------------------ borrar billeteras
--
-- Una billetera que sólo RECIBE transferencias también está en uso, y al
-- reemplazarla lo que recibía pasa a la que la reemplaza.

CREATE OR REPLACE FUNCTION public.uso_de_billetera(billetera uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_ws uuid;
    v    jsonb;
BEGIN
    SELECT workspace_id INTO v_ws FROM public.wallets WHERE id = billetera AND deleted_at IS NULL;
    IF v_ws IS NULL THEN
        RAISE EXCEPTION 'Billetera no encontrada';
    END IF;
    IF NOT public.can_see_all(v_ws) THEN
        RAISE EXCEPTION 'No tenés acceso para administrar las billeteras de este espacio';
    END IF;

    SELECT jsonb_build_object(
        'movimientos',         (SELECT count(*) FROM public.transactions t
                                 WHERE (t.wallet_id = billetera OR t.destination_wallet_id = billetera)
                                   AND t.deleted_at IS NULL),
        'movimientos_de_baja', (SELECT count(*) FROM public.transactions t
                                 WHERE (t.wallet_id = billetera OR t.destination_wallet_id = billetera)
                                   AND t.deleted_at IS NOT NULL),
        'arqueos',             (SELECT count(*) FROM public.wallet_reconciliations r WHERE r.wallet_id = billetera AND r.deleted_at IS NULL),
        'reglas',              (SELECT count(*) FROM public.import_rules i WHERE i.wallet_id = billetera AND i.deleted_at IS NULL),
        'subcuentas',          (SELECT count(*) FROM public.wallets h WHERE h.parent_id = billetera AND h.deleted_at IS NULL),
        'saldo_inicial',       (SELECT initial_balance FROM public.wallets WHERE id = billetera)
    ) INTO v;

    RETURN v || jsonb_build_object(
        'total',
        (v->>'movimientos')::int + (v->>'movimientos_de_baja')::int + (v->>'arqueos')::int
        + (v->>'reglas')::int + (v->>'subcuentas')::int
        -- Un saldo inicial distinto de cero también es "estar en uso": si se
        -- borrara sin más, ese dinero desaparecería del total del espacio.
        + CASE WHEN (v->>'saldo_inicial')::numeric <> 0 THEN 1 ELSE 0 END
    );
END;
$function$;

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

        UPDATE public.transactions SET wallet_id = reemplazo WHERE wallet_id = billetera;
        -- Lo que recibía por transferencia lo recibe ahora la que la reemplaza
        -- (DB/051). Si la transferencia era entre las dos, queda de una
        -- billetera a sí misma: no mueve plata, igual que antes de fusionarlas.
        UPDATE public.transactions SET destination_wallet_id = reemplazo WHERE destination_wallet_id = billetera;
        UPDATE public.wallet_reconciliations SET wallet_id = reemplazo WHERE wallet_id = billetera;
        UPDATE public.import_rules SET wallet_id = reemplazo WHERE wallet_id = billetera;

        -- La plata que había antes del primer movimiento sigue existiendo.
        UPDATE public.wallets
           SET initial_balance = initial_balance + v_w.initial_balance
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

-- ------------------------------------------------------------------ clonar espacio
--
-- Igual que antes, más el destino de las transferencias mapeado a la billetera
-- clonada. Sin esto el clon apuntaría a billeteras del espacio original y el
-- trigger de arriba lo rechazaría.

CREATE OR REPLACE FUNCTION public.clone_workspace(source_ws uuid, new_name text)
 RETURNS uuid
 LANGUAGE plpgsql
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

    INSERT INTO public.category_groups (id, user_id, name, is_system, workspace_id)
        SELECT m.new_id, v_user, g.name, g.is_system, v_new
        FROM public.category_groups g JOIN _gmap m ON m.old_id = g.id;

    INSERT INTO public.categories (id, user_id, name, type, group_name, group_id, is_recurring, workspace_id)
        SELECT cm.new_id, v_user, c.name, c.type, c.group_name,
               COALESCE(gm.new_id, c.group_id), c.is_recurring, v_new
        FROM public.categories c
        JOIN _cmap cm ON cm.old_id = c.id
        LEFT JOIN _gmap gm ON gm.old_id = c.group_id;

    INSERT INTO public.wallets (id, user_id, name, type, currency_code, bank_name, initial_balance, workspace_id)
        SELECT wm.new_id, v_user, w.name, w.type, w.currency_code, w.bank_name, w.initial_balance, v_new
        FROM public.wallets w JOIN _wmap wm ON wm.old_id = w.id;

    INSERT INTO public.transactions
        (id, user_id, wallet_id, destination_wallet_id, category_id, type, amount, currency_code, exchange_rate,
         description, date, related_transaction_id, invoiced_at, import_batch, deleted_at,
         is_checkpoint, period_month, workspace_id)
        SELECT tm.new_id, v_user, wm.new_id, wd.new_id, cm.new_id, t.type, t.amount, t.currency_code, t.exchange_rate,
               t.description, t.date, NULL, t.invoiced_at, t.import_batch, t.deleted_at,
               t.is_checkpoint, t.period_month, v_new
        FROM public.transactions t
        JOIN _tmap tm ON tm.old_id = t.id
        LEFT JOIN _wmap wm ON wm.old_id = t.wallet_id
        LEFT JOIN _wmap wd ON wd.old_id = t.destination_wallet_id
        LEFT JOIN _cmap cm ON cm.old_id = t.category_id;

    UPDATE public.transactions nt
        SET related_transaction_id = tmr.new_id
        FROM public.transactions ot
        JOIN _tmap tm  ON tm.old_id = ot.id
        JOIN _tmap tmr ON tmr.old_id = ot.related_transaction_id
        WHERE nt.id = tm.new_id AND ot.related_transaction_id IS NOT NULL;

    INSERT INTO public.debts (id, user_id, category_id, total_amount, currency_code, description, workspace_id)
        SELECT gen_random_uuid(), v_user, cm.new_id, d.total_amount, d.currency_code, d.description, v_new
        FROM public.debts d JOIN _cmap cm ON cm.old_id = d.category_id
        WHERE d.workspace_id = source_ws;

    RETURN v_new;
END $function$;
