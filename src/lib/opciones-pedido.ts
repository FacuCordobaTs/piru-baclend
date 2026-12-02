/**
 * Extras e ingredientes de los ítems de un pedido, resueltos contra la carta del local.
 *
 * Las altas públicas (`POST /public/delivery/create` y `/public/takeaway/create`) reciben cada
 * extra como `{ id, nombre, precio }` y antes sumaban ese precio tal como llegaba: un cliente
 * podía mandar un extra con precio 0 o uno que no era de ese producto. Acá cada extra se busca por
 * su ID entre los que el local ofrece para ese producto (`producto_agregado` + `agregado` activo
 * del mismo local) y el nombre y el precio salen de la base. Los ingredientes que no son del
 * producto se descartan. Un canje con puntos no lleva extras: se cobraría $0 por ellos.
 *
 * La sala (pedido en grupo, `lib/sala-precios.ts`) lee la carta con la misma regla.
 */
import { and, eq, inArray } from 'drizzle-orm'
import type { MySql2Database } from 'drizzle-orm/mysql2'
import {
  agregado as AgregadoTable,
  ingrediente as IngredienteTable,
  productoAgregado as ProductoAgregadoTable,
  productoIngrediente as ProductoIngredienteTable,
} from '../db/schema'

export type ExtraCarta = { productoId: number; id: number; nombre: string; precio: string }
export type IngredienteCarta = { productoId: number; id: number; nombre: string }
export type OpcionesCarta = { extras: ExtraCarta[]; ingredientes: IngredienteCarta[] }

/** Los extras activos que el local ofrece para cada producto y los ingredientes de cada uno. */
export async function leerOpcionesCarta(
  db: MySql2Database<any>,
  restauranteId: number,
  productoIds: number[],
): Promise<OpcionesCarta> {
  if (productoIds.length === 0) return { extras: [], ingredientes: [] }
  const [extras, ingredientes] = await Promise.all([
    db.select({
      productoId: ProductoAgregadoTable.productoId,
      id: AgregadoTable.id,
      nombre: AgregadoTable.nombre,
      precio: AgregadoTable.precio,
    }).from(ProductoAgregadoTable)
      .innerJoin(AgregadoTable, eq(ProductoAgregadoTable.agregadoId, AgregadoTable.id))
      .where(and(
        inArray(ProductoAgregadoTable.productoId, productoIds),
        eq(AgregadoTable.restauranteId, restauranteId),
        eq(AgregadoTable.activo, true),
      )),
    db.select({
      productoId: ProductoIngredienteTable.productoId,
      id: IngredienteTable.id,
      nombre: IngredienteTable.nombre,
    }).from(ProductoIngredienteTable)
      .innerJoin(IngredienteTable, eq(ProductoIngredienteTable.ingredienteId, IngredienteTable.id))
      .where(inArray(ProductoIngredienteTable.productoId, productoIds)),
  ])
  return { extras, ingredientes }
}

type ItemConOpciones = {
  productoId: number
  agregados?: Array<{ id: number }>
  ingredientesExcluidos?: number[]
  esCanjePuntos?: boolean
}

export type OpcionesItem = {
  agregados: Array<{ id: number; nombre: string; precio: string }>
  ingredientesExcluidos: number[]
}

/**
 * Para cada ítem (en el mismo orden), los extras con nombre y precio de la carta y los
 * ingredientes excluidos que son del producto. Falla si un extra no se ofrece para ese producto
 * (o ya no está activo). `nombres` sirve para el mensaje de error.
 */
export function resolverOpcionesItems(
  items: ItemConOpciones[],
  carta: OpcionesCarta,
  nombres: Map<number, string> = new Map(),
): { ok: true; opciones: OpcionesItem[] } | { ok: false; error: string } {
  const opciones: OpcionesItem[] = []
  for (const item of items) {
    const extras = new Map(carta.extras.filter((e) => e.productoId === item.productoId).map((e) => [e.id, e]))
    const pedidos = item.esCanjePuntos ? [] : [...new Set((item.agregados ?? []).map((a) => a.id))]
    const faltante = pedidos.find((id) => !extras.has(id))
    if (faltante !== undefined) {
      const nombre = nombres.get(item.productoId)
      return { ok: false, error: `Un extra${nombre ? ` de ${nombre}` : ''} ya no está disponible. Revisá tu pedido.` }
    }
    const ingredientes = new Set(carta.ingredientes.filter((i) => i.productoId === item.productoId).map((i) => i.id))
    opciones.push({
      agregados: pedidos.map((id) => {
        const extra = extras.get(id)!
        const precio = parseFloat(String(extra.precio))
        return { id: extra.id, nombre: extra.nombre, precio: (Number.isFinite(precio) ? precio : 0).toFixed(2) }
      }),
      ingredientesExcluidos: [...new Set(item.ingredientesExcluidos ?? [])].filter((id) => ingredientes.has(id)),
    })
  }
  return { ok: true, opciones }
}
