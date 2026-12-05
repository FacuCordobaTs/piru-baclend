/**
 * Precios del pedido en grupo (sala), calculados siempre en el servidor.
 *
 * La sala guarda los ítems en memoria (`websocket/manager.ts`) y antes usaba el `precioUnitario`
 * y los extras que mandaba el navegador: cualquiera podía armar un pedido con el precio que
 * quisiera. Acá cada ítem se resuelve contra la carta del local, con las mismas reglas que el
 * alta individual (`routes/public.ts`): precio del producto o de su variante, más la segunda
 * variante, con el descuento propio vigente del producto y los extras al precio del catálogo.
 * Las ofertas de campaña no se aplican en la sala (tienen cupo y se atribuyen a un comprador).
 *
 * Se usa al agregar (para que todos vean el precio real) y otra vez al confirmar (la carta pudo
 * cambiar mientras el grupo elegía).
 */
import { resolverVariantesExtra, type VarianteExtraElegida } from './variantes-extra'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import type { MySql2Database } from 'drizzle-orm/mysql2'
import { producto as ProductoTable, varianteProducto as VarianteProductoTable } from '../db/schema'
import { leerOpcionesCarta } from './opciones-pedido'
import { findZoneForPoint } from '../utils/geo'

export const CANTIDAD_MAXIMA_SALA = 99

type ConPrecio = { precio: string | number }

export type ProductoPrecio = ConPrecio & {
  descuento: number | null
  descuentoFechaInicio: Date | null
  descuentoFechaFin: Date | null
}

const numero = (v: string | number | null | undefined) => {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? ''))
  return Number.isFinite(n) ? n : 0
}

/** Descuento propio del producto si está vigente (mismo criterio que `isDiscountActive`). */
export function descuentoVigente(producto: Omit<ProductoPrecio, 'precio'>, ahora = new Date()): number {
  const pct = producto.descuento ?? 0
  if (!pct) return 0
  if (producto.descuentoFechaInicio && producto.descuentoFechaInicio > ahora) return 0
  if (producto.descuentoFechaFin && producto.descuentoFechaFin < ahora) return 0
  return Math.max(0, Math.min(100, pct))
}

/**
 * Precio unitario de un ítem: la variante primaria reemplaza el precio del producto, la segunda
 * suma; el descuento del producto va sobre eso y los extras se suman sin descuento.
 */
export function precioUnitarioSala(
  producto: ProductoPrecio,
  opciones: { variante?: ConPrecio | null; secundaria?: ConPrecio | null; variantesExtra?: ConPrecio[]; agregados?: ConPrecio[] } = {},
  ahora = new Date(),
): number {
  let base = opciones.variante ? numero(opciones.variante.precio) : numero(producto.precio)
  if (opciones.secundaria) base += numero(opciones.secundaria.precio)
  for (const v of opciones.variantesExtra ?? []) base += numero(v.precio)
  const pct = descuentoVigente(producto, ahora)
  if (pct > 0) base = base * (1 - pct / 100)
  const extras = (opciones.agregados ?? []).reduce((suma, a) => suma + numero(a.precio), 0)
  return Math.round((base + extras) * 100) / 100
}

/** Cantidad válida para un ítem de la sala, o `null`. */
export function cantidadSala(valor: unknown): number | null {
  const n = Number(valor)
  return Number.isInteger(n) && n >= 1 && n <= CANTIDAD_MAXIMA_SALA ? n : null
}

/** Lo que manda el navegador: sólo cuentan los IDs, la cantidad y la nota. */
export type ItemSalaPedido = {
  productoId: unknown
  cantidad: unknown
  varianteId?: unknown
  varianteSecundariaId?: unknown
  variantesExtraIds?: unknown
  agregados?: unknown
  ingredientesExcluidos?: unknown
  nota?: unknown
}

export type ItemSalaResuelto = {
  productoId: number
  cantidad: number
  precioUnitario: string
  /** Nombre con las variantes (`Burger - Doble`), como lo guardaba la sala. */
  nombreProducto: string
  imagenUrl: string | null
  varianteId?: number
  varianteNombre?: string
  varianteSecundariaId?: number
  varianteSecundariaNombre?: string
  /** Grupos 3+ elegidos (lib/variantes-extra.ts). */
  variantesExtra?: VarianteExtraElegida[]
  agregados: Array<{ id: number; nombre: string; precio: string }>
  ingredientesExcluidos: number[]
  ingredientesExcluidosNombres: string[]
  nota: string | null
}

export type ResultadoItemsSala = { ok: true; items: ItemSalaResuelto[] } | { ok: false; error: string }

