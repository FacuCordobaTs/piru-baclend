import { Hono } from 'hono'
import { drizzle } from 'drizzle-orm/mysql2'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import { pool } from '../db'
import { authMiddleware } from '../middleware/auth'
import { requireModulo } from '../middleware/modulo'
import { MODULE_KEYS } from '../lib/modulos'
import {
  categoria as CategoriaTable,
  itemPedidoUnificado as ItemPedidoUnificadoTable,
  kdsItemListo as KdsItemListoTable,
  pedidoUnificado as PedidoUnificadoTable,
  producto as ProductoTable,
} from '../db/schema'
import { buildPedidosWhere, emitirEventoPedido, selectPedidosEnriquecidos } from '../lib/pedidos-activos'

/**
 * Pantalla de cocina (módulo `kds`). Los estados del pedido se cambian con el endpoint de
 * siempre (`PUT /pedido-unificado/:id/estado`), así el KDS y la lista de Pedidos ven lo mismo y
 * conservan sus efectos (puntos, tracking del cliente, stock). Acá vive sólo lo propio de la
 * cocina: la lista con la categoría de cada ítem (para las áreas) y los ítems ya terminados.
 */
export const kdsRoute = new Hono()
  .use('*', authMiddleware)
  .use('*', requireModulo(MODULE_KEYS.KDS))

  .get('/pedidos', async (c) => {
    const db = drizzle(pool)
    const restauranteId = Number((c as any).user?.id)
    if (!Number.isInteger(restauranteId)) return c.json({ success: false, message: 'No autenticado' }, 401)

    // Mismo filtro que la lista de Pedidos (impagos ocultos, sucursal), sin los cerrados.
    const where = await buildPedidosWhere(db, restauranteId, 'all', c.req.query('sucursalId'), undefined, { excludeArchived: true })
    const pedidos: any[] = await selectPedidosEnriquecidos(db, where, { limit: 150 })

    const pedidoIds = pedidos.map((p) => p.id as number)
    const productoIds = [...new Set(pedidos.flatMap((p) => p.items.map((i: any) => i.productoId as number)))]

    const [listos, productos, categorias] = await Promise.all([
      pedidoIds.length === 0
        ? Promise.resolve([])
        : db.select({ itemPedidoId: KdsItemListoTable.itemPedidoId, listoAt: KdsItemListoTable.listoAt })
            .from(KdsItemListoTable)
            .where(and(eq(KdsItemListoTable.restauranteId, restauranteId), inArray(KdsItemListoTable.pedidoId, pedidoIds))),
      productoIds.length === 0
        ? Promise.resolve([])
        : db.select({ id: ProductoTable.id, categoriaId: ProductoTable.categoriaId })
            .from(ProductoTable)
            .where(inArray(ProductoTable.id, productoIds)),
      db.select({ id: CategoriaTable.id, nombre: CategoriaTable.nombre, esBebida: CategoriaTable.esBebida })
        .from(CategoriaTable)
        .where(eq(CategoriaTable.restauranteId, restauranteId))
        .orderBy(asc(CategoriaTable.orden), asc(CategoriaTable.id)),
    ])

    const listoPorItem = new Map(listos.map((l) => [l.itemPedidoId, l.listoAt]))
    const categoriaPorProducto = new Map(productos.map((p) => [p.id, p.categoriaId]))

    return c.json({
      success: true,
      data: {
        pedidos: pedidos.map((pedido) => ({
          ...pedido,
          items: pedido.items.map((item: any) => ({
            ...item,
            categoriaId: categoriaPorProducto.get(item.productoId) ?? null,
            listoAt: listoPorItem.get(item.id) ?? null,
          })),
        })),
        categorias,
      },
    })
  })

  // Tachar (o destachar) un ítem en la cocina. Llega a las otras pantallas por WebSocket.
  .put(
    '/pedidos/:pedidoId/items/:itemId/listo',
    zValidator('json', z.object({ listo: z.boolean() })),
    async (c) => {
      const db = drizzle(pool)
      const restauranteId = Number((c as any).user?.id)
      const pedidoId = Number(c.req.param('pedidoId'))
      const itemId = Number(c.req.param('itemId'))
      if (!Number.isInteger(pedidoId) || !Number.isInteger(itemId)) {
        return c.json({ success: false, message: 'Pedido o ítem inválido' }, 400)
      }
      const { listo } = c.req.valid('json')

      const [fila] = await db
        .select({ tipo: PedidoUnificadoTable.tipo, sucursalId: PedidoUnificadoTable.sucursalId })
        .from(ItemPedidoUnificadoTable)
        .innerJoin(PedidoUnificadoTable, eq(ItemPedidoUnificadoTable.pedidoId, PedidoUnificadoTable.id))
        .where(and(
          eq(ItemPedidoUnificadoTable.id, itemId),
          eq(ItemPedidoUnificadoTable.pedidoId, pedidoId),
          eq(PedidoUnificadoTable.restauranteId, restauranteId),
        ))
        .limit(1)
      if (!fila) return c.json({ success: false, message: 'Pedido no encontrado' }, 404)

      if (listo) {
        // Idempotente: tocar dos veces no mueve la hora en que se terminó.
        await db.insert(KdsItemListoTable)
          .values({ itemPedidoId: itemId, pedidoId, restauranteId })
          .onDuplicateKeyUpdate({ set: { itemPedidoId: sql`${KdsItemListoTable.itemPedidoId}` } })
      } else {
        await db.delete(KdsItemListoTable).where(and(
          eq(KdsItemListoTable.itemPedidoId, itemId),
          eq(KdsItemListoTable.restauranteId, restauranteId),
        ))
      }

      await emitirEventoPedido(db, {
        restauranteId,
        pedidoId,
        tipo: fila.tipo,
        sucursalId: fila.sucursalId,
        event: 'upsert',
        reason: 'updated',
      })

      return c.json({ success: true, data: { itemId, listo } })
    },
  )
