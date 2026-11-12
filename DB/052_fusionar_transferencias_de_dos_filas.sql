-- 052 · Las transferencias viejas, de dos filas a una
--
-- Complemento de DB/051. Antes de esa migración cada transferencia se guardaba
-- en dos filas: la saliente (billetera de origen, monto positivo) y la entrante
-- (billetera de destino, monto NEGATIVO), ligadas por related_transaction_id.
-- Los saldos daban bien; lo que estaba al revés era cómo se veían en la lista.
--
-- Esto deja cada par como UNA fila:
--
--   saliente  →  queda, y pasa a decir a dónde fue (destination_wallet_id)
--   entrante  →  se da de baja (borrado lógico, nunca DELETE) y sigue
--                apuntando a la saliente, así se sabe de dónde salió
--
-- Ningún saldo cambia: antes el destino sumaba por el monto negativo de su
-- pata; ahora suma por ser destino de la saliente. El script lo COMPRUEBA al
-- final y aborta todo si una sola billetera da distinto.
--
-- Correr con --tx:
--   node scripts/db.mjs --tx -f DB/052_fusionar_transferencias_de_dos_filas.sql
--
-- Para REVISAR antes, sin tocar nada (solo lectura):
--
--   select w.name as espacio, o.date::date as fecha, wo.name as desde,
--          wi.name as hasta, o.amount as monto, o.description,
--          o.id as queda, i.id as se_da_de_baja
--     from transactions o
--     join transactions i
--       on (i.related_transaction_id = o.id or o.related_transaction_id = i.id)
--     join wallets wo on wo.id = o.wallet_id
--     join wallets wi on wi.id = i.wallet_id
--     join workspaces w on w.id = o.workspace_id
--    where o.type = 'transfer' and i.type = 'transfer'
--      and o.amount > 0 and i.amount = -o.amount
--      and o.deleted_at is null and i.deleted_at is null
--      and o.destination_wallet_id is null and i.destination_wallet_id is null
--    order by w.name, o.date;
--
-- Al 2026-11-12: 23 pares (22 en Principal, 1 en Samurai). Uno de Principal es
-- de "Banco Galicia" a "Banco Galicia" (2024-11-04, $40.000): queda como una
-- transferencia de una billetera a sí misma, que no mueve plata — igual que
-- hoy, donde las dos patas se anulan. Probablemente sea una billetera mal
-- elegida al importar; se puede corregir a mano desde la app.

-- El historial no registra esto fila por fila: es un cambio de formato, no una
-- acción de nadie, y 46 entradas de "Editó / Eliminó" sólo confundirían.
SELECT set_config('app.silenciar_historial', 'on', true);

CREATE TEMP TABLE _saldos_antes ON COMMIT DROP AS
SELECT w.id,
       w.initial_balance
     + COALESCE((SELECT SUM(CASE WHEN t.type IN ('income', 'contribution') THEN t.amount ELSE -t.amount END)
                   FROM public.transactions t
                  WHERE t.wallet_id = w.id AND t.deleted_at IS NULL), 0)
     + COALESCE((SELECT SUM(t.amount)
                   FROM public.transactions t
                  WHERE t.destination_wallet_id = w.id AND t.type = 'transfer' AND t.deleted_at IS NULL), 0)
       AS saldo
  FROM public.wallets w;

CREATE TEMP TABLE _pares ON COMMIT DROP AS
SELECT o.id AS salida, i.id AS entrada, i.wallet_id AS destino
  FROM public.transactions o
  JOIN public.transactions i
    ON (i.related_transaction_id = o.id OR o.related_transaction_id = i.id)
 WHERE o.type = 'transfer' AND i.type = 'transfer'
   AND o.amount > 0 AND i.amount = -o.amount
   AND o.workspace_id = i.workspace_id
   AND o.currency_code = i.currency_code
   AND o.deleted_at IS NULL AND i.deleted_at IS NULL
   AND o.destination_wallet_id IS NULL AND i.destination_wallet_id IS NULL;

-- Todo lo que no se pueda fusionar sin perder algo corta acá, antes de tocar
-- una sola fila: mejor revisarlo a mano que adivinar.
DO $$
DECLARE
    n int := (SELECT count(*) FROM _pares);
BEGIN
    IF n <> (SELECT count(DISTINCT salida) FROM _pares)
       OR n <> (SELECT count(DISTINCT entrada) FROM _pares) THEN
        RAISE EXCEPTION 'Hay patas con más de una pareja posible: revisar a mano';
    END IF;

    -- Los comprobantes viven en una ruta con el id del movimiento: moverlos de
    -- fila rompería la ruta. Hoy no hay ninguno en una pata entrante.
    IF EXISTS (SELECT 1 FROM public.transaction_attachments a
                 JOIN _pares p ON p.entrada = a.transaction_id
                WHERE a.deleted_at IS NULL) THEN
        RAISE EXCEPTION 'Una pata entrante tiene comprobantes adjuntos: revisar a mano';
    END IF;

    -- Una marca de revisión o un "revisado hasta acá" en la pata que se da de
    -- baja se perdería sin aviso.
    IF EXISTS (SELECT 1 FROM public.transactions t JOIN _pares p ON p.entrada = t.id
                WHERE t.is_checkpoint OR COALESCE(t.status, 'draft') <> 'draft') THEN
        RAISE EXCEPTION 'Una pata entrante tiene estado o hito de revisión: revisar a mano';
    END IF;

    RAISE NOTICE '% transferencias para fusionar', n;
END $$;

-- La saliente dice a dónde fue. El trigger de DB/051 valida el destino:
-- mismo espacio, misma moneda, una billetera que recibe movimientos.
UPDATE public.transactions t
   SET destination_wallet_id = p.destino
  FROM _pares p
 WHERE t.id = p.salida;

-- La entrante se da de baja. Lógico: queda en la base, apuntando a la saliente.
UPDATE public.transactions t
   SET deleted_at = now()
  FROM _pares p
 WHERE t.id = p.entrada;

-- La prueba: ningún saldo se movió.
DO $$
DECLARE
    distintas int;
BEGIN
    SELECT count(*) INTO distintas
      FROM _saldos_antes a
      JOIN (
        SELECT w.id,
               w.initial_balance
             + COALESCE((SELECT SUM(CASE WHEN t.type IN ('income', 'contribution') THEN t.amount ELSE -t.amount END)
                           FROM public.transactions t
                          WHERE t.wallet_id = w.id AND t.deleted_at IS NULL), 0)
             + COALESCE((SELECT SUM(t.amount)
                           FROM public.transactions t
                          WHERE t.destination_wallet_id = w.id AND t.type = 'transfer' AND t.deleted_at IS NULL), 0)
               AS saldo
          FROM public.wallets w
      ) d USING (id)
     WHERE a.saldo <> d.saldo;

    IF distintas > 0 THEN
        RAISE EXCEPTION 'Cambió el saldo de % billetera(s): no se fusiona nada', distintas;
    END IF;

    RAISE NOTICE 'Saldos verificados: no cambió ninguno';
END $$;
