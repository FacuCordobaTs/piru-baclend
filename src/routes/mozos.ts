import { isNull } from 'drizzle-orm'
import { createHash } from 'node:crypto'
import { Hono } from 'hono'
import { z } from 'zod'
import { zValidator } from '@hono/zod-validator'
import { and, asc, eq, inArray, notInArray } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/mysql2'
import { pool } from '../db'
import {
  agregado as AgregadoTable,
  categoria as CategoriaTable,
  ingrediente as IngredienteTable,
  itemPedidoUnificado as ItemPedidoUnificadoTable,
  mesaLocal as MesaLocalTable,
  pedidoUnificado as PedidoUnificadoTable,
  producto as ProductoTable,
  productoAgregado as ProductoAgregadoTable,
  productoIngrediente as ProductoIngredienteTable,
  varianteProducto as VarianteProductoTable,
} from '../db/schema'
import { staffAuthMiddleware, type StaffContext } from '../middleware/staff'
import { MODULE_KEYS, tieneModuloActivo } from '../lib/modulos'
import { emitirEventoPedido } from '../lib/pedidos-activos'
import { cantidadImpresaTrasEdicion } from '../lib/comanda-impresion'
import {
  ejecutarMutacionPos,
  reservarMesaLocal,
  resolverItemPos,
  respuestaPedidoEditable,
} from './pedido-unificado'
import { gruposVariantesExtra } from '../lib/variantes-extra'

const ESTADOS_CERRADOS = ['archived', 'cancelled', 'delivered'] as const
const itemSchema = z.object({
  productoId: z.number().int().positive(),
  varianteId: z.number().int().positive().nullable().optional(),
  varianteSecundariaId: z.number().int().positive().nullable().optional(),
  variantesExtraIds: z.array(z.number().int().positive()).max(20).optional(),
  cantidad: z.number().int().positive(),
  ingredientesExcluidos: z.array(z.number().int().positive()).default([]),
  agregados: z.array(z.object({ id: z.number().int().positive() })).default([]),
  nota: z.string().trim().max(500).nullable().optional(),
})
const crearPedidoSchema = z.object({
  mesaLocalId: z.number().int().positive(),
  nombreCliente: z.string().trim().max(255).optional(),
  notas: z.string().trim().max(500).optional(),
  items: z.array(itemSchema).min(1).max(100),
})
const editarItemSchema = itemSchema.extend({ version: z.number().int().positive() })
// Lo que el mozo confirma junto viaja en `items` y sale en una sola comanda. El
// cuerpo de un solo ítem sigue valiendo para las PWA que todavía no se actualizaron.
const agregarItemsSchema = z.union([
  z.object({ version: z.number().int().positive(), items: z.array(itemSchema).min(1).max(100) }),
  editarItemSchema.transform(({ version, ...item }) => ({ version, items: [item] })),
])
const eliminarItemSchema = z.object({ version: z.number().int().positive() })
const editarPedidoSchema = z.object({
  version: z.number().int().positive(),
  nombreCliente: z.string().trim().max(255).nullable().optional(),
  notas: z.string().trim().max(500).nullable().optional(),
}).refine((body) => body.nombreCliente !== undefined || body.notas !== undefined, 'No hay cambios para guardar')

function staff(c: any) {
  return (c as StaffContext).staff
}

/**
 * El teléfono del mozo no tiene impresora: cada mutación viaja por WebSocket
 * marcada como `origenMozo` para que el admin del local saque la comanda que el
 * mozo acaba de enviar. `cantidad_impresa` es lo que separa lo nuevo del resto
 * —los ítems que el mozo agrega nacen en 0 y una edición conserva lo ya impreso
 * cuando la configuración no cambió—, así que el admin imprime sólo el delta.
 * Ver `lib/comanda-impresion.ts` y el contrato de `/pedido-unificado/:id/impreso`.
 *
 * `shouldPrint` se decide en cada ruta: lo que agrega o cambia productos se manda
 * a cocina; borrar un ítem o editar nombre/notas sólo refresca la lista.
 */
