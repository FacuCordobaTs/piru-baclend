// src/lib/whatsapp-vinculado.ts
//
// El WhatsApp del local vinculado como dispositivo (servicio `wa-vinculado/`, whatsmeow). Sólo
// existe para locales SIN el módulo `avisos_automaticos_whatsapp` (con el módulo, los avisos y las
// tandas ya salen por Meta) y sirve para dos cosas:
//
//   1. Confirmar que el cliente mandó al local el mensaje del pedido ("Pedido #N") y, con eso,
//      tomar su número: la tienda ya no se lo pide en el checkout.
//   2. Mandar solas las tandas de recompra, con un tope diario para cuidar el número del local.
//
// El servicio filtra todo lo demás (otros chats, grupos, mensajes propios) antes de avisar.
//
// Líneas: la tienda manda cada pedido al WhatsApp de su sucursal si tiene uno propio, y si no al
// del local. Cada uno de esos números se vincula aparte: la línea 0 es la principal del local y la
// línea N, la de la sucursal N con WhatsApp propio (`lineaDeSucursal`).

import { timingSafeEqual } from 'node:crypto'
import { and, eq, sql } from 'drizzle-orm'
import { cliente as ClienteTable, restaurante as RestauranteTable, sucursal as SucursalTable, whatsappVinculado as VinculadoTable } from '../db/schema'
import { MODULE_KEYS, tieneModuloActivo } from './modulos'
import { SILENCIO_DESDE_HORA } from './proteccion-base'

/** 0 = la línea principal del local; N = la sucursal N con WhatsApp propio. */
export const LINEA_PRINCIPAL = 0

export interface SucursalLinea {
  id: number
  activo: boolean
  whatsappEnabled: boolean
  whatsappNumber: string | null
}

/**
 * La línea a la que la tienda manda el pedido de una sucursal. Es la misma regla que
 * `whatsappPropioDeSucursal` (routes/public.ts) y el checkout de mesa (websocket/manager.ts):
 * sucursal activa con WhatsApp habilitado y número cargado → la suya; si no, la del local.
 */
export function lineaDeSucursal(sucursal: SucursalLinea | null | undefined): number {
  return sucursal && sucursal.activo && sucursal.whatsappEnabled && sucursal.whatsappNumber?.trim()
    ? sucursal.id
    : LINEA_PRINCIPAL
}

/**
 * Mensajes de recompra por día que salen solos desde el WhatsApp vinculado. WhatsApp no publica un
 * límite para cuentas comunes, pero mandar muchos mensajes iguales a números que no escriben seguido
 * es lo que dispara los bloqueos: 30 por día, espaciados, es un ritmo de persona.
 */
export const LIMITE_DIARIO_VINCULADO = 30
/** Pausa mínima entre dos envíos automáticos, aunque quede poco día. */
export const PAUSA_MINIMA_MS = 45_000
/** El último envío del día queda al menos este margen antes del horario de silencio. */
export const MARGEN_FIN_DIA_MS = 15 * 60_000
/** Un "Pedido #N" que llega después de esto ya no confirma ese pedido. */
export const VENTANA_CONFIRMACION_MS = 12 * 60 * 60 * 1000

const URL_SERVICIO = (process.env.WA_VINCULADO_URL || '').replace(/\/$/, '')
const SECRETO = process.env.WA_VINCULADO_SECRET || ''

export const servicioConfigurado = () => Boolean(URL_SERVICIO && SECRETO.length >= 16)

export function secretoValido(recibido: string | null | undefined): boolean {
  if (!servicioConfigurado() || !recibido) return false
  const a = Buffer.from(recibido)
  const b = Buffer.from(SECRETO)
  return a.length === b.length && timingSafeEqual(a, b)
}

export type EstadoSesion =
  | { estado: 'desvinculado' | 'preparando' }
  | { estado: 'esperando_qr'; qr: string }
  | { estado: 'conectado' | 'desconectado'; telefono: string }

