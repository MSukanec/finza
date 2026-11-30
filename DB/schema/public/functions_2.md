# Database Schema (Auto-generated)
> Generated: 2026-11-30T23:33:11.272Z
> Source: Supabase PostgreSQL (read-only introspection)
> ⚠️ This file is auto-generated. Do NOT edit manually.

## [PUBLIC] Functions (chunk 2: espacio_del_canal — resolver_arqueo)

### `espacio_del_canal(canal text)`

- **Returns**: uuid
- **Kind**: function | IMMUTABLE | SECURITY INVOKER

<details><summary>Source</summary>

```sql
CREATE OR REPLACE FUNCTION public.espacio_del_canal(canal text)
 RETURNS uuid
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
    SELECT CASE
        WHEN canal ~ '^presencia:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
        THEN substring(canal from 11)::uuid
    END
$function$
```
</details>

### `handle_new_user()` 🔐

- **Returns**: trigger
- **Kind**: function | VOLATILE | SECURITY DEFINER

<details><summary>Source</summary>

```sql
CREATE OR REPLACE FUNCTION public.handle_new_user()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_user uuid;
BEGIN
    INSERT INTO public.users (auth_id, email, full_name, avatar_url)
    VALUES (
        NEW.id,
        NEW.email,
        NEW.raw_user_meta_data->>'full_name',
        public.avatar_de_metadata(NEW.raw_user_meta_data)
    )
    RETURNING id INTO v_user;

    -- Invitaciones pendientes dirigidas a este email
    INSERT INTO public.workspace_members (workspace_id, user_id, role)
    SELECT i.workspace_id, v_user, i.role
      FROM public.workspace_invitations i
     WHERE lower(i.email) = lower(NEW.email) AND i.accepted_at IS NULL
    ON CONFLICT (workspace_id, user_id) DO NOTHING;

    UPDATE public.workspace_invitations
       SET accepted_at = now()
     WHERE lower(email) = lower(NEW.email) AND accepted_at IS NULL;

    RETURN NEW;
END;
$function$
```
</details>

### `handle_new_workspace()` 🔐

- **Returns**: trigger
- **Kind**: function | VOLATILE | SECURITY DEFINER

<details><summary>Source</summary>

```sql
CREATE OR REPLACE FUNCTION public.handle_new_workspace()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    INSERT INTO public.workspace_members (workspace_id, user_id, role)
    VALUES (NEW.id, NEW.user_id, 'owner')
    ON CONFLICT (workspace_id, user_id) DO NOTHING;
    RETURN NEW;
END;
$function$
```
</details>

### `handle_updated_at()` 🔐

- **Returns**: trigger
- **Kind**: function | VOLATILE | SECURITY DEFINER

<details><summary>Source</summary>

```sql
CREATE OR REPLACE FUNCTION public.handle_updated_at()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$function$
```
</details>

### `invite_to_workspace(ws uuid, invitee_email text, invitee_role text DEFAULT 'member'::text)` 🔐

- **Returns**: text
- **Kind**: function | VOLATILE | SECURITY DEFINER

<details><summary>Source</summary>

```sql
CREATE OR REPLACE FUNCTION public.invite_to_workspace(ws uuid, invitee_email text, invitee_role text DEFAULT 'member'::text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_me     uuid := public.current_user_id();
    v_target uuid;
    v_email  text := lower(trim(invitee_email));
BEGIN
    IF v_me IS NULL THEN
        RAISE EXCEPTION 'No hay sesion activa';
    END IF;
    IF NOT public.is_workspace_owner(ws) THEN
        RAISE EXCEPTION 'Solo el dueno del espacio puede invitar';
    END IF;
    IF invitee_role NOT IN ('owner','member','collaborator') THEN
        RAISE EXCEPTION 'Rol invalido: %', invitee_role;
    END IF;
    IF v_email IS NULL OR v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' THEN
        RAISE EXCEPTION 'Email invalido';
    END IF;

    SELECT id INTO v_target FROM public.users WHERE lower(email) = v_email;

    IF v_target IS NOT NULL THEN
        INSERT INTO public.workspace_members (workspace_id, user_id, role)
        VALUES (ws, v_target, invitee_role)
        ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = EXCLUDED.role;
        RETURN 'added';
    END IF;

    INSERT INTO public.workspace_invitations (workspace_id, email, role, invited_by)
    VALUES (ws, v_email, invitee_role, v_me)
    ON CONFLICT (workspace_id, email) DO UPDATE SET role = EXCLUDED.role, accepted_at = NULL;
    RETURN 'invited';
END;
$function$
```
</details>

### `is_workspace_member(ws uuid)` 🔐