const origenMozoDeLaApp = { origenMozo: true } as const

/**
 * La app de mozos opera sobre la sucursal del principal; si no tiene una
 * asignada, sobre todo el restaurante.
 */
async function requireMozoScope(c: any, next: any) {
  const principal = staff(c)
  const db = drizzle(pool)
  const [pos, mesas] = await Promise.all([
    tieneModuloActivo(db, principal.restauranteId, MODULE_KEYS.POS),
    tieneModuloActivo(db, principal.restauranteId, MODULE_KEYS.MESAS),
  ])
  if (!pos || !mesas) return c.json({ success: false, code: 'MODULO_REQUERIDO', message: 'La operación de mozos requiere los módulos POS y Mesas activos' }, 403)
  await next()
}

/** Un pedido del restaurante; si el mozo tiene sucursal, restringido a ella. */
async function pedidoEnAlcance(db: any, principal: ReturnType<typeof staff>, pedidoId: number) {
  const condiciones = [
    eq(PedidoUnificadoTable.id, pedidoId),
    eq(PedidoUnificadoTable.restauranteId, principal.restauranteId),
  ]
  if (principal.sucursalId != null) condiciones.push(eq(PedidoUnificadoTable.sucursalId, principal.sucursalId))
  const [pedido] = await db.select().from(PedidoUnificadoTable).where(and(...condiciones)).limit(1)
  return pedido ?? null
}

async function respuestaErrorMutacion(c: any, db: any, principal: ReturnType<typeof staff>, pedidoId: number, resultado: any) {
  const pedido = await respuestaPedidoEditable(db, principal.restauranteId, pedidoId)
  const code = resultado.error || 'ITEM_INVALIDO'
  const status = code === 'VERSION_CONFLICT' || code === 'PEDIDO_NO_EDITABLE' ? 409 : resultado.error === 'NOT_FOUND' ? 404 : 422
  return c.json({ success: false, code, message: resultado.message || 'No se pudo editar el pedido', data: { pedido } }, status)
}

const mozosRoute = new Hono()
  .use('*', staffAuthMiddleware)
  .use('*', requireMozoScope)

