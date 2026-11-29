/**
 * Costo de canje por variante (puro, sin DB).
 *
 * Cada variante primaria (grupo 1) puede tener su propio costo en puntos:
 * - `null`/`undefined`: cuesta lo mismo que el producto (`producto_puntos.puntos_necesarios`);
 * - `0`: esa variante no se canjea;
 * - `> 0`: su costo propio.
 * Las variantes secundarias (grupo 2) no cambian el costo del canje.
 *
 * La tienda (`web/src/features/tienda/puntosCanje.ts`) repite estas reglas: si cambian, cambian las dos.
 */

export type PuntosVariante = { puntosNecesarios?: number | string | null; grupo?: number | null; activo?: boolean | null }

function entero(valor: number | string | null | undefined): number | null {
  if (valor === null || valor === undefined || valor === '') return null
  const n = Number(valor)
  return Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : null
}

/** Puntos que cuesta canjear una unidad del producto con esa variante (0 = no canjeable). */
export function puntosCanjeVariante(
  puntosProducto: number | string | null | undefined,
  variante?: PuntosVariante | null,
): number {
  const base = entero(puntosProducto) ?? 0
  if (!variante || (variante.grupo != null && variante.grupo !== 1)) return base
  return entero(variante.puntosNecesarios) ?? base
}

/** Variantes primarias activas que se pueden canjear (costo > 0). */
export function variantesCanjeables<V extends PuntosVariante>(
  puntosProducto: number | string | null | undefined,
  variantes: V[],
): V[] {
  return variantes.filter((v) => (v.grupo == null || v.grupo === 1) && v.activo !== false && puntosCanjeVariante(puntosProducto, v) > 0)
}

/**
 * Si el producto se puede canjear de alguna forma. Con variantes primarias el cliente
 * elige una, así que basta con que una sea canjeable; sin variantes manda el costo del producto.
 */
export function productoCanjeable(
  puntosProducto: number | string | null | undefined,
  variantes: PuntosVariante[] = [],
): boolean {
  const primarias = variantes.filter((v) => (v.grupo == null || v.grupo === 1) && v.activo !== false)
  if (primarias.length === 0) return (entero(puntosProducto) ?? 0) > 0
  return variantesCanjeables(puntosProducto, primarias).length > 0
}