- **Returns**: boolean
- **Kind**: function | STABLE | SECURITY DEFINER

<details><summary>Source</summary>

```sql
CREATE OR REPLACE FUNCTION public.is_workspace_member(ws uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
    SELECT EXISTS (
        SELECT 1
          FROM public.workspace_members m
          JOIN public.workspaces w ON w.id = m.workspace_id
         WHERE m.workspace_id = ws
           AND m.user_id = public.current_user_id()
           AND w.deleted_at IS NULL
    )
$function$
```
</details>

### `is_workspace_owner(ws uuid)` 🔐

- **Returns**: boolean
- **Kind**: function | STABLE | SECURITY DEFINER

<details><summary>Source</summary>

```sql
CREATE OR REPLACE FUNCTION public.is_workspace_owner(ws uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
    SELECT EXISTS (
        SELECT 1
          FROM public.workspace_members m
          JOIN public.workspaces w ON w.id = m.workspace_id
         WHERE m.workspace_id = ws
           AND m.user_id = public.current_user_id()
           AND m.role = 'owner'
           AND w.deleted_at IS NULL
    )
$function$
```
</details>

### `list_workspace_members(ws uuid)` 🔐

- **Returns**: TABLE(id uuid, user_id uuid, email text, full_name text, role text, pending boolean, last_sign_in timestamp with time zone)
- **Kind**: function | STABLE | SECURITY DEFINER

<details><summary>Source</summary>

```sql
CREATE OR REPLACE FUNCTION public.list_workspace_members(ws uuid)
 RETURNS TABLE(id uuid, user_id uuid, email text, full_name text, role text, pending boolean, last_sign_in timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    IF NOT public.can_see_all(ws) THEN
        RAISE EXCEPTION 'No tenés acceso a esta información en este espacio';
    END IF;

    RETURN QUERY
        SELECT m.id, m.user_id, u.email, u.full_name, m.role, false, au.last_sign_in_at
          FROM public.workspace_members m
          JOIN public.users u ON u.id = m.user_id
          LEFT JOIN auth.users au ON au.id = u.auth_id
         WHERE m.workspace_id = ws

        UNION ALL

        -- Una invitación sin aceptar no tiene cuenta todavía: no hay conexión
        -- que mostrar y la pantalla lo dice como "sin aceptar".
        SELECT i.id, NULL::uuid, i.email, NULL::text, i.role, true, NULL::timestamptz
          FROM public.workspace_invitations i
         WHERE i.workspace_id = ws AND i.accepted_at IS NULL

        ORDER BY 6, 5 DESC, 3;
END;
$function$
```
</details>

### `list_workspace_people(ws uuid)` 🔐

- **Returns**: TABLE(id uuid, full_name text, email text, avatar_url text)
- **Kind**: function | STABLE | SECURITY DEFINER

<details><summary>Source</summary>

```sql
CREATE OR REPLACE FUNCTION public.list_workspace_people(ws uuid)
 RETURNS TABLE(id uuid, full_name text, email text, avatar_url text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    IF NOT public.can_see_all(ws) THEN
        RAISE EXCEPTION 'No tenés acceso a esta información en este espacio';
    END IF;

    RETURN QUERY
        SELECT u.id, u.full_name, u.email, u.avatar_url
          FROM public.users u
          JOIN public.workspace_members m ON m.user_id = u.id
         WHERE m.workspace_id = ws;
END;
$function$
```
</details>

### `log_activity()` 🔐

- **Returns**: trigger
- **Kind**: function | VOLATILE | SECURITY DEFINER

<details><summary>Source</summary>

