// src/routes/whatsapp-vinculado.ts
//
// /api/whatsapp-vinculado: el WhatsApp del local vinculado como dispositivo (ver lib/whatsapp-vinculado.ts).
// Una línea por número: la principal del local (sucursalId 0) y una por sucursal con WhatsApp propio.
//   GET  /                 estado de cada línea para Ajustes (y QR mientras se vincula)
//   POST /vincular         pide un QR al servicio            { sucursalId?: 0 | N }
//   POST /desvincular      cierra la sesión de esa línea      { sucursalId?: 0 | N }
//   POST /evento           sólo el servicio wa-vinculado (X-Piru-Secret): estado y "Pedido #N"

import { Hono } from 'hono'
import { drizzle } from 'drizzle-orm/mysql2'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { pool } from '../db'
import { authMiddleware } from '../middleware/auth'
import {
  pedidoUnificado as PedidoTable,
  restaurante as RestauranteTable,
  sucursal as SucursalTable,
  whatsappVinculado as VinculadoTable,
} from '../db/schema'
import { resolverClienteParaPedido } from '../lib/clientes-identidad'
import { emitirEventoPedido } from '../lib/pedidos-activos'
import {
  decidirConfirmacion,
  guardarEstado,
  LIMITE_DIARIO_VINCULADO,
  LINEA_PRINCIPAL,
  lineaDeSucursal,
  llamarServicio,
  numeroDelLocal,
  secretoValido,
  servicioConfigurado,
  sucursalQueAbsorbe,
  telefonoDelCliente,
  vinculadoAplica,
  type EstadoSesion,
} from '../lib/whatsapp-vinculado'
import { procesarEnviosVinculados } from './recompra-tandas'

const db = drizzle(pool)

// El servicio viejo no manda `sucursalId`: todo lo suyo es la línea principal.
const lineaSchema = z.number().int().min(0).optional().nullable().transform((v) => v ?? LINEA_PRINCIPAL)

const eventoSchema = z.discriminatedUnion('tipo', [
  z.object({
    tipo: z.literal('estado'),
    restauranteId: z.number().int().positive(),
    sucursalId: lineaSchema,
    conectado: z.boolean(),
    telefono: z.string().max(32).optional().nullable(),
  }),
  z.object({
    tipo: z.literal('pedido'),
    restauranteId: z.number().int().positive(),
    sucursalId: lineaSchema,
    pedidoId: z.number().int().positive(),
    telefono: z.string().min(8).max(32),
    nombre: z.string().max(120).optional().nullable(),
    mensajeId: z.string().max(255).optional().nullable(),
    at: z.string().optional().nullable(),
  }),
])

const cuerpoLineaSchema = z.object({ sucursalId: z.number().int().min(0).optional().nullable() }).optional().nullable()

/** Número del local y sus sucursales, para saber a qué línea llega cada pedido. */
async function cargarLineasBase(restauranteId: number) {
  const [local] = await db.select({
    nombre: RestauranteTable.nombre,
    comprobantesWhatsapp: RestauranteTable.comprobantesWhatsapp,
    telefono: RestauranteTable.telefono,
  }).from(RestauranteTable).where(eq(RestauranteTable.id, restauranteId)).limit(1)
  const sucursales = await db.select({
    id: SucursalTable.id,
    nombre: SucursalTable.nombre,
    activo: SucursalTable.activo,
    soloPos: SucursalTable.soloPos,
    whatsappEnabled: SucursalTable.whatsappEnabled,
    whatsappNumber: SucursalTable.whatsappNumber,
  }).from(SucursalTable).where(eq(SucursalTable.restauranteId, restauranteId))
  const publicas = sucursales.filter((s) => s.activo && !s.soloPos)
  const numeroLocal = numeroDelLocal(local)
  return { local, sucursales, publicas, numeroLocal, absorbe: sucursalQueAbsorbe(numeroLocal, publicas) }
}

/**
 * Las líneas que pueden confirmar un pedido: la de su sucursal o la del local. Si el número del
 * local es el mismo WhatsApp que el de una sucursal, también esa (ahí está vinculado).
 */
async function lineasDelPedido(restauranteId: number, sucursalId: number | null): Promise<number[]> {
  const base = await cargarLineasBase(restauranteId)
  const linea = sucursalId == null ? LINEA_PRINCIPAL : lineaDeSucursal(base.sucursales.find((s) => s.id === sucursalId) ?? null)
  return linea === LINEA_PRINCIPAL && base.absorbe != null ? [LINEA_PRINCIPAL, base.absorbe] : [linea]
}

export const whatsappVinculadoRoute = new Hono()