/** Catálogo reducido, con ETag: la PWA puede conservarlo y revalidarlo offline. */
mozosRoute.get('/menu', async (c) => {
  const db = drizzle(pool)
  const principal = staff(c)
  const productos = await db.select({
    id: ProductoTable.id, categoriaId: ProductoTable.categoriaId, nombre: ProductoTable.nombre,
    descripcion: ProductoTable.descripcion, precio: ProductoTable.precio, imagenUrl: ProductoTable.imagenUrl,
    descuento: ProductoTable.descuento, tieneVariantes: ProductoTable.tieneVariantes, orden: ProductoTable.orden,
    tituloVariantesPrimarias: ProductoTable.tituloVariantesPrimarias,
    tituloVariantesSecundarias: ProductoTable.tituloVariantesSecundarias,
    titulosVariantesExtra: ProductoTable.titulosVariantesExtra,
    tituloExtrasPrimarios: ProductoTable.tituloExtrasPrimarios,
    tituloExtrasSecundarios: ProductoTable.tituloExtrasSecundarios,
    permiteNota: ProductoTable.permiteNota, tituloNota: ProductoTable.tituloNota,
  }).from(ProductoTable).where(and(eq(ProductoTable.restauranteId, principal.restauranteId), isNull(ProductoTable.eventoSucursalId), eq(ProductoTable.activo, true), eq(ProductoTable.soloCanjePuntos, false)))
    .orderBy(asc(ProductoTable.orden), asc(ProductoTable.id))
  const categorias = await db.select({ id: CategoriaTable.id, nombre: CategoriaTable.nombre })
    .from(CategoriaTable).where(eq(CategoriaTable.restauranteId, principal.restauranteId)).orderBy(asc(CategoriaTable.nombre))
  const data = await Promise.all(productos.map(async (producto) => {
    const [variantes, ingredientes, agregados] = await Promise.all([
      db.select({ id: VarianteProductoTable.id, nombre: VarianteProductoTable.nombre, precio: VarianteProductoTable.precio, grupo: VarianteProductoTable.grupo })
        .from(VarianteProductoTable).where(and(eq(VarianteProductoTable.productoId, producto.id), eq(VarianteProductoTable.activo, true))),
      // `ingrediente` no tiene columna `activo`: el alta/baja se maneja en producto_ingrediente
      db.select({ id: IngredienteTable.id, nombre: IngredienteTable.nombre })
        .from(ProductoIngredienteTable).innerJoin(IngredienteTable, eq(ProductoIngredienteTable.ingredienteId, IngredienteTable.id))
        .where(eq(ProductoIngredienteTable.productoId, producto.id)),
      db.select({ id: AgregadoTable.id, nombre: AgregadoTable.nombre, precio: AgregadoTable.precio, grupo: ProductoAgregadoTable.grupo })
        .from(ProductoAgregadoTable).innerJoin(AgregadoTable, eq(ProductoAgregadoTable.agregadoId, AgregadoTable.id))
        .where(and(eq(ProductoAgregadoTable.productoId, producto.id), eq(AgregadoTable.activo, true))),
    ])
    return {
      ...producto,
      variantes: variantes.filter((variante) => variante.grupo === 1),
      variantesSecundarias: variantes.filter((variante) => variante.grupo === 2),
      gruposVariantesExtra: gruposVariantesExtra(variantes, producto.titulosVariantesExtra),
      ingredientes,
      agregados,
      agregadosPrimarios: agregados.filter((agregado) => agregado.grupo === 1),
      agregadosSecundarios: agregados.filter((agregado) => agregado.grupo === 2),
    }
  }))
  const payload = { categorias, productos: data }
  const etag = `"${createHash('sha256').update(JSON.stringify(payload)).digest('base64url')}"`
  if (c.req.header('If-None-Match') === etag) return c.body(null, 304, { ETag: etag, 'Cache-Control': 'private, max-age=300, must-revalidate' })
  return c.json({ success: true, data: payload }, 200, { ETag: etag, 'Cache-Control': 'private, max-age=300, must-revalidate' })
})

/** Resumen mínimo para el grid táctil, limitado a la sucursal del principal (o a todo el restaurante si no tiene una). */
mozosRoute.get('/mesas', async (c) => {
  const db = drizzle(pool)
  const principal = staff(c)
  const condMesas = [eq(MesaLocalTable.restauranteId, principal.restauranteId), eq(MesaLocalTable.activo, true)]
  if (principal.sucursalId != null) condMesas.push(eq(MesaLocalTable.sucursalId, principal.sucursalId))
  const mesas = await db.select().from(MesaLocalTable).where(and(...condMesas)).orderBy(asc(MesaLocalTable.orden), asc(MesaLocalTable.id))
  const ids = mesas.map((mesa) => mesa.id)
  const condAbiertos = [eq(PedidoUnificadoTable.restauranteId, principal.restauranteId), inArray(PedidoUnificadoTable.mesaLocalId, ids), notInArray(PedidoUnificadoTable.estado, [...ESTADOS_CERRADOS])]
  if (principal.sucursalId != null) condAbiertos.push(eq(PedidoUnificadoTable.sucursalId, principal.sucursalId))
  const abiertos = ids.length ? await db.select({ id: PedidoUnificadoTable.id, mesaLocalId: PedidoUnificadoTable.mesaLocalId, estado: PedidoUnificadoTable.estado, total: PedidoUnificadoTable.total, version: PedidoUnificadoTable.version, updatedAt: PedidoUnificadoTable.updatedAt })
    .from(PedidoUnificadoTable).where(and(...condAbiertos)) : []
  const porMesa = new Map(abiertos.map((pedido) => [pedido.mesaLocalId, pedido]))
  return c.json({ success: true, data: mesas.map((mesa) => ({ ...mesa, pedido: porMesa.get(mesa.id) ?? null })) })
})