```sql
CREATE OR REPLACE FUNCTION public.log_activity()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_rec     jsonb;
    v_old     jsonb;
    v_ws      uuid;
    v_actor   uuid;
    v_duenio  uuid;
    v_action  text;
    v_verbo   text;
    v_summary text;
    v_changes jsonb;
    v_nombre  text;
    k         text;
BEGIN
    v_rec := to_jsonb(COALESCE(NEW, OLD));
    v_old := CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) END;

    v_ws := COALESCE(
        (v_rec->>'workspace_id')::uuid,
        CASE WHEN TG_TABLE_NAME = 'workspaces' THEN (v_rec->>'id')::uuid END
    );

    v_actor := public.current_user_id();

    -- Sumarse a un espacio lo hace el propio miembro, y el alta corre sin
    -- sesion (auth.uid() todavia es NULL): sin esto la entrada quedaba sin
    -- autor y, desde que el historial muestra solo acciones de personas, no
    -- aparecia en ninguna parte.
    IF v_actor IS NULL AND TG_TABLE_NAME = 'workspace_members' THEN
        v_actor := (v_rec->>'user_id')::uuid;
    END IF;

    -- De quién era lo que se tocó, cuando no es de quien lo tocó (DB/050).
    v_duenio := NULLIF((v_rec->>'user_id')::uuid, v_actor);

    v_action := lower(TG_OP);
    IF TG_OP = 'UPDATE' THEN
        IF v_old->>'deleted_at' IS NULL AND v_rec->>'deleted_at' IS NOT NULL THEN
            v_action := 'delete';
        ELSIF v_old->>'deleted_at' IS NOT NULL AND v_rec->>'deleted_at' IS NULL THEN
            v_action := 'insert';
        END IF;
    END IF;

    IF TG_TABLE_NAME = 'wallet_reconciliations' THEN
        v_summary := public.reconciliation_summary(v_rec, TG_OP);
    ELSE
        v_nombre := COALESCE(
            NULLIF(v_rec->>'description', ''),
            NULLIF(v_rec->>'name', ''),
            NULLIF(v_rec->>'email', '')
        );

        v_verbo := CASE
            WHEN v_action = 'delete' THEN 'Eliminó'
            WHEN TG_OP = 'INSERT' THEN 'Creó'
            WHEN v_action = 'insert' THEN 'Restauró'
            ELSE 'Editó'
        END;

        v_summary := v_verbo || ' ' || public.entity_label(TG_TABLE_NAME)
            || COALESCE(' «' || left(v_nombre, 80) || '»', '');
    END IF;

    IF TG_OP = 'UPDATE' THEN
        v_changes := '{}'::jsonb;
        FOR k IN SELECT jsonb_object_keys(v_rec) LOOP
            IF k NOT IN ('updated_at', 'created_at')
               AND v_rec->k IS DISTINCT FROM v_old->k THEN
                v_changes := v_changes || jsonb_build_object(
                    k, jsonb_build_object('antes', v_old->k, 'despues', v_rec->k)
                );
            END IF;
        END LOOP;

        IF v_changes = '{}'::jsonb THEN
            RETURN COALESCE(NEW, OLD);
        END IF;

        IF v_action IN ('delete', 'insert') THEN
            v_changes := v_changes - 'deleted_at';
            IF v_changes = '{}'::jsonb THEN v_changes := NULL; END IF;
        END IF;
    END IF;

    INSERT INTO public.activity_log
        (workspace_id, user_id, action, entity, entity_id, summary, changes, target_user_id)
    VALUES (v_ws, v_actor, v_action, TG_TABLE_NAME, (v_rec->>'id')::uuid, v_summary, v_changes, v_duenio);

    RETURN COALESCE(NEW, OLD);
END;
$function$
```
</details>

### `movimiento_del_archivo(ruta text)`

- **Returns**: uuid
- **Kind**: function | IMMUTABLE | SECURITY INVOKER

<details><summary>Source</summary>

```sql
CREATE OR REPLACE FUNCTION public.movimiento_del_archivo(ruta text)
 RETURNS uuid
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
    SELECT CASE
        WHEN split_part(ruta, '/', 2) ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
        THEN split_part(ruta, '/', 2)::uuid
    END
$function$
```
</details>

### `normalizar_texto(t text)`

- **Returns**: text
- **Kind**: function | IMMUTABLE | SECURITY INVOKER

<details><summary>Source</summary>

```sql
CREATE OR REPLACE FUNCTION public.normalizar_texto(t text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
AS $function$
    SELECT btrim(regexp_replace(
        translate(
            lower(coalesce(t, '')),
            'áàäâãéèëêíìïîóòöôõúùüûñç' || chr(65279),
            'aaaaaeeeeiiiiooooouuuunc'
        ),
        '\s+', ' ', 'g'
    ))
$function$
```
</details>

### `partner_positions(ws uuid)` 🔐

- **Returns**: TABLE(id uuid, name text, user_id uuid, ownership_pct numeric, aportes numeric, retiros numeric, saldo numeric, retiros_pct numeric, ultimo_mov timestamp with time zone)
- **Kind**: function | STABLE | SECURITY DEFINER

<details><summary>Source</summary>