whatsappVinculadoRoute.post('/evento', async (c) => {
  if (!secretoValido(c.req.header('X-Piru-Secret'))) return c.json({ success: false }, 401)
  const parsed = eventoSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ success: false }, 400)
  const evento = parsed.data

  if (evento.tipo === 'estado') {
    await guardarEstado(db, evento.restauranteId, evento.sucursalId, evento.conectado, evento.telefono || null)
    if (evento.conectado) void procesarEnviosVinculados(evento.restauranteId)
    return c.json({ success: true })
  }

  // Con avisos automáticos el pedido se confirma por Meta: este canal no aplica.
  if (!(await vinculadoAplica(db, evento.restauranteId))) return c.json({ success: true, ignorado: true })

  const [pedido] = await db.select().from(PedidoTable).where(and(
    eq(PedidoTable.restauranteId, evento.restauranteId), eq(PedidoTable.id, evento.pedidoId),
  )).limit(1)
  const decision = decidirConfirmacion(pedido ?? null, evento.telefono, Date.now())
  if (decision === 'ignorar') return c.json({ success: true, ignorado: true })
  // Sólo confirma la línea a la que la tienda mandó ese pedido (la de su sucursal o la del local).
  if (!(await lineasDelPedido(evento.restauranteId, pedido.sucursalId ?? null)).includes(evento.sucursalId)) {
    return c.json({ success: true, ignorado: true })
  }

  const ahora = new Date()
  if (decision === 'confirmar') {
    await db.update(PedidoTable).set({ whatsappConfirmadoAt: ahora })
      .where(and(eq(PedidoTable.restauranteId, evento.restauranteId), eq(PedidoTable.id, pedido.id)))
  } else {
    // El cliente no dejó su número en el checkout: es el del WhatsApp que mandó el pedido.
    const telefono = await telefonoDelCliente(db, evento.restauranteId, evento.telefono)
    const nombre = pedido.nombreCliente?.trim() || evento.nombre?.trim() || 'Cliente'
    const perfil = await db.transaction((tx) => resolverClienteParaPedido(tx, {
      restauranteId: evento.restauranteId, nombre, telefono,
    }))
    await db.update(PedidoTable).set({
      whatsappConfirmadoAt: ahora,
      telefono,
      ...(pedido.clienteId ? {} : { clienteId: perfil?.id ?? null }),
    }).where(and(eq(PedidoTable.restauranteId, evento.restauranteId), eq(PedidoTable.id, pedido.id)))
  }

  await emitirEventoPedido(db as any, {
    restauranteId: evento.restauranteId,
    pedidoId: pedido.id,
    tipo: pedido.tipo,
    sucursalId: pedido.sucursalId ?? null,
    event: 'upsert',
    reason: 'updated',
  })
  return c.json({ success: true })
})

whatsappVinculadoRoute.use('/', authMiddleware)
whatsappVinculadoRoute.use('/vincular', authMiddleware)
whatsappVinculadoRoute.use('/desvincular', authMiddleware)

/**
 * Las líneas que se pueden vincular: la principal y cada sucursal pública con WhatsApp propio. Si el
 * número del local es el de una sucursal, es un solo WhatsApp: no se muestra la principal y la
 * tarjeta de esa sucursal suma las sucursales que mandan sus pedidos al número del local.
 */
async function lineasDelLocal(restauranteId: number) {
  const { local, publicas, numeroLocal, absorbe } = await cargarLineasBase(restauranteId)
  const propias = publicas.filter((s) => lineaDeSucursal(s) === s.id)
  const alLocal = publicas.filter((s) => lineaDeSucursal(s) === LINEA_PRINCIPAL).map((s) => s.nombre)
  const principal = absorbe != null ? [] : [{
    sucursalId: LINEA_PRINCIPAL,
    nombre: propias.length > 0 ? (local?.nombre ?? 'Local') : 'WhatsApp del local',
    // El mismo número al que la tienda manda los pedidos sin sucursal propia (checkoutWhatsapp.ts).
    numero: numeroLocal,
    sucursales: alLocal,
  }]
  return [
    ...principal,
    ...propias.map((s) => ({
      sucursalId: s.id,
      nombre: s.nombre,
      numero: s.whatsappNumber,
      sucursales: s.id === absorbe ? [s.nombre, ...alLocal] : [s.nombre],
    })),
  ]
}