mozosRoute.get('/pedidos/:id{[0-9]+}', async (c) => {
  const db = drizzle(pool)
  const principal = staff(c)
  const pedidoId = Number(c.req.param('id'))
  const enAlcance = await pedidoEnAlcance(db, principal, pedidoId)
  if (!enAlcance) return c.json({ success: false, message: 'Pedido no encontrado' }, 404)
  return c.json({ success: true, data: await respuestaPedidoEditable(db, principal.restauranteId, pedidoId) })
})

mozosRoute.post('/pedidos', zValidator('json', crearPedidoSchema), async (c) => {
  const db = drizzle(pool)
  const principal = staff(c)
  const body = c.req.valid('json')
  const creado = await db.transaction(async (tx: any) => {
    const reserva = await reservarMesaLocal(tx, principal.restauranteId, body.mesaLocalId, principal.sucursalId)
    if ('error' in reserva) return reserva
    // Con sucursal asignada, la mesa debe ser de esa sucursal. Sin sucursal, el mozo
    // opera sobre cualquier mesa del restaurante y el pedido hereda la de la mesa.
    if (principal.sucursalId != null && reserva.mesa.sucursalId !== principal.sucursalId) return { error: 'MESA_SUCURSAL_INVALIDA' as const, message: 'La mesa no pertenece a tu sucursal' }
    const sucursalPedido = reserva.mesa.sucursalId ?? principal.sucursalId ?? null
    const items: any[] = []
    for (const entrada of body.items) {
      const item = await resolverItemPos(tx, principal.restauranteId, { ...entrada, version: 1 })
      if ('error' in item) return item
      items.push(item)
    }
    const total = items.reduce((sum, item) => sum + Number(item.precioUnitario) * item.cantidad, 0)
    const inserted = await tx.insert(PedidoUnificadoTable).values({
      restauranteId: principal.restauranteId, sucursalId: sucursalPedido, mesaLocalId: body.mesaLocalId,
      consumoEnLocal: true, tipo: 'mesa', estado: 'pending', total: total.toFixed(2),
      nombreCliente: body.nombreCliente || null, notas: body.notas || null, anotadoManualmente: true,
      // Igual que el POS: los pedidos tomados por el mozo nacen pagados (efectivo por
      // defecto), así la comanda se imprime apenas llega y la caja lo contabiliza.
      pagado: true, metodoPago: 'cash', creadoPorUsuarioId: principal.usuarioId,
    })
    const pedidoId = Number(inserted[0].insertId)
    await tx.insert(ItemPedidoUnificadoTable).values(items.map((item) => ({ pedidoId, ...item, cantidadImpresa: 0 })))
    return { pedidoId, sucursalId: sucursalPedido }
  })
  if (!('pedidoId' in creado)) return c.json({ success: false, code: creado.error, message: creado.message }, creado.error === 'MESA_OCUPADA' ? 409 : 422)
  const data = await respuestaPedidoEditable(db, principal.restauranteId, creado.pedidoId)
  await emitirEventoPedido(db, { restauranteId: principal.restauranteId, pedidoId: creado.pedidoId, tipo: 'mesa', sucursalId: creado.sucursalId, event: 'upsert', reason: 'created', shouldPrint: true, ...origenMozoDeLaApp })
  return c.json({ success: true, data }, 201)
})