export async function llamarServicio<T = any>(
  restauranteId: number,
  linea: number,
  accion: '' | 'vincular' | 'desvincular' | 'enviar',
  cuerpo?: unknown,
): Promise<{ ok: boolean; status: number; data: T }> {
  if (!servicioConfigurado()) return { ok: false, status: 503, data: { error: 'sin_servicio' } as T }
  const ruta = `${URL_SERVICIO}/sesiones/${restauranteId}${accion ? `/${accion}` : ''}${linea ? `?sucursal=${linea}` : ''}`
  try {
    const res = await fetch(ruta, {
      method: accion ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', 'X-Piru-Secret': SECRETO },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
      signal: AbortSignal.timeout(accion === 'enviar' ? 60_000 : 25_000),
    })
    const data = await res.json().catch(() => ({}))
    return { ok: res.ok, status: res.status, data }
  } catch {
    return { ok: false, status: 503, data: { error: 'sin_servicio' } as T }
  }
}

/** Con el módulo de avisos activo el WhatsApp vinculado no aplica: todo sigue por Meta. */
export async function vinculadoAplica(db: any, restauranteId: number): Promise<boolean> {
  return !(await tieneModuloActivo(db, restauranteId, MODULE_KEYS.AVISOS_AUTOMATICOS_WHATSAPP))
}

/**
 * Líneas vinculadas, conectadas y aplicables del local (línea → número). Lee la DB: no llama al
 * servicio (se usa en la tienda pública). Vacío si el servicio no está configurado o el local tiene
 * los avisos automáticos.
 */
export async function lineasConectadas(db: any, restauranteId: number): Promise<Map<number, string | null>> {
  const lineas = new Map<number, string | null>()
  if (!servicioConfigurado()) return lineas
  const filas: Array<{ sucursalId: number; telefono: string | null }> = await db
    .select({ sucursalId: VinculadoTable.sucursalId, telefono: VinculadoTable.telefono })
    .from(VinculadoTable)
    .where(and(eq(VinculadoTable.restauranteId, restauranteId), eq(VinculadoTable.conectado, true)))
  if (filas.length === 0 || !(await vinculadoAplica(db, restauranteId))) return lineas
  for (const f of filas) lineas.set(Number(f.sucursalId), f.telefono)
  return lineas
}

/** Esa línea está vinculada, conectada y aplica. */
export async function vinculadoActivo(db: any, restauranteId: number, linea = LINEA_PRINCIPAL): Promise<boolean> {
  return (await lineasConectadas(db, restauranteId)).has(linea)
}

export async function guardarEstado(db: any, restauranteId: number, linea: number, conectado: boolean, telefono: string | null) {
  await db.insert(VinculadoTable).values({ restauranteId, sucursalId: linea, conectado, telefono, updatedAt: new Date() })
    .onDuplicateKeyUpdate({ set: { conectado, telefono, updatedAt: new Date() } })
}

/**
 * Para la tienda: si el celular llega con el mensaje del pedido. `porSucursal` dice, para cada
 * sucursal pública, si su línea está vinculada. `local` es true sólo si TODAS las líneas a las que
 * puede ir un pedido lo están (la principal y la de cada sucursal): es lo que leen las tiendas que
 * todavía no miran la sucursal elegida, que así nunca dejan de pedir el celular de más.
 */
export function pedidosPorVinculado(lineas: Map<number, string | null>, sucursales: SucursalLinea[], numeroLocal?: string | null) {
  // El número del local puede ser el mismo WhatsApp que el de una sucursal (`sucursalQueAbsorbe`):
  // entonces la línea principal está vinculada si ese número lo está, aunque sea como la sucursal.
  const principal = lineas.has(LINEA_PRINCIPAL) || [...lineas.values()].some((t) => mismaLinea(t, numeroLocal))
  const porSucursal: Record<number, boolean> = {}
  for (const s of sucursales) {
    const linea = lineaDeSucursal(s)
    porSucursal[s.id] = linea === LINEA_PRINCIPAL ? principal : lineas.has(linea)
  }
  const local = principal && sucursales.every((s) => porSucursal[s.id])
  return { local, porSucursal, principal }
}