async function estadoLinea(restauranteId: number, linea: number, fila: { conectado: boolean; telefono: string | null } | undefined, sesion?: EstadoSesion) {
  const actual = sesion ?? (await llamarServicio<EstadoSesion>(restauranteId, linea, '')).data
  const estado = (actual as any)?.estado ?? 'desvinculado'
  // El estado guardado sigue al servicio aunque se haya perdido un evento.
  const conectado = estado === 'conectado'
  const telefono = (actual as any)?.telefono ?? null
  if ((estado === 'conectado' || estado === 'desvinculado') && (Boolean(fila?.conectado) !== conectado || (fila?.telefono ?? null) !== telefono)) {
    await guardarEstado(db, restauranteId, linea, conectado, telefono)
  }
  return { ...actual, estado } as EstadoSesion
}

async function respuestaEstado(restauranteId: number, cambio?: { linea: number; sesion: EstadoSesion }) {
  const aplica = await vinculadoAplica(db, restauranteId)
  const base = { aplica, limiteDiario: LIMITE_DIARIO_VINCULADO }
  if (!servicioConfigurado()) return { ...base, disponible: false, estado: 'desvinculado' as const, lineas: [] }
  const definidas = await lineasDelLocal(restauranteId)
  const filas = await db.select().from(VinculadoTable).where(eq(VinculadoTable.restauranteId, restauranteId))
  const porLinea = new Map(filas.map((f) => [Number(f.sucursalId), f]))
  // Una línea que quedó vinculada pero ya no corresponde (la sucursal se quedó sin WhatsApp propio
  // o se desactivó) se sigue mostrando para poder desvincularla.
  const huerfanas = filas
    .filter((f) => f.conectado && !definidas.some((d) => d.sucursalId === Number(f.sucursalId)))
    .map((f) => ({
      sucursalId: Number(f.sucursalId),
      // La principal queda huérfana cuando su número pasó a ser el de una sucursal (ya se vincula ahí).
      nombre: Number(f.sucursalId) === LINEA_PRINCIPAL ? 'WhatsApp del local (ya va con su sucursal)' : 'Sucursal sin WhatsApp propio',
      numero: f.telefono, sucursales: [] as string[], huerfana: true }))
  const lineas = await Promise.all([...definidas.map((d) => ({ ...d, huerfana: false })), ...huerfanas].map(async (d) => ({
    ...d,
    ...(await estadoLinea(restauranteId, d.sucursalId, porLinea.get(d.sucursalId), cambio?.linea === d.sucursalId ? cambio.sesion : undefined)),
  })))
  // Campos de la línea principal arriba: los paneles viejos sólo conocen una.
  const principal = lineas.find((l) => l.sucursalId === LINEA_PRINCIPAL)
  const { sucursalId: _s, nombre: _n, numero: _num, sucursales: _suc, huerfana: _h, ...estadoPrincipal } = principal ?? { estado: 'desvinculado' } as any
  return { ...base, disponible: true, ...estadoPrincipal, lineas }
}

whatsappVinculadoRoute.get('/', async (c: any) => {
  return c.json({ success: true, data: await respuestaEstado(c.user.id) })
})

whatsappVinculadoRoute.post('/vincular', async (c: any) => {
  const restauranteId = c.user.id as number
  const cuerpo = cuerpoLineaSchema.safeParse(await c.req.json().catch(() => null))
  const linea = (cuerpo.success ? cuerpo.data?.sucursalId : null) ?? LINEA_PRINCIPAL
  if (!(await vinculadoAplica(db, restauranteId))) {
    return c.json({ success: false, code: 'avisos_activos', message: 'Tu local ya tiene los avisos automáticos: los pedidos y las tandas salen por ahí.' }, 409)
  }
  if (!(await lineasDelLocal(restauranteId)).some((l) => l.sucursalId === linea)) {
    return c.json({ success: false, code: 'linea_invalida', message: 'Esa sucursal no tiene un WhatsApp propio: sus pedidos llegan al del local.' }, 400)
  }
  const res = await llamarServicio<EstadoSesion>(restauranteId, linea, 'vincular')
  if (!res.ok) return c.json({ success: false, message: 'No pudimos generar el código. Probá de nuevo en un minuto.' }, 502)
  return c.json({ success: true, data: await respuestaEstado(restauranteId, { linea, sesion: res.data }) })
})

whatsappVinculadoRoute.post('/desvincular', async (c: any) => {
  const restauranteId = c.user.id as number
  const cuerpo = cuerpoLineaSchema.safeParse(await c.req.json().catch(() => null))
  const linea = (cuerpo.success ? cuerpo.data?.sucursalId : null) ?? LINEA_PRINCIPAL
  await llamarServicio(restauranteId, linea, 'desvincular')
  await guardarEstado(db, restauranteId, linea, false, null)
  return c.json({ success: true, data: await respuestaEstado(restauranteId, { linea, sesion: { estado: 'desvinculado' } }) })
})