const id = (v: unknown): number | null => {
  const n = Number(v)
  return Number.isSafeInteger(n) && n > 0 ? n : null
}

/** IDs de extras: acepta `[{ id }]` (tienda estándar y Páginas) o `[id]`. */
function idsAgregados(bruto: unknown): number[] {
  if (!Array.isArray(bruto)) return []
  return [...new Set(bruto.map((a) => id(a && typeof a === 'object' ? (a as { id?: unknown }).id : a)).filter((n): n is number => n !== null))]
}

const idsLista = (bruto: unknown): number[] =>
  Array.isArray(bruto) ? [...new Set(bruto.map(id).filter((n): n is number => n !== null))] : []

/**
 * Resuelve ítems de la sala contra la carta del local. Falla si un producto, una variante o un
 * extra no existe, no es de ese producto o ya no está disponible, si falta elegir una variante
 * obligatoria o si la cantidad no es válida. Los ingredientes que no son del producto se ignoran.
 */
export async function resolverItemsSala(
  db: MySql2Database<any>,
  restauranteId: number,
  pedidos: ItemSalaPedido[],
  ahora = new Date(),
): Promise<ResultadoItemsSala> {
  if (pedidos.length === 0) return { ok: true, items: [] }
  const productoIds = [...new Set(pedidos.map((p) => id(p.productoId)))]
  if (productoIds.some((p) => p === null)) return { ok: false, error: 'El producto no está disponible en la tienda.' }
  const ids = productoIds as number[]

  const [productos, variantes, { extras, ingredientes }] = await Promise.all([
    db.select({
      id: ProductoTable.id,
      nombre: ProductoTable.nombre,
      precio: ProductoTable.precio,
      descuento: ProductoTable.descuento,
      descuentoFechaInicio: ProductoTable.descuentoFechaInicio,
      descuentoFechaFin: ProductoTable.descuentoFechaFin,
      imagenUrl: ProductoTable.imagenUrl,
      permiteNota: ProductoTable.permiteNota,
    }).from(ProductoTable).where(and(
      inArray(ProductoTable.id, ids),
      eq(ProductoTable.restauranteId, restauranteId),
      isNull(ProductoTable.eventoSucursalId),
      eq(ProductoTable.activo, true),
      eq(ProductoTable.soloCanjePuntos, false),
    )),
    db.select({
      id: VarianteProductoTable.id,
      productoId: VarianteProductoTable.productoId,
      nombre: VarianteProductoTable.nombre,
      precio: VarianteProductoTable.precio,
      grupo: VarianteProductoTable.grupo,
    }).from(VarianteProductoTable).where(and(inArray(VarianteProductoTable.productoId, ids), eq(VarianteProductoTable.activo, true))),
    leerOpcionesCarta(db, restauranteId, ids),
  ])

  return armarItemsSala(pedidos, { productos, variantes, extras, ingredientes }, ahora)
}

export type CartaSala = {
  productos: Array<ProductoPrecio & { id: number; nombre: string; imagenUrl: string | null; permiteNota: boolean | null }>
  variantes: Array<{ id: number; productoId: number; nombre: string; precio: string; grupo: number }>
  extras: Array<{ productoId: number; id: number; nombre: string; precio: string }>
  ingredientes: Array<{ productoId: number; id: number; nombre: string }>
}