/**
 * La tienda deja de pedir el celular cuando el pedido llega a un WhatsApp vinculado. Apagado por
 * defecto: hoy la vinculación es para Recompra y para marcar qué pedidos llegaron por WhatsApp. Se
 * prende con `WA_VINCULADO_CHECKOUT_SIN_CELULAR=1` (no se muestra en el panel).
 */
export const checkoutSinCelular = () => process.env.WA_VINCULADO_CHECKOUT_SIN_CELULAR === '1'

/**
 * Para el panel de pedidos: dado el `sucursal_id` de un pedido, si su mensaje («Pedido #N») llega a
 * un WhatsApp vinculado y conectado. Con dos sucursales y una sola vinculada, sólo los pedidos de esa
 * dan true: de los demás no se puede saber si llegó.
 */
export async function vinculadoDelPedido(db: any, restauranteId: number): Promise<(sucursalId: number | null | undefined) => boolean> {
  const lineas = await lineasConectadas(db, restauranteId)
  if (lineas.size === 0) return () => false
  const [local] = await db.select({ comprobantesWhatsapp: RestauranteTable.comprobantesWhatsapp, telefono: RestauranteTable.telefono })
    .from(RestauranteTable).where(eq(RestauranteTable.id, restauranteId)).limit(1)
  const sucursales: SucursalLinea[] = await db.select({
    id: SucursalTable.id, activo: SucursalTable.activo, whatsappEnabled: SucursalTable.whatsappEnabled, whatsappNumber: SucursalTable.whatsappNumber,
  }).from(SucursalTable).where(eq(SucursalTable.restauranteId, restauranteId))
  const { porSucursal, principal } = pedidosPorVinculado(lineas, sucursales, numeroDelLocal(local))
  return (sucursalId) => (sucursalId == null ? principal : porSucursal[sucursalId] ?? principal)
}

/** Un pedido que la tienda manda al WhatsApp del local (no lo cargó el local, ni la IA, ni es de mesa). */
export function pedidoDeLaTienda(p: { tipo: string; anotadoManualmente?: boolean | null; creadoPorIa?: boolean | null; creadoPorUsuarioId?: number | null }): boolean {
  return (p.tipo === 'delivery' || p.tipo === 'takeaway') && !p.anotadoManualmente && !p.creadoPorIa && p.creadoPorUsuarioId == null
}

/** El número al que la tienda manda los pedidos sin sucursal propia (checkoutWhatsapp.ts). */
export function numeroDelLocal(local: { comprobantesWhatsapp?: string | null; telefono?: string | null } | null | undefined): string | null {
  return local?.comprobantesWhatsapp?.trim() || local?.telefono?.trim() || null
}

/**
 * La sucursal con WhatsApp propio cuyo número es el mismo que el del local, si hay. Es un solo
 * WhatsApp: se vincula una vez, como esa sucursal, y esa línea recibe también los pedidos que la
 * tienda manda al número del local. Ajustes no muestra la línea principal aparte.
 */
export function sucursalQueAbsorbe(numeroLocal: string | null | undefined, sucursales: SucursalLinea[]): number | null {
  if (!numeroLocal) return null
  const s = sucursales.find((x) => lineaDeSucursal(x) === x.id && mismaLinea(x.whatsappNumber, numeroLocal))
  return s?.id ?? null
}

/** La línea vinculada cuyo número es `numero` (una tanda sale sólo desde su propio número). */
export function lineaDelNumero(lineas: Map<number, string | null>, numero: string | null | undefined): number | null {
  if (!numero) return lineas.has(LINEA_PRINCIPAL) ? LINEA_PRINCIPAL : null
  for (const [linea, telefono] of lineas) if (mismaLinea(numero, telefono)) return linea
  return null
}

/** Dígitos de un número; una línea argentina se identifica por sus últimos 10. */
export const digitos = (v: string | null | undefined) => (v ?? '').replace(/\D/g, '')
export function mismaLinea(a: string | null | undefined, b: string | null | undefined): boolean {
  const da = digitos(a)
  const db = digitos(b)
  if (da.length < 8 || db.length < 8) return false
  return da.slice(-10) === db.slice(-10)
}

export interface PedidoConfirmable {
  tipo: string
  estado: string
  telefono: string | null
  createdAt: Date
  whatsappConfirmadoAt: Date | null
}