```sql
CREATE OR REPLACE FUNCTION public.partner_positions(ws uuid)
 RETURNS TABLE(id uuid, name text, user_id uuid, ownership_pct numeric, aportes numeric, retiros numeric, saldo numeric, retiros_pct numeric, ultimo_mov timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    IF NOT public.can_see_all(ws) THEN
        RAISE EXCEPTION 'No tenés acceso a esta información en este espacio';
    END IF;

    RETURN QUERY
    WITH movs AS (
        SELECT t.partner_id,
               COALESCE(SUM(t.amount) FILTER (WHERE t.type = 'contribution'), 0) AS aportes,
               COALESCE(SUM(t.amount) FILTER (WHERE t.type = 'withdrawal'), 0)   AS retiros,
               MAX(t.date) AS ultimo
          FROM public.transactions t
         WHERE t.workspace_id = ws
           AND t.deleted_at IS NULL
           AND t.partner_id IS NOT NULL
         GROUP BY t.partner_id
    ),
    total AS (SELECT NULLIF(SUM(m.retiros), 0) AS retirado FROM movs m)
    SELECT p.id,
           p.name,
           p.user_id,
           p.ownership_pct,
           COALESCE(m.aportes, 0),
           COALESCE(m.retiros, 0),
           COALESCE(m.aportes, 0) - COALESCE(m.retiros, 0),
           ROUND(100 * COALESCE(m.retiros, 0) / total.retirado, 2),
           m.ultimo
      FROM public.partners p
      LEFT JOIN movs m ON m.partner_id = p.id
      CROSS JOIN total
     WHERE p.workspace_id = ws
       AND p.deleted_at IS NULL
     ORDER BY p.ownership_pct DESC, p.name;
END;
$function$
```
</details>

### `pending_settlements(ws uuid)` 🔐

- **Returns**: TABLE(id uuid, settles_at timestamp with time zone, date timestamp with time zone, type text, amount numeric, description text, wallet_id uuid, wallet_name text, category_id uuid, dias integer)
- **Kind**: function | STABLE | SECURITY DEFINER

<details><summary>Source</summary>

```sql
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
$function$
```
</details>

### `propagar_nombre_de_grupo()`

- **Returns**: trigger
- **Kind**: function | VOLATILE | SECURITY INVOKER

<details><summary>Source</summary>

```sql
CREATE OR REPLACE FUNCTION public.propagar_nombre_de_grupo()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    UPDATE public.categories SET group_name = NEW.name
     WHERE group_id = NEW.id AND group_name IS DISTINCT FROM NEW.name;
    RETURN NEW;
END;
$function$
```
</details>

### `protect_is_admin()`

- **Returns**: trigger
- **Kind**: function | VOLATILE | SECURITY INVOKER

<details><summary>Source</summary>

```sql
CREATE OR REPLACE FUNCTION public.protect_is_admin()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    IF NEW.is_admin IS DISTINCT FROM OLD.is_admin AND auth.uid() IS NOT NULL THEN
        RAISE EXCEPTION 'is_admin solo puede cambiarse desde el servidor';
    END IF;
    RETURN NEW;
END;
$function$
```
</details>

### `reconciliation_summary(rec jsonb, op text)` 🔐

- **Returns**: text
- **Kind**: function | STABLE | SECURITY DEFINER

<details><summary>Source</summary>

```sql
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
$function$
```
</details>

### `record_reconciliation(w uuid, counted numeric, note_text text DEFAULT NULL::text)` 🔐

- **Returns**: wallet_reconciliations
- **Kind**: function | VOLATILE | SECURITY DEFINER

<details><summary>Source</summary>

```sql
CREATE OR REPLACE FUNCTION public.record_reconciliation(w uuid, counted numeric, note_text text DEFAULT NULL::text)
 RETURNS wallet_reconciliations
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
$function$
```
</details>

### `registrar_uso_reglas(ws uuid, ids uuid[])` 🔐

- **Returns**: void
- **Kind**: function | VOLATILE | SECURITY DEFINER

<details><summary>Source</summary>

```sql
CREATE OR REPLACE FUNCTION public.registrar_uso_reglas(ws uuid, ids uuid[])
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    IF NOT public.can_see_all(ws) THEN
        RAISE EXCEPTION 'No tenés acceso a esta información en este espacio';
    END IF;

    UPDATE public.import_rules
       SET hits = hits + 1, last_used_at = now()
     WHERE workspace_id = ws AND id = ANY(ids);
END;
$function$
```
</details>

### `resolver_arqueo(arqueo uuid, resolucion text, motivo text DEFAULT NULL::text, diferencia_vista numeric DEFAULT NULL::numeric)` 🔐

- **Returns**: wallet_reconciliations
- **Kind**: function | VOLATILE | SECURITY DEFINER

<details><summary>Source</summary>

```sql
CREATE OR REPLACE FUNCTION public.resolver_arqueo(arqueo uuid, resolucion text, motivo text DEFAULT NULL::text, diferencia_vista numeric DEFAULT NULL::numeric)
 RETURNS wallet_reconciliations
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
$function$
```
</details>