mozosRoute.post('/pedidos/:id{[0-9]+}/items', zValidator('json', agregarItemsSchema), async (c) => {
  const db = drizzle(pool); const principal = staff(c); const pedidoId = Number(c.req.param('id')); const { version, items } = c.req.valid('json')
  const enAlcance = await pedidoEnAlcance(db, principal, pedidoId)
  if (!enAlcance) return c.json({ success: false, message: 'Pedido no encontrado' }, 404)
  // Todo el lote entra en una transacción y sale en un único evento: el admin
  // reclama el delta completo de una vez, en lugar de una comanda por producto.
  const resultado = await ejecutarMutacionPos(db, principal.restauranteId, pedidoId, version, async (tx) => {
    const resueltos = []
    for (const entrada of items) {
      const item = await resolverItemPos(tx, principal.restauranteId, entrada); if ('error' in item) return item
      resueltos.push(item)
    }
    const inserted = await tx.insert(ItemPedidoUnificadoTable).values(resueltos.map((item) => ({ pedidoId, ...item, cantidadImpresa: 0 })))
    // Un solo ítem conserva la auditoría de siempre; un lote la asienta en una fila.
    return resueltos.length === 1
      ? { operacion: 'agregar_item' as const, itemPedidoId: Number(inserted[0].insertId), despues: resueltos[0], reimprimeCocina: true }
      : { operacion: 'agregar_item' as const, itemPedidoId: null, despues: { items: resueltos }, reimprimeCocina: true }
  }, { id: principal.usuarioId, tipo: 'staff_mozo' })
  if (resultado.error) return respuestaErrorMutacion(c, db, principal, pedidoId, resultado)
  const data = await respuestaPedidoEditable(db, principal.restauranteId, pedidoId)
  await emitirEventoPedido(db, { restauranteId: principal.restauranteId, pedidoId, tipo: 'mesa', sucursalId: enAlcance.sucursalId, event: 'upsert', reason: 'updated', shouldPrint: true, ...origenMozoDeLaApp })
  return c.json({ success: true, data })
})

mozosRoute.put('/pedidos/:id{[0-9]+}/items/:itemId{[0-9]+}', zValidator('json', editarItemSchema), async (c) => {
  const db = drizzle(pool); const principal = staff(c); const pedidoId = Number(c.req.param('id')); const itemId = Number(c.req.param('itemId')); const body = c.req.valid('json')
  const enAlcance = await pedidoEnAlcance(db, principal, pedidoId)
  if (!enAlcance) return c.json({ success: false, message: 'Pedido no encontrado' }, 404)
  const resultado = await ejecutarMutacionPos(db, principal.restauranteId, pedidoId, body.version, async (tx, _pedido, items) => {
    const antes = items.find((item: any) => item.id === itemId); if (!antes) return { error: 'ITEM_NO_ENCONTRADO', message: 'El ítem no pertenece al pedido' }
    const item = await resolverItemPos(tx, principal.restauranteId, body); if ('error' in item) return item
    // Cocina ya vio este ítem si la configuración no cambió: sólo el delta de
    // cantidad es nuevo. Si cambió, la línea entera vuelve a salir.
    const cantidadImpresa = cantidadImpresaTrasEdicion(antes, item)
    await tx.update(ItemPedidoUnificadoTable).set({ ...item, cantidadImpresa }).where(and(eq(ItemPedidoUnificadoTable.id, itemId), eq(ItemPedidoUnificadoTable.pedidoId, pedidoId)))
    return { operacion: 'editar_item' as const, itemPedidoId: itemId, antes, despues: item, reimprimeCocina: true }
  }, { id: principal.usuarioId, tipo: 'staff_mozo' })
  if (resultado.error) return respuestaErrorMutacion(c, db, principal, pedidoId, resultado)
  const data = await respuestaPedidoEditable(db, principal.restauranteId, pedidoId)
  await emitirEventoPedido(db, { restauranteId: principal.restauranteId, pedidoId, tipo: 'mesa', sucursalId: enAlcance.sucursalId, event: 'upsert', reason: 'updated', shouldPrint: true, ...origenMozoDeLaApp })
  return c.json({ success: true, data })
})

