-- 053 · Arqueos: cuenta el día, se resuelven en la base y el ajuste no es resultado
--
-- Revisión del arqueo punta a punta (pedido del usuario, 2026-11-30), a partir
-- de lo que pasó con Bancos en Samurai el 2026-11-20. Seis problemas:
--
-- 1. EL ESPERADO DEPENDÍA DE LA HORA. Las fechas se guardan con hora (09:00 las
--    importadas, 12:00 las cargadas a mano) y se comparaban contra now(): un
--    pago con "Se paga hoy" no contaba a las 11:30 y sí a las 12:30. Bancos
--    cuadró a las 11:35 y dejó de cuadrar a las 12:00 sin que nadie tocara
--    nada ($821.317 + $574.566,13 que se pagaban ese día).
--    Ahora cuenta el DÍA en la zona del negocio: todo lo que tiene fecha hasta
--    hoy inclusive. `dia_local()` es la definición; el cliente la repite en
--    src/lib/dias.ts y `check:saldos` prueba que den lo mismo.
--
-- 2. UNA DIFERENCIA SÓLO SE PODÍA CERRAR EN EL MOMENTO DE CONTAR. El botón
--    "Resolver" abría un conteo nuevo, que reemplazaba al pendiente con la
--    misma diferencia: Ariel contó siete veces en cuarenta minutos. Ahora un
--    pendiente se resuelve cuando sea, con `resolver_arqueo()`.
--
-- 3. LA DIFERENCIA QUEDABA CONGELADA. El conteo de Ariel decía "sobran
--    $818.876,14"; al día siguiente se cargó la venta del 20/11 ($387.660) y la
--    diferencia real pasó a $431.216,14, pero la app seguía mostrando la vieja,
--    y un ajuste desde ese número contaba la venta dos veces.
--    `expected_amount` sigue siendo la foto del momento (DB/022). Lo que se
--    resuelve se resuelve contra el esperado RECALCULADO a ese mismo día con
--    los datos de hoy, y queda guardado en `resolved_expected_amount`.
--
-- 4. CERRAR NO ERA ÚNICO NI ATÓMICO. El ajuste y el cierre eran dos escrituras
--    desde el navegador: si dos socios tocaban a la vez, o la segunda fallaba,
--    quedaban dos ajustes. Ahora es una función con candado, y la base no
--    admite dos pendientes de una billetera ni dos ajustes de un arqueo.
--
-- 5. CUALQUIER MIEMBRO PODÍA REESCRIBIR UN ARQUEO. La tabla tenía UPDATE
--    abierto en todas sus columnas: lo contado, lo esperado, la billetera.
--    Ahora sólo se escribe por funciones; desde la app, sólo se lee.
--
-- 6. EL AJUSTE CONTABA COMO VENTA O GASTO. En noviembre los ajustes sumaban
--    +$38,75M de ingresos y −$20,86M de egresos: el resultado real era
--    +$7,06M y la app mostraba +$24,95M. Decidido con el usuario: un ajuste
--    corrige la caja, no es resultado. `transactions.reconciliation_id` lo
--    marca, y SÓLO lo puede poner la base.
--
-- Correr con --tx. Se puede volver a correr.

-- El marcado de los ajustes existentes es un cambio de formato, no una acción
-- de nadie: no va al historial fila por fila (mismo criterio que DB/052).
SELECT set_config('app.silenciar_historial', 'on', true);

-- ======================================================================= el día

-- El día de un momento, en la zona del negocio. Todos los negocios de esta app
-- están en Argentina; si algún día hay otro, esto pasa a leer la zona del
-- espacio y src/lib/dias.ts cambia con él.
CREATE OR REPLACE FUNCTION public.dia_local(ts timestamp with time zone)
 RETURNS date
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
AS $function$
    SELECT (pg_catalog.timezone('America/Argentina/Buenos_Aires', ts))::date
$function$;

COMMENT ON FUNCTION public.dia_local(timestamp with time zone) IS
    'El día de un momento en la zona del negocio. Saldos y arqueos comparan días, no horas (DB/053). Espejo: src/lib/dias.ts.';

-- Igual que DB/051, con el día en vez de la hora: lo que tiene fecha (o fecha
-- de pago) hasta el día de `at_time` inclusive.
CREATE OR REPLACE FUNCTION public.wallet_expected_balance(w uuid, at_time timestamp with time zone DEFAULT now())
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_ws  uuid;
    v_dia date := public.dia_local(at_time);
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
                AND public.dia_local(COALESCE(t.settles_at, t.date)) <= v_dia
           ), 0)
         -- Lo que entra por transferencia desde otra billetera (DB/051).
         + COALESCE((
             SELECT SUM(t.amount)
               FROM public.transactions t
              WHERE t.destination_wallet_id IN (SELECT id FROM alcance)
                AND t.type = 'transfer'
                AND t.workspace_id = v_ws
                AND t.deleted_at IS NULL
                AND public.dia_local(COALESCE(t.settles_at, t.date)) <= v_dia
           ), 0)
      INTO v_bal
      FROM alcance a;

    RETURN v_bal;
