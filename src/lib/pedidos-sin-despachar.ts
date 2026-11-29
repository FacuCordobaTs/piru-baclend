import { and, eq, inArray, lt, notInArray, sql } from 'drizzle-orm'
import { pedidoUnificado as PedidoUnificadoTable } from '../db/schema'
import { acreditarPuntosPedidoAprobado } from './puntos'
import { wsManager } from '../websocket/manager'

/**
 * Pedidos que quedaron abiertos y nunca pasaron por "Despachar" (`archived`).
 * La pantalla de Clientes sólo cuenta pedidos despachados, así que un local que
 * no usa ese botón ve menos clientes de los que tiene. Desde ahí se ofrece
 * despacharlos todos de una.
 *
 * Sólo se tocan los pedidos con más de `ANTIGUEDAD_MINIMA_MS`: los recientes
 * pueden estar todavía en la cocina o en la calle y despacharlos los sacaría
 * del tablero del Dashboard en plena operación.
 */
export const ANTIGUEDAD_MINIMA_MS = 12 * 60 * 60 * 1000
const ESTADOS_EXCLUIDOS = ['archived', 'cancelled'] as const
const LOTE = 500

function condicion(restauranteId: number, ahora: Date) {
  return and(
    eq(PedidoUnificadoTable.restauranteId, restauranteId),
    notInArray(PedidoUnificadoTable.estado, [...ESTADOS_EXCLUIDOS]),
    lt(PedidoUnificadoTable.createdAt, new Date(ahora.getTime() - ANTIGUEDAD_MINIMA_MS)),
  )
}

export async function contarPedidosSinDespachar(db: any, restauranteId: number, ahora = new Date()) {
  const [fila] = await db
    .select({ cantidad: sql<number>`COUNT(*)` })
    .from(PedidoUnificadoTable)
    .where(condicion(restauranteId, ahora))
  return Number(fila?.cantidad ?? 0)
}

/**
 * Pasa a `archived` todos los pedidos sin despachar con los mismos efectos que el
 * botón "Despachar" del Dashboard (`PUT /pedido-unificado/:id/estado`): acredita
 * los puntos del club y avisa a los tableros conectados (un solo ADMIN_UPDATE por
 * tipo y sucursal: un evento por pedido haría recargar el Dashboard cientos de
 * veces). No avisa a los clientes: son pedidos viejos y un mensaje de "tu pedido salió" a esta altura confunde.
 */
export async function despacharPedidosSinDespachar(db: any, restauranteId: number, ahora = new Date()) {
  let despachados = 0
  const avisos = new Map<string, { tipo: string; sucursalId: number | null }>()
  // Por lotes: un local con meses sin despachar puede tener miles.
  for (;;) {
    const pedidos: { id: number; tipo: 'delivery' | 'takeaway' | 'mesa'; sucursalId: number | null }[] = await db
      .select({
        id: PedidoUnificadoTable.id,
        tipo: PedidoUnificadoTable.tipo,
        sucursalId: PedidoUnificadoTable.sucursalId,
      })
      .from(PedidoUnificadoTable)
      .where(condicion(restauranteId, ahora))
      .limit(LOTE)
    if (!pedidos.length) break
    const ids = pedidos.map((p) => p.id)
    // Se repite la condición: si otro dispositivo canceló uno en el medio, no se pisa.
    await db
      .update(PedidoUnificadoTable)
      .set({ estado: 'archived', updatedAt: new Date() })
      .where(and(condicion(restauranteId, ahora), inArray(PedidoUnificadoTable.id, ids)))
    for (const p of pedidos) {
      try {
        await acreditarPuntosPedidoAprobado(db, p.id)
      } catch (err) {
        console.error('Error acreditando puntos al despachar en lote:', err)
      }
      avisos.set(`${p.tipo}:${p.sucursalId ?? ''}`, { tipo: p.tipo, sucursalId: p.sucursalId ?? null })
      // Los mozos no recargan con ADMIN_UPDATE: una mesa vieja que seguía abierta se les cierra.
      if (p.tipo === 'mesa') {
        wsManager.broadcastMozoOrderEvent(restauranteId, p.sucursalId, {
          event: 'remove', reason: 'estado', tipo: p.tipo, pedidoId: p.id, sucursalId: p.sucursalId ?? null,
        })
      }
    }
    despachados += pedidos.length
    if (pedidos.length < LOTE) break
  }
  for (const a of avisos.values()) {
    wsManager.broadcastAdminUpdate(restauranteId, a.tipo, { sucursalId: a.sucursalId })
  }
  console.log(`[despacho-lote] restaurante=${restauranteId} pedidos=${despachados}`)
  return despachados
}