mozosRoute.delete('/pedidos/:id{[0-9]+}/items/:itemId{[0-9]+}', zValidator('json', eliminarItemSchema), async (c) => {
  const db = drizzle(pool); const principal = staff(c); const pedidoId = Number(c.req.param('id')); const itemId = Number(c.req.param('itemId')); const { version } = c.req.valid('json')
  const enAlcance = await pedidoEnAlcance(db, principal, pedidoId)
  if (!enAlcance) return c.json({ success: false, message: 'Pedido no encontrado' }, 404)
  const resultado = await ejecutarMutacionPos(db, principal.restauranteId, pedidoId, version, async (tx, _pedido, items) => {
    const antes = items.find((item: any) => item.id === itemId); if (!antes) return { error: 'ITEM_NO_ENCONTRADO', message: 'El ítem no pertenece al pedido' }
    if (items.length <= 1) return { error: 'PEDIDO_SIN_ITEMS', message: 'El pedido debe conservar al menos un ítem' }
    await tx.delete(ItemPedidoUnificadoTable).where(and(eq(ItemPedidoUnificadoTable.id, itemId), eq(ItemPedidoUnificadoTable.pedidoId, pedidoId)))
    // El ítem ya no existe cuando se asienta la auditoría. La trazabilidad queda
    // completa en `antes`; conservar su FK haría fallar toda la transacción.
    // Quitar un producto no agrega nada nuevo a cocina: no habilita impresión.
    return { operacion: 'eliminar_item' as const, itemPedidoId: null, antes, reimprimeCocina: false }
  }, { id: principal.usuarioId, tipo: 'staff_mozo' })
  if (resultado.error) return respuestaErrorMutacion(c, db, principal, pedidoId, resultado)
  const data = await respuestaPedidoEditable(db, principal.restauranteId, pedidoId)
  await emitirEventoPedido(db, { restauranteId: principal.restauranteId, pedidoId, tipo: 'mesa', sucursalId: enAlcance.sucursalId, event: 'upsert', reason: 'updated', shouldPrint: false, ...origenMozoDeLaApp })
  return c.json({ success: true, data })
})

mozosRoute.put('/pedidos/:id{[0-9]+}', zValidator('json', editarPedidoSchema), async (c) => {
  const db = drizzle(pool); const principal = staff(c); const pedidoId = Number(c.req.param('id')); const body = c.req.valid('json')
  const enAlcance = await pedidoEnAlcance(db, principal, pedidoId)
  if (!enAlcance) return c.json({ success: false, message: 'Pedido no encontrado' }, 404)
  const resultado = await ejecutarMutacionPos(db, principal.restauranteId, pedidoId, body.version, async (tx, pedido) => {
    const antes = { nombreCliente: pedido.nombreCliente, notas: pedido.notas }
    const despues: any = {}; if (body.nombreCliente !== undefined) despues.nombreCliente = body.nombreCliente || null; if (body.notas !== undefined) despues.notas = body.notas || null
    await tx.update(PedidoUnificadoTable).set(despues).where(eq(PedidoUnificadoTable.id, pedidoId))
    // Nombre y notas no son productos: la comanda no se reimprime por esto.
    return { operacion: 'editar_datos_pos' as const, antes, despues, reimprimeCocina: false }
  }, { id: principal.usuarioId, tipo: 'staff_mozo' })
  if (resultado.error) return respuestaErrorMutacion(c, db, principal, pedidoId, resultado)
  const data = await respuestaPedidoEditable(db, principal.restauranteId, pedidoId)
  await emitirEventoPedido(db, { restauranteId: principal.restauranteId, pedidoId, tipo: 'mesa', sucursalId: enAlcance.sucursalId, event: 'upsert', reason: 'updated', shouldPrint: false, ...origenMozoDeLaApp })
  return c.json({ success: true, data })
})

export { mozosRoute }