/**
 * Qué hacer con un "Pedido #N" que llegó desde `telefono`:
 * - `ignorar`: ya confirmado, viejo, cancelado o de mesa. Un número cualquiera que escriba
 *   "Pedido #5" en otra conversación no toca nada.
 * - `confirmar`: el pedido ya tenía número (lo cargó el cliente): sólo se marca, nunca se pisa.
 * - `completar`: el pedido no tenía número: se toma el del mensaje.
 */
export function decidirConfirmacion(pedido: PedidoConfirmable | null, telefono: string, ahora: number) {
  if (!pedido || pedido.whatsappConfirmadoAt) return 'ignorar' as const
  if (pedido.tipo !== 'delivery' && pedido.tipo !== 'takeaway') return 'ignorar' as const
  if (pedido.estado === 'cancelled' || pedido.estado === 'archived') return 'ignorar' as const
  const edad = ahora - new Date(pedido.createdAt).getTime()
  if (edad < -60_000 || edad > VENTANA_CONFIRMACION_MS) return 'ignorar' as const
  if (digitos(telefono).length < 8) return 'ignorar' as const
  return digitos(pedido.telefono).length >= 8 ? ('confirmar' as const) : ('completar' as const)
}

/**
 * El número con el que se guarda al cliente. WhatsApp entrega "5491112345678"; si el local ya
 * tiene a esa persona cargada como "1112345678" se reutiliza ese, para no duplicarla.
 */
export async function telefonoDelCliente(db: any, restauranteId: number, telefono: string): Promise<string> {
  const d = digitos(telefono)
  const [existente] = await db.select({ telefono: ClienteTable.telefono }).from(ClienteTable).where(and(
    eq(ClienteTable.restauranteId, restauranteId),
    sql`RIGHT(${ClienteTable.telefonoNormalizado}, 10) = ${d.slice(-10)}`,
  )).limit(1)
  return existente?.telefono?.trim() || d
}

/**
 * Cuánto esperar antes del próximo envío automático de una línea. Reparte lo que queda del tope de
 * hoy (o los pendientes, si son menos) en lo que queda del día permitido (hasta el silencio menos un margen), medido desde el último
 * envío, con ±30 % al azar para que no tenga ritmo de máquina (sin pasarse del fin del día). Sin envíos hoy, sale ya. Con el tope
 * entero disponible a las 9, queda ~25 min entre mensajes; si el dueño lo pide tarde, se achica.
 */
export function esperaProximoEnvio(p: { ahora: number; ultimoEnvio: Date | null; enviadosHoy: number; pendientes?: number; azar?: number }): number {
  if (!p.ultimoEnvio) return 0
  // Lo que falta salir hoy: el cupo del día, o menos si hay menos pendientes (10 por día se reparten
  // en todo el día igual que 30).
  const restantes = Math.max(1, Math.min(LIMITE_DIARIO_VINCULADO - p.enviadosHoy, p.pendientes ?? Infinity))
  const ultimo = p.ultimoEnvio.getTime()
  const fin = inicioDelDiaAr(p.ahora).getTime() + SILENCIO_DESDE_HORA * 60 * 60 * 1000 - MARGEN_FIN_DIA_MS
  const intervalo = Math.max(PAUSA_MINIMA_MS, (fin - ultimo) / restantes)
  const factor = 0.7 + 0.6 * (p.azar ?? Math.random())
  // El azar nunca empuja un envío más allá del fin del día (salvo la pausa mínima).
  const objetivo = Math.min(ultimo + intervalo * factor, Math.max(fin, ultimo + PAUSA_MINIMA_MS))
  return Math.max(0, Math.round(Math.max(objetivo, ultimo + PAUSA_MINIMA_MS) - p.ahora))
}

/** Inicio del día de hoy en Argentina (UTC-3), para contar el tope diario. */
export function inicioDelDiaAr(ahora = Date.now()): Date {
  const offset = 3 * 60 * 60 * 1000
  const local = new Date(ahora - offset)
  local.setUTCHours(0, 0, 0, 0)
  return new Date(local.getTime() + offset)
}