/** La parte pura de `resolverItemsSala` (con la carta ya leída), para poder probarla. */
export function armarItemsSala(pedidos: ItemSalaPedido[], carta: CartaSala, ahora = new Date()): ResultadoItemsSala {
  const productos = new Map(carta.productos.map((p) => [p.id, p]))
  const items: ItemSalaResuelto[] = []
  for (const pedido of pedidos) {
    const producto = productos.get(id(pedido.productoId) ?? 0)
    if (!producto) return { ok: false, error: 'Hay productos que ya no están disponibles en la tienda. Revisá el pedido.' }
    const cantidad = cantidadSala(pedido.cantidad)
    if (!cantidad) return { ok: false, error: `La cantidad de ${producto.nombre} no es válida.` }

    const delProducto = carta.variantes.filter((v) => v.productoId === producto.id)
    const primarias = delProducto.filter((v) => v.grupo === 1)
    const secundarias = delProducto.filter((v) => v.grupo === 2)
    const varianteId = id(pedido.varianteId)
    const secundariaId = id(pedido.varianteSecundariaId)
    const variante = varianteId ? primarias.find((v) => v.id === varianteId) : undefined
    const secundaria = secundariaId ? secundarias.find((v) => v.id === secundariaId) : undefined
    if ((varianteId && !variante) || (secundariaId && !secundaria))
      return { ok: false, error: `Una opción de ${producto.nombre} ya no está disponible. Revisá el pedido.` }
    if ((primarias.length > 0 && !variante) || (secundarias.length > 0 && !secundaria))
      return { ok: false, error: `Elegí las opciones de ${producto.nombre}.` }
    const extra = resolverVariantesExtra(delProducto, pedido.variantesExtraIds, { exigirTodos: true })
    if (!extra.ok) return { ok: false, error: `Elegí las opciones de ${producto.nombre}.` }

    const extrasDelProducto = new Map(carta.extras.filter((e) => e.productoId === producto.id).map((e) => [e.id, e]))
    const elegidos = idsAgregados(pedido.agregados)
    if (elegidos.some((e) => !extrasDelProducto.has(e)))
      return { ok: false, error: `Un extra de ${producto.nombre} ya no está disponible. Revisá el pedido.` }
    const agregados = elegidos.map((e) => {
      const extra = extrasDelProducto.get(e)!
      return { id: extra.id, nombre: extra.nombre, precio: numero(extra.precio).toFixed(2) }
    })

    const ingredientesDelProducto = new Map(carta.ingredientes.filter((i) => i.productoId === producto.id).map((i) => [i.id, i.nombre]))
    const ingredientesExcluidos = idsLista(pedido.ingredientesExcluidos).filter((i) => ingredientesDelProducto.has(i))

    const variantes = [variante?.nombre, secundaria?.nombre, ...extra.elegidas.map((v) => v.nombre)].filter(Boolean).join(' · ')
    const nota = producto.permiteNota && typeof pedido.nota === 'string' ? pedido.nota.trim().slice(0, 500) || null : null
    items.push({
      productoId: producto.id,
      cantidad,
      precioUnitario: precioUnitarioSala(producto, { variante, secundaria, variantesExtra: extra.elegidas, agregados }, ahora).toFixed(2),
      nombreProducto: variantes ? `${producto.nombre} - ${variantes}` : producto.nombre,
      imagenUrl: producto.imagenUrl,
      ...(variante ? { varianteId: variante.id, varianteNombre: variante.nombre } : {}),
      ...(secundaria ? { varianteSecundariaId: secundaria.id, varianteSecundariaNombre: secundaria.nombre } : {}),
      ...(extra.elegidas.length ? { variantesExtra: extra.elegidas } : {}),
      agregados,
      ingredientesExcluidos,
      ingredientesExcluidosNombres: ingredientesExcluidos.map((i) => ingredientesDelProducto.get(i)!),
      nota,
    })
  }
  return { ok: true, items }
}

export type ZonaEnvio = { nombre: string; precio: string | number; poligono: unknown; sucursalId: number | null }

export type DecisionEnvio =
  | { tipo: 'fijo'; deliveryFee: number }
  | { tipo: 'zona'; deliveryFee: number; zonaNombre: string; sucursalId: number | null }
  | { tipo: 'fuera' }

/**
 * Cuánto cuesta el envío de un pedido de sala, con las reglas del alta individual
 * (`POST /public/delivery/create`): con zonas y coordenadas, la zona donde cae la dirección (fuera
 * de todas no se toma); con «mismo precio para todos» (`direccionSoloTexto`), sin zonas o sin
 * coordenadas, el envío fijo del local; si el envío lo cobra la cadetería (`envioCobraCadeteria`), $0.
 * Nunca el monto que manda el navegador.
 */
export function decidirEnvioSala(
  restaurante: { direccionSoloTexto: boolean | null; deliveryFee: string | number | null; envioCobraCadeteria?: boolean | null },
  zonas: ZonaEnvio[],
  punto: { lat: number | null | undefined; lng: number | null | undefined },
): DecisionEnvio {
  if (restaurante.envioCobraCadeteria) return { tipo: 'fijo', deliveryFee: 0 }
  const fijo: DecisionEnvio = { tipo: 'fijo', deliveryFee: Math.max(0, numero(restaurante.deliveryFee)) }
  if (restaurante.direccionSoloTexto || punto.lat == null || punto.lng == null || zonas.length === 0) return fijo
  const zona = findZoneForPoint({ lat: punto.lat, lng: punto.lng }, zonas as Array<ZonaEnvio & { poligono: any }>)
  if (!zona) return { tipo: 'fuera' }
  return { tipo: 'zona', deliveryFee: Math.max(0, numero(zona.precio)), zonaNombre: zona.nombre, sucursalId: zona.sucursalId ?? null }
}