END;
$function$;

-- Lo que todavía no salió: con fecha de pago DESPUÉS de hoy. Un pago de hoy ya
-- está descontado del saldo; listarlo también como pendiente lo contaba dos
-- veces. `dias` se cuenta en días del negocio, no en días UTC.
CREATE OR REPLACE FUNCTION public.pending_settlements(ws uuid)
 RETURNS TABLE(id uuid, settles_at timestamp with time zone, date timestamp with time zone, type text, amount numeric, description text, wallet_id uuid, wallet_name text, category_id uuid, dias integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    IF NOT public.can_see_all(ws) THEN
        RAISE EXCEPTION 'No tenés acceso a esta información en este espacio';
    END IF;

    RETURN QUERY
    SELECT t.id,
           t.settles_at,
           t.date,
           t.type::text,
           t.amount,
           t.description,
           t.wallet_id,
           w.name,
           t.category_id,
           (public.dia_local(t.settles_at) - public.dia_local(now()))::int
      FROM public.transactions t
      LEFT JOIN public.wallets w ON w.id = t.wallet_id
     WHERE t.workspace_id = ws
       AND t.deleted_at IS NULL
       AND t.settles_at IS NOT NULL
       AND public.dia_local(t.settles_at) > public.dia_local(now())
     ORDER BY t.settles_at;
END;
$function$;

-- ======================================================================= arqueos: columnas y reglas

ALTER TABLE public.wallet_reconciliations
    ADD COLUMN IF NOT EXISTS resolution_note text,
    ADD COLUMN IF NOT EXISTS resolved_expected_amount numeric,
    ADD COLUMN IF NOT EXISTS resolved_by uuid REFERENCES public.users(id),
    ADD COLUMN IF NOT EXISTS resolved_at timestamp with time zone;

COMMENT ON COLUMN public.wallet_reconciliations.expected_amount IS
    'Foto de lo que la app calculaba al contar. No se recalcula nunca (DB/022).';
COMMENT ON COLUMN public.wallet_reconciliations.resolved_expected_amount IS
    'El esperado para el día del conteo, recalculado con los datos del momento en que se resolvió. La diferencia que se cerró es counted_amount menos esto (DB/053).';
COMMENT ON COLUMN public.wallet_reconciliations.resolution_note IS
    'Por qué no cuadraba. Obligatorio al dejar constancia y al ajustar (DB/053).';

-- 'corrected': no hizo falta ajustar ni explicar, porque alguien cargó o
-- corrigió lo que faltaba y la diferencia ya es cero.
ALTER TABLE public.wallet_reconciliations
    DROP CONSTRAINT IF EXISTS wallet_reconciliations_resolution_check;
ALTER TABLE public.wallet_reconciliations
    ADD CONSTRAINT wallet_reconciliations_resolution_check
    CHECK (resolution = ANY (ARRAY['adjusted'::text, 'explained'::text, 'superseded'::text, 'corrected'::text]));

-- Cerrado si y sólo si dice cómo se cerró; ajuste sólo en lo que se ajustó.
ALTER TABLE public.wallet_reconciliations
    DROP CONSTRAINT IF EXISTS wallet_reconciliations_estado_coherente;
ALTER TABLE public.wallet_reconciliations
    ADD CONSTRAINT wallet_reconciliations_estado_coherente
    CHECK ((status = 'resolved') = (resolution IS NOT NULL)
           AND (adjustment_transaction_id IS NULL OR resolution = 'adjusted'));

-- Una sola diferencia abierta por billetera: la del último conteo (DB/040 lo
-- hacía la función; ahora además lo garantiza la base).
CREATE UNIQUE INDEX IF NOT EXISTS wallet_reconciliations_un_pendiente_por_billetera
    ON public.wallet_reconciliations (wallet_id)
    WHERE status = 'pending' AND deleted_at IS NULL;

-- ======================================================================= el ajuste se marca

ALTER TABLE public.transactions
    ADD COLUMN IF NOT EXISTS reconciliation_id uuid REFERENCES public.wallet_reconciliations(id);

COMMENT ON COLUMN public.transactions.reconciliation_id IS
    'Sólo en un ajuste por arqueo: el arqueo que lo asentó. Mueve la caja pero NO es resultado. Lo pone resolver_arqueo y nadie más (DB/053).';

-- Un arqueo asienta a lo sumo un ajuste.
CREATE UNIQUE INDEX IF NOT EXISTS transactions_un_ajuste_por_arqueo
    ON public.transactions (reconciliation_id)
    WHERE reconciliation_id IS NOT NULL;

-- Marcar un movimiento como ajuste lo saca del resultado: si la app pudiera
-- ponerlo, cualquiera escondería un gasto. Desde la app `current_user` es
-- 'authenticated'; dentro de una función SECURITY DEFINER es su dueño. Esta
-- función NO es definer a propósito: si lo fuera, siempre vería al dueño.
CREATE OR REPLACE FUNCTION public.check_ajuste_de_arqueo()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    IF current_user IN ('authenticated', 'anon') THEN
        IF TG_OP = 'INSERT' AND NEW.reconciliation_id IS NOT NULL THEN
            RAISE EXCEPTION 'Un ajuste por arqueo sólo lo asienta el arqueo';
        END IF;
        IF TG_OP = 'UPDATE' AND NEW.reconciliation_id IS DISTINCT FROM OLD.reconciliation_id THEN
            RAISE EXCEPTION 'No se puede cambiar de qué arqueo es un ajuste';
        END IF;
    END IF;
    RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS transactions_ajuste_de_arqueo ON public.transactions;
CREATE TRIGGER transactions_ajuste_de_arqueo
    BEFORE INSERT OR UPDATE OF reconciliation_id ON public.transactions
    FOR EACH ROW EXECUTE FUNCTION public.check_ajuste_de_arqueo();

-- Los que ya existen: todos están ligados a su arqueo (verificado: 8 de 8).
UPDATE public.transactions t
   SET reconciliation_id = r.id
  FROM public.wallet_reconciliations r
 WHERE r.adjustment_transaction_id = t.id
   AND t.reconciliation_id IS NULL;

-- ======================================================================= contar

-- Sin `at_time`: la hora del conteo la pone la base. Antes la app podía
-- mandar cualquier fecha y fechar un conteo en el pasado.
DROP FUNCTION IF EXISTS public.record_reconciliation(uuid, numeric, timestamp with time zone, text);

CREATE OR REPLACE FUNCTION public.record_reconciliation(w uuid, counted numeric, note_text text DEFAULT NULL::text)
 RETURNS public.wallet_reconciliations
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_w        public.wallets%ROWTYPE;
    v_me       uuid := public.current_user_id();
    v_nota     text := NULLIF(btrim(note_text), '');
    v_expected numeric;
    v_row      public.wallet_reconciliations;
BEGIN
    SELECT * INTO v_w FROM public.wallets WHERE id = w AND deleted_at IS NULL;
    -- `can_see_all` y no `is_workspace_member`: el colaborador no ve saldos, y
    -- el resultado de un arqueo es justamente el saldo.
    IF NOT FOUND OR NOT public.can_see_all(v_w.workspace_id) THEN
        RAISE EXCEPTION 'La billetera no existe o no tenés acceso para arquearla';
    END IF;
    IF v_me IS NULL THEN
        RAISE EXCEPTION 'No hay sesión activa';
    END IF;
    IF EXISTS (SELECT 1 FROM public.wallets h WHERE h.parent_id = w AND h.deleted_at IS NULL) THEN
        RAISE EXCEPTION 'La billetera "%" agrupa subcuentas: se arquea cada caja por separado', v_w.name;
    END IF;
    -- Un numeric acepta 'NaN' e 'Infinity'. Negativo sí vale: una cuenta en
    -- descubierto o una cuenta corriente pueden estar en rojo de verdad.
    IF counted IS NULL OR counted = 'NaN'::numeric OR abs(counted) >= 1e15 THEN
        RAISE EXCEPTION 'El monto contado no es válido';
    END IF;
    IF length(v_nota) > 1000 THEN
        RAISE EXCEPTION 'La nota es demasiado larga (máximo 1000 caracteres)';
    END IF;

    -- Dos personas arqueando la misma caja a la vez: la segunda espera a que
    -- termine la primera, y su conteo reemplaza al de ella.
    PERFORM pg_advisory_xact_lock(hashtextextended('arqueo:' || w::text, 0));

    -- El conteo nuevo reemplaza al que hubiera abierto (DB/040).
    UPDATE public.wallet_reconciliations
       SET status = 'resolved',
           resolution = 'superseded',
           resolved_by = v_me,
           resolved_at = now()
     WHERE wallet_id = w
       AND status = 'pending'
       AND deleted_at IS NULL;

    v_expected := public.wallet_expected_balance(w, now());

    INSERT INTO public.wallet_reconciliations
        (workspace_id, wallet_id, user_id, counted_at, counted_amount, expected_amount, status, note)
    VALUES (
        v_w.workspace_id, w, v_me, now(), round(counted, 2), v_expected,
        CASE WHEN abs(round(counted, 2) - v_expected) < 0.01 THEN 'matched' ELSE 'pending' END,
        v_nota
    )
    RETURNING * INTO v_row;

    RETURN v_row;
END;
$function$;

REVOKE ALL ON FUNCTION public.record_reconciliation(uuid, numeric, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.record_reconciliation(uuid, numeric, text) TO authenticated;

-- ======================================================================= resolver

-- Cierra la diferencia de un arqueo pendiente, en una sola transacción.
--
--   'corrected'  ya cuadra: alguien cargó o corrigió lo que faltaba.
--   'explained'  se deja constancia de por qué no cuadra. El saldo no cambia.
--   'adjusted'   se asienta un ajuste por la diferencia y el saldo pasa a ser
--                lo contado. El ajuste no es resultado (reconciliation_id).
--
-- La diferencia se recalcula ACÁ, con los datos de este momento, para el día
-- del conteo: nunca se le cree un monto al cliente ni a la foto vieja.
CREATE OR REPLACE FUNCTION public.resolver_arqueo(arqueo uuid, resolucion text, motivo text DEFAULT NULL::text)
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

REVOKE ALL ON FUNCTION public.resolver_arqueo(uuid, text, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.resolver_arqueo(uuid, text, text) TO authenticated;

-- ======================================================================= nadie escribe directo

-- Lo contado y lo esperado son hechos: no se editan. Todo pasa por las dos
-- funciones de arriba (y por borrar_billetera, que mueve arqueos de billetera).
DROP POLICY IF EXISTS reconciliations_insert ON public.wallet_reconciliations;
DROP POLICY IF EXISTS reconciliations_update ON public.wallet_reconciliations;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.wallet_reconciliations FROM authenticated, anon;
GRANT SELECT ON public.wallet_reconciliations TO authenticated;

-- ======================================================================= borrar billeteras

-- Igual que DB/051, más una línea: al fusionar dos billeteras, la diferencia
-- abierta de la que se borra deja de tener sentido (era de OTRA caja) y la
-- base no admite dos pendientes en la que queda.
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

        -- DB/053: la diferencia abierta de la que se va se cierra como
        -- reemplazada antes de moverla.
        UPDATE public.wallet_reconciliations
           SET status = 'resolved', resolution = 'superseded',
               resolved_by = public.current_user_id(), resolved_at = now()
         WHERE wallet_id = billetera AND status = 'pending' AND deleted_at IS NULL;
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

-- ======================================================================= historial

CREATE OR REPLACE FUNCTION public.reconciliation_summary(rec jsonb, op text)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_wallet text;
    v_diff   numeric;
    v_motivo text := NULLIF(btrim(rec->>'resolution_note'), '');
BEGIN
    SELECT name INTO v_wallet FROM public.wallets WHERE id = (rec->>'wallet_id')::uuid;
    v_wallet := COALESCE(v_wallet, 'una billetera');
    v_diff := (rec->>'counted_amount')::numeric - (rec->>'expected_amount')::numeric;

    IF op = 'INSERT' THEN
        RETURN 'Arqueó ' || v_wallet || ': ' ||
            CASE
                WHEN abs(v_diff) < 0.01 THEN 'cuadra'
                WHEN v_diff < 0 THEN 'faltan ' || to_char(abs(v_diff), 'FM999,999,999,990.00')
                ELSE 'sobran ' || to_char(v_diff, 'FM999,999,999,990.00')
            END;
    END IF;

    IF rec->>'status' = 'resolved' THEN
        -- La diferencia que se cerró es contra el esperado RECALCULADO.
        IF rec->>'resolved_expected_amount' IS NOT NULL THEN
            v_diff := (rec->>'counted_amount')::numeric - (rec->>'resolved_expected_amount')::numeric;
        END IF;
        RETURN CASE rec->>'resolution'
            WHEN 'adjusted'   THEN 'Ajustó el arqueo de ' || v_wallet || ' por '
                                   || to_char(abs(v_diff), 'FM999,999,999,990.00')
                                   || COALESCE(': «' || left(v_motivo, 80) || '»', '')
            WHEN 'explained'  THEN 'Dejó constancia en el arqueo de ' || v_wallet
                                   || COALESCE(': «' || left(v_motivo, 80) || '»', '')
            WHEN 'corrected'  THEN 'Cerró el arqueo de ' || v_wallet || ': ya cuadra con los movimientos corregidos'
            WHEN 'superseded' THEN 'El arqueo de ' || v_wallet || ' quedó reemplazado por un conteo nuevo'
            ELSE 'Cerró la diferencia del arqueo de ' || v_wallet
        END;
    END IF;

    RETURN 'Editó el arqueo de ' || v_wallet;
END;
$function$;

-- PostgREST cachea las firmas: sin esto seguiría ofreciendo la de cuatro
-- parámetros que ya no existe.
NOTIFY pgrst, 'reload schema';
