/**
 * Días del negocio.
 *
 * Los movimientos tienen fecha, no hora: la hora con que se guardan es un
 * accidente (09:00 los importados, 12:00 los cargados a mano). Comparar contra
 * "ahora" hacía que un pago con "Se paga hoy" no contara a las 11:30 y sí a las
 * 12:30: un arqueo de Bancos cuadró a las 11:35 y dejó de cuadrar a las 12:00
 * sin que nadie tocara nada (2026-11-20).
 *
 * Todo lo que decide si la plata "ya se movió" compara DÍAS con estas
 * funciones. Es la misma regla que `dia_local()` en la base (DB/053), con la
 * misma zona: `check:saldos` prueba que den lo mismo.
 */

export const ZONA_DEL_NEGOCIO = 'America/Argentina/Buenos_Aires';

/** 'YYYY-MM-DD'. Se compara como texto: el orden alfabético es el cronológico. */
export type Dia = string;

const formato = new Intl.DateTimeFormat('en-CA', {
  timeZone: ZONA_DEL_NEGOCIO,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const SOLO_DIA = /^\d{4}-\d{2}-\d{2}$/;

/**
 * El día de un momento, en la zona del negocio.
 *
 * Un 'YYYY-MM-DD' suelto ya ES un día y se devuelve tal cual: pasado por
 * `new Date()` se leería como medianoche UTC, que en Argentina es el día
 * anterior.
 */
export function diaDe(valor: string | number | Date): Dia {
  if (typeof valor === 'string' && SOLO_DIA.test(valor)) return valor;
  const d = valor instanceof Date ? valor : new Date(valor);
  if (Number.isNaN(d.getTime())) throw new RangeError(`Fecha inválida: ${String(valor)}`);
  return formato.format(d);
}

/** Hoy, en la zona del negocio. */
export const hoy = (ahora: number | Date = Date.now()): Dia => diaDe(ahora);

/** El día `n` días después (o antes, con `n` negativo). */
export function sumarDias(dia: Dia, n: number): Dia {
  const [y, m, d] = dia.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** Cuántos días van de `desde` a `hasta`. Negativo si `hasta` es antes. */
export function diasEntre(desde: Dia, hasta: Dia): number {
  const aUtc = (x: Dia) => {
    const [y, m, d] = x.split('-').map(Number);
    return Date.UTC(y, m - 1, d);
  };
  return Math.round((aUtc(hasta) - aUtc(desde)) / 86400000);
}

/** '20/11' o, si no es de este año, '20/11/2025'. */
export function mostrarDia(dia: Dia, referencia: Dia = hoy()): string {
  const [y, m, d] = dia.split('-');
  return y === referencia.slice(0, 4) ? `${d}/${m}` : `${d}/${m}/${y}`;
}
