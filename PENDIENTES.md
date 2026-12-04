# Pendientes

Lo que quedó abierto, en orden. Se saca lo terminado al cerrar cada sesión
(ver "Cierre de cada pedido y de la sesión" en `AGENTS.md`). La historia está
en Git, no acá.

Actualizado: 2026-12-04.

## Para decidir con los socios de Samurai

1. **Saldo inicial real de las billeteras.** Todas arrancaron en 0, y en
   nov–dic 2025 se cargaron gastos sin los ingresos de esas semanas: la plata
   al 31/12/2025 da −$1.268.334 en "De la ganancia a la caja". Los arqueos
   corrigieron la caja después, así que cargar ahora un saldo inicial movería
   todos los saldos: es una decisión sobre datos reales, no una migración.
2. **Qué fueron los −$5.149.991 de diferencias de arqueo de 2026.** No son
   resultado (decidido el 2026-11-30), pero si fueron gastos sin cargar, la
   ganancia real es menor que la que muestra Reportes.

## Código

3. **Cotizaciones reales.** `EXCHANGE_RATES` (`src/lib/mock-data.ts`) son de
   prueba: el dólar fijo a $1.150. Billeteras e Inicio ya no las usan, y
   Reportes tampoco con una sola moneda en el filtro, pero con "Todas" en un
   espacio mixto (el Principal de Mati: pesos y dólares) Reportes, el Inicio
   (ingresos y egresos del mes), Top categorías y Presupuestos siguen
   convirtiendo con ellas. Falta decidir de dónde salen las cotizaciones.
4. **La carga normal convierte una consulta fallida en una lista vacía**
   (`hydrate` en `src/stores/finance-store.ts`): si falla la de movimientos al
   abrir la app, se ven los saldos en cero en vez del aviso de error. El
   refresco en segundo plano ya no lo hace (descarta todo); la carga normal
   quedó como estaba para no cambiar qué ve un colaborador.
