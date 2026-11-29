import { Hono, type MiddlewareHandler } from 'hono'
import { z } from 'zod'
import { zValidator } from '@hono/zod-validator'
import { drizzle } from 'drizzle-orm/mysql2'
import { pool } from '../db'
import {
  marketingCampana as MarketingCampanaTable,
  CATEGORIAS_CAMPANA,
  marketingEnlace as MarketingEnlaceTable,
  marketingContacto as MarketingContactoTable,
  cliente as ClienteTable,
  codigoDescuento as CodigoDescuentoTable,
  colaRecompra as ColaRecompraTable,
  campanaRecompra as CampanaRecompraTable,
  recuperoCliente as RecuperoClienteTable,
  itemPedidoUnificado as ItemPedidoUnificadoTable,
  pedidoMarketingAtribucion as PedidoMarketingAtribucionTable,
  pedidoUnificado as PedidoUnificadoTable,
  marketingSesion as MarketingSesionTable,
  marketingEvento as MarketingEventoTable,
  producto as ProductoTable,
  restaurante as RestauranteTable,
  agregado as AgregadoTable,
  varianteProducto as VarianteProductoTable,
} from '../db/schema'
import {
  cifrarGrowthPayload,
  descifrarGrowthPayload,
  type GrowthTokenPayload,
} from '../lib/marketing-crypto'
import {
  ErrorMarketingTracking,
  guardarEventosMarketing,
  type EventoMarketingInput,
  type ResultadoEventoMarketing,
} from '../lib/marketing-tracking'
import { and, desc, eq, gt, gte, inArray, isNull, ne, or, sql } from 'drizzle-orm'
import { authMiddleware } from '../middleware/auth'
import { requireModulo } from '../middleware/modulo'
import { MODULE_KEYS } from '../lib/modulos'
import { RECETAS_CRECIMIENTO } from '../lib/recetas-crecimiento'
import {
  filtrarOportunidadesMarketing,
  resolverOportunidadesMarketing,
  type DatosOportunidadesMarketing,
  type EnlaceOportunidadInput,
} from '../lib/marketing-oportunidades'
import {
  coincideTokenMarketingSeguro,
  ErrorPrepararEnlaceMarketing,
  esCarritoPrearmadoValido,
  hashTokenMarketing,
  parseCarritoPrearmado,
  prepararEnlaceMarketing,
  anclajePublicoDe,
  pathBotonPlantilla,
  urlEnlaceReceta,
  type RepositorioEnlacesMarketing,
} from '../lib/marketing-enlaces'
import { computarPerfilesRFM } from '../lib/clientes-rfm'
import { cargarPoliticaIncentivosPuntos } from '../lib/puntos-beneficios-pedido'
import { maximoPuntosParaCompra } from '../lib/puntos-incentivos'
import { chequearProteccionMarketing, VENTANA_TOPE_DIAS } from '../lib/proteccion-base'
import { COOLDOWN_HORAS, resolverCuponLinkRecupero } from '../lib/recupero'
import { registrarContactoManual } from '../lib/motor-recompra'
import {
  compensarReservaCreditoMarketing,
  confirmarReservaCreditoMarketing,
  reservarCreditoMarketing,
} from '../lib/mensajes-wallet'
import { resolverCredsRestaurante, sendClientGrowthRecipeWhatsApp, type WaCredentials } from '../services/whatsapp'
import { resumirResultadosMarketing, type DatosResultadosMarketing, type FiltrosResultadosMarketing } from '../lib/marketing-resultados'

const identificadorSchema = z.string().trim().min(1).max(64)

const touchSchema = z.discriminatedUnion('tipo', [
  z.object({ tipo: z.literal('directo') }),
  z.object({ tipo: z.literal('campana'), campanaId: z.number().int().positive() }),
  z.object({ tipo: z.literal('receta'), recetaCodigo: identificadorSchema }),
])

const eventoSchema = z.object({
  eventoUuid: identificadorSchema,
  sesionUuid: identificadorSchema,
  visitorId: identificadorSchema,
  tipo: z.enum(['session_start', 'product_view', 'add_to_cart', 'checkout_start', 'purchase']),
  ocurridoAt: z.union([z.string(), z.number()]),
  touch: touchSchema.optional(),
  productoId: z.number().int().positive().nullable().optional(),
  pedidoUnificadoId: z.number().int().positive().nullable().optional(),
  cantidad: z.number().int().positive().nullable().optional(),
  valor: z.union([z.string(), z.number()]).nullable().optional(),
  metadata: z.record(z.string(), z.unknown()).nullable().optional(),
}).strict()

// Los storefronts nuevos ya no generan estos pasos. Los aceptamos para que
// versiones instaladas no fallen, pero no vuelven a alimentar métricas.
const tiposEventoRetirados = new Set(['add_to_cart', 'checkout_start'])

export const eventosMarketingRequestSchema = z.object({
  restauranteId: z.number().int().positive(),
  eventos: z.array(eventoSchema).min(1).max(20),
}).strict()

export interface ReferenciasEventosMarketing {
  restauranteExiste(restauranteId: number): Promise<boolean>
  campaniasPertenecen(restauranteId: number, campaniaIds: number[]): Promise<boolean>
  productosPertenecen(restauranteId: number, productoIds: number[]): Promise<boolean>
  pedidosPertenecen(restauranteId: number, pedidoIds: number[]): Promise<boolean>
}

export interface DependenciasMarketingRoute {
  referencias: ReferenciasEventosMarketing
  resolverCampaniasPorSlug?: (restauranteId: number, slugs: string[]) => Promise<Map<string, number>>
  guardarEventos: (restauranteId: number, eventos: EventoMarketingInput[]) => Promise<ResultadoEventoMarketing[]>
}

function idsUnicos(eventos: EventoMarketingInput[], selector: (evento: EventoMarketingInput) => number | null | undefined): number[] {
  return [...new Set(eventos.map(selector).filter((id): id is number => id != null))]
}

async function restaurarTouchesDesdeSlug(
  dependencias: DependenciasMarketingRoute,
  restauranteId: number,
  eventos: EventoMarketingInput[],
): Promise<EventoMarketingInput[]> {
  const slugs = [...new Set(eventos.flatMap((evento) => {
    const slug = evento.metadata?.campaniaSlug
    return !evento.touch && typeof slug === 'string' && slug.trim() ? [slug.trim().slice(0, 191)] : []
  }))]
  if (!slugs.length || !dependencias.resolverCampaniasPorSlug) return eventos
  const ids = await dependencias.resolverCampaniasPorSlug(restauranteId, slugs)
  return eventos.map((evento) => {
    if (evento.touch) return evento
    const slug = typeof evento.metadata?.campaniaSlug === 'string' ? evento.metadata.campaniaSlug.trim() : ''
    const campanaId = ids.get(slug)
    return campanaId ? { ...evento, touch: { tipo: 'campana', campanaId } } : evento
  })
}

/**
 * Las FK simples de las tablas analíticas no prueban el tenant de la entidad
 * referenciada. Esta capa rechaza batches enteros antes de la primera escritura.
 */
export async function validarReferenciasEventosMarketing(
  referencias: ReferenciasEventosMarketing,
  restauranteId: number,
  eventos: EventoMarketingInput[],
): Promise<string | null> {
  if (!await referencias.restauranteExiste(restauranteId)) return 'Restaurante no encontrado'

  const campaniaIds = idsUnicos(eventos, (evento) => evento.touch?.campanaId)
  if (campaniaIds.length && !await referencias.campaniasPertenecen(restauranteId, campaniaIds)) {
    return 'Una campaña de marketing no pertenece al restaurante'
  }

  const productoIds = idsUnicos(eventos, (evento) => evento.productoId)
  if (productoIds.length && !await referencias.productosPertenecen(restauranteId, productoIds)) {
    return 'Un producto no pertenece al restaurante'
  }

  const pedidoIds = idsUnicos(eventos, (evento) => evento.pedidoUnificadoId)
  if (pedidoIds.length && !await referencias.pedidosPertenecen(restauranteId, pedidoIds)) {
    return 'Un pedido no pertenece al restaurante'
  }

  return null
}

function crearReferenciasDrizzle(): ReferenciasEventosMarketing {
  const db = drizzle(pool)
  const existenTodos = async (tabla: any, restauranteId: number, ids: number[]) => {
    if (!ids.length) return true
    const rows = await db.select({ id: tabla.id }).from(tabla).where(and(
      eq(tabla.restauranteId, restauranteId),
      inArray(tabla.id, ids),
    ))
    return rows.length === ids.length
  }

  return {
    async restauranteExiste(restauranteId) {
      const [row] = await db.select({ id: RestauranteTable.id }).from(RestauranteTable)
        .where(eq(RestauranteTable.id, restauranteId)).limit(1)
      return Boolean(row)
    },
    campaniasPertenecen: (restauranteId, ids) => existenTodos(MarketingCampanaTable, restauranteId, ids),
    productosPertenecen: (restauranteId, ids) => existenTodos(ProductoTable, restauranteId, ids),
    pedidosPertenecen: (restauranteId, ids) => existenTodos(PedidoUnificadoTable, restauranteId, ids),
  }
}

function errorTrackingComoHttp(error: ErrorMarketingTracking): { status: 400 | 409; message: string; indiceEvento?: number } {
  if (error.codigo === 'VISITOR_NO_COINCIDE' || error.codigo === 'SESION_EXPIRADA') {
    return { status: 409, message: error.message, indiceEvento: error.indiceEvento }
  }
  return { status: 400, message: error.message, indiceEvento: error.indiceEvento }
}

export function crearMarketingRoute(dependencias: DependenciasMarketingRoute): Hono {
  const route = new Hono()

  route.post('/marketing/events', async (c) => {
    const body = await c.req.json().catch(() => null)
    const validacion = eventosMarketingRequestSchema.safeParse(body)
    if (!validacion.success) {
      return c.json({ success: false, message: 'Payload de eventos de marketing inválido', errors: validacion.error.issues }, 400)
    }

    try {
      const { restauranteId } = validacion.data
      const eventosVigentes = validacion.data.eventos.filter((evento) => !tiposEventoRetirados.has(evento.tipo))
      if (!eventosVigentes.length) {
        return c.json({ success: true, data: { eventos: [], procesados: 0, insertados: 0, duplicados: 0 } }, 200)
      }
      const eventos = await restaurarTouchesDesdeSlug(dependencias, restauranteId, eventosVigentes)
      const errorReferencia = await validarReferenciasEventosMarketing(dependencias.referencias, restauranteId, eventos)
      if (errorReferencia) {
        const status = errorReferencia === 'Restaurante no encontrado' ? 404 : 400
        return c.json({ success: false, message: errorReferencia }, status)
      }
      const resultados = await dependencias.guardarEventos(restauranteId, eventos)
      const insertados = resultados.filter((resultado) => resultado.estado === 'insertado').length
      return c.json({
        success: true,
        data: {
          eventos: resultados,
          procesados: resultados.length,
          insertados,
          duplicados: resultados.length - insertados,
        },
      }, 200)
    } catch (error) {
      if (error instanceof ErrorMarketingTracking) {
        const http = errorTrackingComoHttp(error)
        return c.json({ success: false, message: http.message, indiceEvento: http.indiceEvento }, http.status)
      }
      console.error('Error guardando eventos de marketing:', error)
      // El storefront puede reintentar un 503 sin interpretar un error interno
      // como una falla del flujo de compra.
      return c.json({ success: false, message: 'Tracking temporalmente no disponible', retryable: true }, 503)
    }
  })

  return route
}

export const marketingRoute = crearMarketingRoute({
  referencias: crearReferenciasDrizzle(),
  async resolverCampaniasPorSlug(restauranteId, slugs) {
    if (!slugs.length) return new Map()
    const rows = await drizzle(pool).select({ id: MarketingCampanaTable.id, slug: MarketingCampanaTable.slug })
      .from(MarketingCampanaTable).where(and(
        eq(MarketingCampanaTable.restauranteId, restauranteId),
        inArray(MarketingCampanaTable.slug, slugs),
      ))
    return new Map(rows.map((row) => [row.slug, row.id]))
  },
  guardarEventos: (restauranteId, eventos) => guardarEventosMarketing(drizzle(pool), restauranteId, eventos),
})

/**
 * Sólo contiene los datos que el storefront necesita para navegar y trackear.
 * El id de campaña se entrega exclusivamente dentro del contexto analítico;
 * cada evento vuelve a validarlo contra restaurante_id antes de persistir.
 */
export interface CampanaSmartLinkPublica {
  restauranteId: number
  id: number
  nombre: string
  slug: string
  tipo?: 'adquisicion' | 'recompra' | 'retencion' | 'lo_mismo' | 'reactivacion'
  destinoTipo: 'tienda' | 'producto' | 'carrito'
  productoId: number | null
  carritoRep: string | null
  codigoDescuentoId?: number | null
  codigoDescuento?: string | null
  descuentoProductoPorcentaje: number
  beneficioTipo?: 'descuento' | 'puntos'
  puntosBeneficio?: number
  puntosMontoMinimo?: string | number
  puntosLimiteOtorgamientos?: number | null
  puntosLimitePorCliente?: number
  puntosOtorgados?: number
  limiteUsos: number | null
  usosActuales: number
  diaSemana?: number | null
  fechaInicio: Date | null
  fechaFin: Date | null
  visitas: number
  utmSource: string | null
  utmMedium: string | null
  utmCampaign: string | null
  utmTerm: string | null
  utmContent: string | null
}

function beneficioSmartLink(enlace: {
  codigoDescuentoId?: number | null
  codigoDescuento?: string | null
  beneficioTipo?: 'descuento' | 'puntos' | null
  puntosBeneficio?: number | null
  puntosMontoMinimo?: string | number | null
}) {
  const cupon = enlace.codigoDescuentoId != null && enlace.codigoDescuento
    ? { codigoDescuentoId: enlace.codigoDescuentoId, codigo: enlace.codigoDescuento }
    : {}
  const puntos = enlace.beneficioTipo === 'puntos' && (enlace.puntosBeneficio ?? 0) > 0
    && (enlace.puntosLimiteOtorgamientos == null || (enlace.puntosOtorgados ?? 0) < enlace.puntosLimiteOtorgamientos)
    ? {
        puntos: {
          cantidad: enlace.puntosBeneficio,
          montoMinimo: Number(enlace.puntosMontoMinimo ?? 0),
        },
      }
    : {}
  return Object.keys(cupon).length || Object.keys(puntos).length
    ? { ...cupon, ...puntos }
    : undefined
}

export interface RepositorioSmartLinksMarketing {
  buscarCampanaActiva(username: string, slug: string): Promise<CampanaSmartLinkPublica | null>
}

export interface ContextoSmartLinkMarketing {
  restauranteId: number
  campanaId: number
  visitorId: string
  sesionUuid: string
  eventoUuid: string
}

export interface DependenciasSmartLinksMarketing {
  repositorio: RepositorioSmartLinksMarketing
  enriquecerContexto: (contexto: ContextoSmartLinkMarketing) => Promise<void>
  ahora?: () => Date
}

const smartLinkParamsSchema = z.object({
  username: z.string().trim().min(1).max(255),
  slug: z.string().trim().min(3).max(191).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
})
const smartLinkContextoSchema = z.object({
  visitorId: identificadorSchema.optional(),
  sesionUuid: identificadorSchema.optional(),
  eventoUuid: identificadorSchema.optional(),
})

function destinoSmartLink(campana: {
  destinoTipo: 'tienda' | 'producto' | 'carrito'
  productoId: number | null
  carritoRep: string | null
}) {
  if (campana.destinoTipo === 'producto' && campana.productoId != null) {
    return { tipo: 'producto' as const, productoId: campana.productoId }
  }
  if (campana.destinoTipo === 'carrito' && campana.carritoRep && esCarritoPrearmadoValido(campana.carritoRep)) {
    return { tipo: 'carrito' as const, carritoRep: campana.carritoRep }
  }
  return { tipo: 'tienda' as const }
}

function contextoSmartLink(query: unknown, campana: CampanaSmartLinkPublica): ContextoSmartLinkMarketing | null {
  const parsed = smartLinkContextoSchema.safeParse(query)
  if (!parsed.success) return null
  const { visitorId, sesionUuid, eventoUuid } = parsed.data
  // Los tres valores los genera el storefront. No inventamos IDs en el
  // backend: eso conservaría una sesión imposible de continuar desde web.
  if (!visitorId || !sesionUuid || !eventoUuid) return null
  return { restauranteId: campana.restauranteId, campanaId: campana.id, visitorId, sesionUuid, eventoUuid }
}

export function crearMarketingSmartLinksRoute(dependencias: DependenciasSmartLinksMarketing): Hono {
  const route = new Hono()

  route.get('/marketing/campanas/:username/:slug', zValidator('param', smartLinkParamsSchema), async (c) => {
    const { username, slug } = c.req.valid('param')
    const campana = await dependencias.repositorio.buscarCampanaActiva(username, slug)
    const ahora = dependencias.ahora?.() ?? new Date()
    const vigente = Boolean(campana
    && (campana.destinoTipo !== 'producto' || campana.productoId != null)
    && (campana.destinoTipo !== 'carrito' || (campana.carritoRep != null && esCarritoPrearmadoValido(campana.carritoRep)))
      && (campana.diaSemana == null || new Date(ahora.getTime() - 3 * 3600000).getUTCDay() === campana.diaSemana)
      && (!campana.fechaInicio || campana.fechaInicio <= ahora)
      && (!campana.fechaFin || campana.fechaFin >= ahora)
      && (campana.limiteUsos == null || campana.usosActuales < campana.limiteUsos))

    // Un link retirado, inexistente o de otro tenant se comporta igual: abre
    // la tienda sin revelar si la campaña existió ni sus identificadores.
    if (!campana || !vigente) return c.json({ success: true, data: { encontrada: false, destino: { tipo: 'tienda' } } })

    const contexto = contextoSmartLink(c.req.query(), campana)
    if (contexto) {
      try {
        await dependencias.enriquecerContexto(contexto)
      } catch (error) {
        // Resolver un Smart Link debe seguir siendo útil aunque tracking esté
        // caído; el navegador podrá reintentar eventos por su cuenta.
        console.error('[marketing] No se pudo enriquecer contexto de Smart Link:', error)
      }
    }

    return c.json({
      success: true,
      data: {
        encontrada: true,
        destino: destinoSmartLink(campana),
        beneficio: beneficioSmartLink(campana),
        // También se entrega para un link de seguimiento sin promoción. El
        // storefront usa este contexto para no convertir la visita en
        // orgánica, pero sólo muestra el hero/oferta si hay producto.
        campana: {
          campanaId: campana.id,
          nombre: campana.nombre,
          slug: campana.slug,
          tipo: campana.tipo,
          destinoTipo: campana.destinoTipo,
          productoId: campana.productoId,
          carritoRep: campana.carritoRep,
          descuentoPorcentaje: campana.descuentoProductoPorcentaje,
          beneficioTipo: campana.beneficioTipo ?? 'descuento',
          puntosBeneficio: campana.puntosLimiteOtorgamientos != null && (campana.puntosOtorgados ?? 0) >= campana.puntosLimiteOtorgamientos
            ? 0
            : (campana.puntosBeneficio ?? 0),
          puntosMontoMinimo: Number(campana.puntosMontoMinimo ?? 0),
          limiteUsos: campana.limiteUsos,
          usosActuales: campana.usosActuales,
          usosRestantes: campana.limiteUsos == null ? null : Math.max(0, campana.limiteUsos - campana.usosActuales),
          fechaInicio: campana.fechaInicio?.toISOString() ?? null,
          fechaFin: campana.fechaFin?.toISOString() ?? null,
          visitas: campana.visitas,
        },
        // El ID no concede acceso: el endpoint de eventos vuelve a validar que
        // pertenezca al restaurante. Permite que cada evento conserve el touch
        // aun si la inicialización best-effort de la sesión falló.
        contexto: { campaniaSlug: campana.slug, campanaId: campana.id },
        utms: {
          utmSource: campana.utmSource,
          utmMedium: campana.utmMedium,
          utmCampaign: campana.utmCampaign,
          utmTerm: campana.utmTerm,
          utmContent: campana.utmContent,
        },
      },
    })
  })
  return route
}

function crearRepositorioSmartLinksDrizzle(): RepositorioSmartLinksMarketing {
  const db = drizzle(pool)
  return {
    async buscarCampanaActiva(username, slug) {
      const [campana] = await db.select({
        restauranteId: MarketingCampanaTable.restauranteId,
        id: MarketingCampanaTable.id,
        nombre: MarketingCampanaTable.nombre,
        slug: MarketingCampanaTable.slug,
        tipo: MarketingCampanaTable.tipo,
        categoria: MarketingCampanaTable.categoria,
        destinoTipo: MarketingCampanaTable.destinoTipo,
        productoId: MarketingCampanaTable.productoId,
        carritoRep: MarketingCampanaTable.carritoRep,
        codigoDescuentoId: MarketingCampanaTable.codigoDescuentoId,
        codigoDescuento: CodigoDescuentoTable.codigo,
        descuentoProductoPorcentaje: MarketingCampanaTable.descuentoProductoPorcentaje,
        beneficioTipo: MarketingCampanaTable.beneficioTipo,
        puntosBeneficio: MarketingCampanaTable.puntosBeneficio,
        puntosMontoMinimo: MarketingCampanaTable.puntosMontoMinimo,
        puntosLimiteOtorgamientos: MarketingCampanaTable.puntosLimiteOtorgamientos,
        puntosLimitePorCliente: MarketingCampanaTable.puntosLimitePorCliente,
        limiteUsos: MarketingCampanaTable.limiteUsos,
        usosActuales: MarketingCampanaTable.usosActuales,
        diaSemana: MarketingCampanaTable.diaSemana,
        fechaInicio: MarketingCampanaTable.fechaInicio,
        fechaFin: MarketingCampanaTable.fechaFin,
        visitas: MarketingCampanaTable.visitas,
        utmSource: MarketingCampanaTable.utmSource,
        utmMedium: MarketingCampanaTable.utmMedium,
        utmCampaign: MarketingCampanaTable.utmCampaign,
        utmTerm: MarketingCampanaTable.utmTerm,
        utmContent: MarketingCampanaTable.utmContent,
      }).from(MarketingCampanaTable)
        .innerJoin(RestauranteTable, eq(MarketingCampanaTable.restauranteId, RestauranteTable.id))
        .leftJoin(CodigoDescuentoTable, and(
          eq(MarketingCampanaTable.codigoDescuentoId, CodigoDescuentoTable.id),
          eq(MarketingCampanaTable.restauranteId, CodigoDescuentoTable.restauranteId),
          eq(CodigoDescuentoTable.activo, true),
        ))
        .where(and(
          eq(RestauranteTable.username, username),
          eq(MarketingCampanaTable.slug, slug),
          eq(MarketingCampanaTable.estado, 'activa'),
        )).limit(1)
      if (!campana) return null
      if (campana.beneficioTipo === 'puntos' && campana.puntosLimiteOtorgamientos != null) {
        const [otorgados] = await db.select({ total: sql<number>`count(*)` })
          .from(PedidoUnificadoTable)
          .where(and(
            eq(PedidoUnificadoTable.restauranteId, campana.restauranteId),
            eq(PedidoUnificadoTable.marketingCampanaId, campana.id),
            sql`${PedidoUnificadoTable.puntosBonus} > 0`,
            eq(PedidoUnificadoTable.pagado, true),
            sql`${PedidoUnificadoTable.estado} <> 'cancelled'`,
          ))
        return { ...campana, puntosOtorgados: Number(otorgados?.total) || 0 }
      }
      return campana
    },
  }
}

const marketingSmartLinksRoute = crearMarketingSmartLinksRoute({
  repositorio: crearRepositorioSmartLinksDrizzle(),
  async enriquecerContexto(contexto) {
    const db = drizzle(pool)
    const ahora = new Date()
    const expiraAt = new Date(ahora.getTime() + 30 * 60 * 1000)
    let visitaContada = false
    try {
      let [sesion] = await db.select().from(MarketingSesionTable).where(and(
        eq(MarketingSesionTable.restauranteId, contexto.restauranteId),
        eq(MarketingSesionTable.sesionUuid, contexto.sesionUuid),
      )).limit(1)
      let contarVisita = false
      if (!sesion) {
        const insercion = await db.insert(MarketingSesionTable).values({
          restauranteId: contexto.restauranteId,
          sesionUuid: contexto.sesionUuid,
          visitorId: contexto.visitorId,
          firstTouchTipo: 'campana', firstTouchCampanaId: contexto.campanaId,
          firstTouchRecetaCodigo: null, firstTouchAt: ahora,
          lastTouchTipo: 'campana', lastTouchCampanaId: contexto.campanaId,
          lastTouchRecetaCodigo: null, lastTouchAt: ahora, expiraAt,
        }).onDuplicateKeyUpdate({
          set: { id: sql`${MarketingSesionTable.id}` },
        })
        contarVisita = Number(insercion[0]?.affectedRows ?? 0) === 1
        ;[sesion] = await db.select().from(MarketingSesionTable).where(and(
          eq(MarketingSesionTable.restauranteId, contexto.restauranteId),
          eq(MarketingSesionTable.sesionUuid, contexto.sesionUuid),
        )).limit(1)
      }
      if (!sesion || sesion.visitorId !== contexto.visitorId) throw new Error('Sesión de campaña inválida')
      if (!contarVisita) {
        contarVisita = sesion.lastTouchCampanaId !== contexto.campanaId || sesion.expiraAt < ahora
        await db.update(MarketingSesionTable).set({
          lastTouchTipo: 'campana', lastTouchCampanaId: contexto.campanaId,
          lastTouchRecetaCodigo: null, lastTouchAt: ahora, expiraAt,
        }).where(and(eq(MarketingSesionTable.restauranteId, contexto.restauranteId), eq(MarketingSesionTable.id, sesion.id)))
      }
      if (contarVisita) {
        await db.update(MarketingCampanaTable)
          .set({ visitas: sql`${MarketingCampanaTable.visitas} + 1` })
          .where(and(eq(MarketingCampanaTable.restauranteId, contexto.restauranteId), eq(MarketingCampanaTable.id, contexto.campanaId)))
        visitaContada = true
      }
    } catch (error) {
      // La analítica de sesión es best-effort; aun si esa tabla falla, la
      // apertura real del Smart Link no debe perderse del contador compacto.
      if (!visitaContada) {
        await db.update(MarketingCampanaTable)
          .set({ visitas: sql`${MarketingCampanaTable.visitas} + 1` })
          .where(and(eq(MarketingCampanaTable.restauranteId, contexto.restauranteId), eq(MarketingCampanaTable.id, contexto.campanaId)))
      }
      throw error
    }
  },
})

/** El resolver público no devuelve cliente, teléfono, cupón ni texto interno. */
export interface EnlaceRecetaPublico {
  restauranteId: number
  tokenHash: string
  recetaCodigo: string | null
  destinoTipo: 'tienda' | 'producto' | 'carrito'
  productoId: number | null
  carritoRep: string | null
  codigoDescuentoId?: number | null
  codigoDescuento?: string | null
}

export interface RepositorioRecetasPublicasMarketing {
  buscarEnlaceActivo(username: string, tokenHash: string, ahora: Date): Promise<EnlaceRecetaPublico | null>
}

export interface ContextoRecetaPublicaMarketing {
  restauranteId: number
  recetaCodigo: string
  visitorId: string
  sesionUuid: string
  eventoUuid: string
}

export interface DependenciasRecetasPublicasMarketing {
  repositorio: RepositorioRecetasPublicasMarketing
  enriquecerContexto: (contexto: ContextoRecetaPublicaMarketing) => Promise<void>
  ahora?: () => Date
}

const tokenRecetaPublicoRegex = /^[A-Za-z0-9_-]{20,200}$/

function fallbackRecetaPublica() {
  // Misma respuesta para token inválido, vencido, inactivo o de otro tenant.
  return { success: true, data: { encontrada: false, destino: { tipo: 'tienda' as const } } }
}

function contextoRecetaPublica(query: unknown, enlace: EnlaceRecetaPublico): ContextoRecetaPublicaMarketing | null {
  const parsed = smartLinkContextoSchema.safeParse(query)
  if (!parsed.success || !enlace.recetaCodigo) return null
  const { visitorId, sesionUuid, eventoUuid } = parsed.data
  if (!visitorId || !sesionUuid || !eventoUuid) return null
  return { restauranteId: enlace.restauranteId, recetaCodigo: enlace.recetaCodigo, visitorId, sesionUuid, eventoUuid }
}

export function crearMarketingRecetasPublicasRoute(dependencias: DependenciasRecetasPublicasMarketing): Hono {
  const route = new Hono()
  route.get('/marketing/recetas/:username/:token', async (c) => {
    const { username, token } = c.req.param()
    if (!username?.trim() || !tokenRecetaPublicoRegex.test(token ?? '')) return c.json(fallbackRecetaPublica())

    const tokenHash = hashTokenMarketing(token)
    const enlace = await dependencias.repositorio.buscarEnlaceActivo(username, tokenHash, dependencias.ahora?.() ?? new Date())
    // La comprobación segura es necesaria incluso luego del lookup indexado;
    // tampoco se confía en un repositorio alternativo durante pruebas/futuros usos.
    if (!enlace || !coincideTokenMarketingSeguro(token, enlace.tokenHash)) return c.json(fallbackRecetaPublica())

    const contexto = contextoRecetaPublica(c.req.query(), enlace)
    if (contexto) {
      try {
        await dependencias.enriquecerContexto(contexto)
      } catch (error) {
        console.error('[marketing] No se pudo enriquecer contexto de receta:', error)
      }
    }
    return c.json({
      success: true,
      data: {
        encontrada: true,
        destino: destinoSmartLink(enlace),
        beneficio: beneficioSmartLink(enlace),
        // La receta es contexto comercial, no identidad. El cliente asociado
        // al enlace nunca cruza el borde público.
        contexto: enlace.recetaCodigo ? { recetaCodigo: enlace.recetaCodigo } : undefined,
      },
    })
  })
  return route
}

function crearRepositorioRecetasPublicasDrizzle(): RepositorioRecetasPublicasMarketing {
  const db = drizzle(pool)
  return {
    async buscarEnlaceActivo(username, tokenHash, ahora) {
      const [enlace] = await db.select({
        restauranteId: MarketingEnlaceTable.restauranteId,
        tokenHash: MarketingEnlaceTable.tokenHash,
        recetaCodigo: MarketingEnlaceTable.recetaCodigo,
        destinoTipo: MarketingEnlaceTable.destinoTipo,
        productoId: MarketingEnlaceTable.productoId,
        carritoRep: MarketingEnlaceTable.carritoRep,
        codigoDescuentoId: MarketingEnlaceTable.codigoDescuentoId,
        codigoDescuento: CodigoDescuentoTable.codigo,
      }).from(MarketingEnlaceTable)
        .innerJoin(RestauranteTable, eq(MarketingEnlaceTable.restauranteId, RestauranteTable.id))
        .leftJoin(CodigoDescuentoTable, and(
          eq(MarketingEnlaceTable.codigoDescuentoId, CodigoDescuentoTable.id),
          eq(MarketingEnlaceTable.restauranteId, CodigoDescuentoTable.restauranteId),
          eq(CodigoDescuentoTable.activo, true),
        ))
        .where(and(
          eq(RestauranteTable.username, username),
          eq(MarketingEnlaceTable.tokenHash, tokenHash),
          eq(MarketingEnlaceTable.activo, true),
          or(isNull(MarketingEnlaceTable.expiraAt), gt(MarketingEnlaceTable.expiraAt, ahora)),
        )).limit(1)
      return enlace ?? null
    },
  }
}

const marketingRecetasPublicRoute = crearMarketingRecetasPublicasRoute({
  repositorio: crearRepositorioRecetasPublicasDrizzle(),
  async enriquecerContexto(contexto) {
    await guardarEventosMarketing(drizzle(pool), contexto.restauranteId, [{
      eventoUuid: contexto.eventoUuid,
      sesionUuid: contexto.sesionUuid,
      visitorId: contexto.visitorId,
      tipo: 'session_start',
      ocurridoAt: new Date(),
      touch: { tipo: 'receta', recetaCodigo: contexto.recetaCodigo },
    }])
  },
})

export async function asegurarCampanasMaestras(db: any, restauranteId: number) {
  try {
    const existentes = await db.select({ id: MarketingCampanaTable.id, slug: MarketingCampanaTable.slug })
      .from(MarketingCampanaTable)
      .where(and(
        eq(MarketingCampanaTable.restauranteId, restauranteId),
        inArray(MarketingCampanaTable.slug, ['lo-mismo', 'reactivacion']),
      ))

    const slugsExistentes = new Set(existentes.map((c: any) => c.slug))

    if (!slugsExistentes.has('lo-mismo')) {
      try {
        await db.insert(MarketingCampanaTable).values({
          restauranteId,
          nombre: '¿Lo mismo de siempre?',
          slug: 'lo-mismo',
          tipo: 'lo_mismo',
          estado: 'activa',
          destinoTipo: 'tienda',
        } as any)
      } catch (e) {
        console.warn('[marketing] Fallback inserción lo-mismo:', e)
        await db.insert(MarketingCampanaTable).values({
          restauranteId,
          nombre: '¿Lo mismo de siempre?',
          slug: 'lo-mismo',
          tipo: 'recompra',
          estado: 'activa',
          destinoTipo: 'tienda',
        } as any).catch(() => {})
      }
    }

    if (!slugsExistentes.has('reactivacion')) {
      try {
        await db.insert(MarketingCampanaTable).values({
          restauranteId,
          nombre: 'Reactivación con Descuento',
          slug: 'reactivacion',
          tipo: 'reactivacion',
          estado: 'activa',
          destinoTipo: 'tienda',
          descuentoProductoPorcentaje: 10,
        } as any)
      } catch (e) {
        console.warn('[marketing] Fallback inserción reactivacion:', e)
        await db.insert(MarketingCampanaTable).values({
          restauranteId,
          nombre: 'Reactivación con Descuento',
          slug: 'reactivacion',
          tipo: 'retencion',
          estado: 'activa',
          destinoTipo: 'tienda',
          descuentoProductoPorcentaje: 10,
        } as any).catch(() => {})
      }
    }
  } catch (err) {
    console.error('[marketing] Error asegurando campañas maestras:', err)
  }
}

export async function asegurarCampanaMaestra(
  db: any,
  restauranteId: number,
  tipo: 'lo_mismo' | 'reactivacion',
) {
  const slug = tipo === 'lo_mismo' ? 'lo-mismo' : 'reactivacion'
  const [campana] = await db.select()
    .from(MarketingCampanaTable)
    .where(and(
      eq(MarketingCampanaTable.restauranteId, restauranteId),
      eq(MarketingCampanaTable.slug, slug),
    ))
    .limit(1)

  if (campana) return campana

  await asegurarCampanasMaestras(db, restauranteId)

  const [creada] = await db.select()
    .from(MarketingCampanaTable)
    .where(and(
      eq(MarketingCampanaTable.restauranteId, restauranteId),
      eq(MarketingCampanaTable.slug, slug),
    ))
    .limit(1)

  return creada ?? null
}

export function crearMarketingGrowthPublicRoute(db = drizzle(pool)): Hono {
  const route = new Hono()
  route.post('/growth/resolver-enlace', zValidator('json', z.object({
    token: z.string().trim().min(1),
    restauranteSlug: z.string().trim().min(1),
  })), async (c) => {
    try {
      const { token, restauranteSlug } = c.req.valid('json')
      const payload = descifrarGrowthPayload(token)
      if (!payload) {
        return c.json({ success: false, code: 'TOKEN_INVALIDO', message: 'El enlace no es válido o ha sido modificado.' }, 400)
      }

    if (payload.exp != null && Date.now() > payload.exp) {
      return c.json({ success: false, code: 'TOKEN_EXPIRADO', message: 'Este beneficio exclusivo ha expirado.' }, 410)
    }

    // 1. Buscar restaurante por slug/username o id
    const [restaurante] = await db.select({
      id: RestauranteTable.id,
      nombre: RestauranteTable.nombre,
      username: RestauranteTable.username,
      deliveryEnabled: RestauranteTable.deliveryEnabled,
      takeawayEnabled: RestauranteTable.takeawayEnabled,
      deliveryFee: RestauranteTable.deliveryFee,
      direccionSoloTexto: RestauranteTable.direccionSoloTexto,
    }).from(RestauranteTable).where(
      or(eq(RestauranteTable.username, restauranteSlug), eq(RestauranteTable.id, payload.rId))
    ).limit(1)

    if (!restaurante || restaurante.id !== payload.rId) {
      return c.json({ success: false, code: 'RESTAURANTE_NO_COINCIDE', message: 'El enlace no corresponde a este restaurante.' }, 404)
    }

    // 2. Buscar cliente
    const [cliente] = await db.select({
      id: ClienteTable.id,
      nombre: ClienteTable.nombre,
      telefono: ClienteTable.telefono,
      direccion: ClienteTable.direccion,
    }).from(ClienteTable).where(and(
      eq(ClienteTable.id, payload.cId),
      eq(ClienteTable.restauranteId, payload.rId),
    )).limit(1)

    if (!cliente) {
      return c.json({ success: false, code: 'CLIENTE_NO_ENCONTRADO', message: 'El cliente no fue encontrado.' }, 404)
    }

    // 3. Buscar último pedido para dirección habitual y método de pago
    const [ultimoPedido] = await db.select({
      id: PedidoUnificadoTable.id,
      tipo: PedidoUnificadoTable.tipo,
      direccion: PedidoUnificadoTable.direccion,
      latitud: PedidoUnificadoTable.latitud,
      longitud: PedidoUnificadoTable.longitud,
      metodoPago: PedidoUnificadoTable.metodoPago,
      sucursalId: PedidoUnificadoTable.sucursalId,
      deliveryFee: PedidoUnificadoTable.deliveryFee,
    }).from(PedidoUnificadoTable).where(and(
      eq(PedidoUnificadoTable.restauranteId, payload.rId),
      or(eq(PedidoUnificadoTable.clienteId, cliente.id), eq(PedidoUnificadoTable.telefono, cliente.telefono)),
      ne(PedidoUnificadoTable.estado, 'cancelled'),
    )).orderBy(desc(PedidoUnificadoTable.id)).limit(1)

    // 4. Reconstruir items del carrito
    let itemsParaProcesar: Array<{
      productoId: number
      cantidad: number
      varianteId?: number
      varianteSecundariaId?: number
      agregados?: Array<{ id: number; nombre?: string; precio?: number }> | number[]
      ingredientesExcluidos?: number[]
      nota?: string
    }> = []

    if (payload.rep) {
      const parsed = parseCarritoPrearmado(payload.rep)
      if (parsed) {
        itemsParaProcesar = parsed.map((p) => ({
          productoId: p.productoId,
          cantidad: p.cantidad,
          varianteId: p.varianteId,
          varianteSecundariaId: p.varianteSecundariaId,
          agregados: p.agregadoIds,
        }))
      }
    } else if (ultimoPedido) {
      const itemsDb = await db.select().from(ItemPedidoUnificadoTable)
        .where(eq(ItemPedidoUnificadoTable.pedidoId, ultimoPedido.id))

      itemsParaProcesar = itemsDb.map((item) => ({
        productoId: item.productoId,
        cantidad: item.cantidad,
        varianteId: item.varianteId ?? undefined,
        varianteSecundariaId: item.varianteSecundariaId ?? undefined,
        agregados: Array.isArray(item.agregados)
          ? (item.agregados as any[]).map((a) => (typeof a === 'object' && a !== null ? Number(a.id) : Number(a))).filter(Number.isFinite)
          : [],
        ingredientesExcluidos: Array.isArray(item.ingredientesExcluidos) ? (item.ingredientesExcluidos as number[]) : [],
        nota: item.nota || undefined,
      }))
    }

    // 5. Cargar productos vigentes y validar precios
    const productoIds = [...new Set(itemsParaProcesar.map((i) => i.productoId))]
    const productosDb = productoIds.length > 0
      ? await db.select().from(ProductoTable).where(and(
          eq(ProductoTable.restauranteId, payload.rId),
          inArray(ProductoTable.id, productoIds),
          eq(ProductoTable.activo, true),
        ))
      : []
    const productosMap = new Map(productosDb.map((p) => [p.id, p]))

    const varianteIds = itemsParaProcesar.flatMap((i) => [i.varianteId, i.varianteSecundariaId].filter((id): id is number => id != null))
    const variantesDb = varianteIds.length > 0
      ? await db.select().from(VarianteProductoTable).where(inArray(VarianteProductoTable.id, varianteIds))
      : []
    const variantesMap = new Map(variantesDb.map((v) => [v.id, v]))

    const agregadoIds = itemsParaProcesar.flatMap((i) => (Array.isArray(i.agregados) ? i.agregados.map(Number) : []))
    const agregadosDb = agregadoIds.length > 0
      ? await db.select().from(AgregadoTable).where(inArray(AgregadoTable.id, agregadoIds))
      : []
    const agregadosMap = new Map(agregadosDb.map((a) => [a.id, a]))

    const carritoReconstruido = itemsParaProcesar.map((item, index) => {
      const prod = productosMap.get(item.productoId)
      if (!prod) return null
      const var1 = item.varianteId ? variantesMap.get(item.varianteId) : null
      const var2 = item.varianteSecundariaId ? variantesMap.get(item.varianteSecundariaId) : null

      const agregadosObj = (item.agregados || []).map((id) => agregadosMap.get(Number(id))).filter(Boolean) as Array<{ id: number; nombre: string; precio: string | number }>

      let precioUnitario = var1 ? Number(var1.precio) : Number(prod.precio)
      precioUnitario += var2 ? Number(var2.precio) : 0
      if (prod.descuento && prod.descuento > 0) {
        precioUnitario *= (1 - prod.descuento / 100)
      }
      precioUnitario += agregadosObj.reduce((acc, a) => acc + Number(a.precio || 0), 0)

      const nombresVariantes = [var1?.nombre, var2?.nombre].filter(Boolean).join(' · ')
      const nombreCompleto = nombresVariantes ? `${prod.nombre} - ${nombresVariantes}` : prod.nombre

      return {
        id: `growth-${payload.campana}-${index}`,
        productoId: prod.id,
        categoria: prod.categoria,
        productoNombre: prod.nombre,
        nombre: nombreCompleto,
        precio: precioUnitario.toFixed(2),
        precioOriginal: (var1?.precio || prod.precio).toString(),
        descuento: prod.descuento || 0,
        imagenUrl: prod.imagenUrl,
        cantidad: item.cantidad ?? 1,
        varianteId: var1?.id,
        varianteNombre: var1?.nombre,
        varianteSecundariaId: var2?.id,
        varianteSecundariaNombre: var2?.nombre,
        agregados: agregadosObj,
        ingredientesExcluidos: item.ingredientesExcluidos || [],
        nota: item.nota,
        esCanjePuntos: false,
        puntosNecesarios: 0,
        puntosGanados: prod.puntosGanados ?? 0,
      }
    }).filter(Boolean)

    const itemsTotal = carritoReconstruido.reduce((sum, it) => sum + Number(it.precio) * it.cantidad, 0)
    const lat = ultimoPedido?.latitud ? Number(ultimoPedido.latitud) : null
    const lng = ultimoPedido?.longitud ? Number(ultimoPedido.longitud) : null
    const deliveryFee = Number(ultimoPedido?.deliveryFee || 0)

    let cuponCodigo: string | null = null
    let cuponId: number | null = null
    /** Vencimiento REAL del cupón (no el del token): es el que la tienda puede prometer. */
    let cuponExpiraAt: Date | null = null
    if (payload.dto && payload.dto > 0) {
      try {
        const [enlaceConCupon] = await db.select({
          cuponId: CodigoDescuentoTable.id,
          codigo: CodigoDescuentoTable.codigo,
          activo: CodigoDescuentoTable.activo,
          fechaFin: CodigoDescuentoTable.fechaFin,
        })
          .from(MarketingEnlaceTable)
          .innerJoin(CodigoDescuentoTable, eq(CodigoDescuentoTable.id, MarketingEnlaceTable.codigoDescuentoId))
          .where(and(
            eq(MarketingEnlaceTable.restauranteId, payload.rId),
            eq(MarketingEnlaceTable.clienteId, payload.cId),
            eq(CodigoDescuentoTable.activo, true),
          ))
          .orderBy(desc(MarketingEnlaceTable.id))
          .limit(1)

        if (enlaceConCupon && (!enlaceConCupon.fechaFin || new Date(enlaceConCupon.fechaFin) > new Date())) {
          cuponCodigo = enlaceConCupon.codigo
          cuponId = enlaceConCupon.cuponId
          cuponExpiraAt = enlaceConCupon.fechaFin ?? null
        } else {
          // El Motor de Recompra no deja fila en `marketing_enlace`: su cupón es el determinístico
          // `VOLVE{d}-{clienteId}`, que emitió el ENVÍO. Acá sólo se LEE —reabrirlo no puede extender
          // las 48 hs del último toque ni revivir un cupón ya usado—.
          const cuponRecupero = await resolverCuponLinkRecupero(db, payload.rId, payload.cId, payload.dto)
          if (cuponRecupero) {
            cuponCodigo = cuponRecupero.codigo
            cuponId = cuponRecupero.id
            cuponExpiraAt = cuponRecupero.fechaFin
          } else if (payload.origen !== 'recompra') {
            const codigo = `GROWTH-${payload.cId}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`
            const expiraAt = payload.exp ? new Date(payload.exp) : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
            const [insertRes] = await db.insert(CodigoDescuentoTable).values({
              restauranteId: payload.rId,
              codigo,
              tipo: 'porcentaje',
              valor: String(payload.dto),
              limiteUsos: 1,
              usosActuales: 0,
              montoMinimo: '0.00',
              fechaInicio: new Date(),
              fechaFin: expiraAt,
              activo: true,
              generadoAutomaticamente: true,
            })
            cuponCodigo = codigo
            cuponId = Number(insertRes.insertId)
            cuponExpiraAt = expiraAt
          }
        }
      } catch (err) {
        console.error('Error resolviendo cupón para growth payload:', err)
      }
    }
    // El token lleva el `%` a propósito, pero quien lo hace cumplir es el cupón: sin cupón vigente la
    // tienda no puede mostrar un banner que el checkout después rechaza (vencido, inactivo o ya usado).
    const hayDescuento = cuponId != null && (payload.dto ?? 0) > 0

    const campanaSlug = payload.campana === 'lo_mismo' ? 'lo-mismo' : 'reactivacion'
    const campanaRecord = await asegurarCampanaMaestra(db, payload.rId, payload.campana)

    return c.json({
      success: true,
      data: {
        modalidad: payload.modalidad,
        campana: payload.campana,
        campanaSlug,
        campanaId: campanaRecord?.id ?? null,
        cliente: {
          id: cliente.id,
          nombre: cliente.nombre || '',
          telefono: cliente.telefono || '',
          direccionHabitual: ultimoPedido ? {
            tipoPedido: ultimoPedido.tipo,
            direccion: ultimoPedido.direccion || '',
            lat,
            lng,
            metodoPago: ultimoPedido.metodoPago,
            sucursalId: ultimoPedido.sucursalId,
            deliveryFee,
          } : null,
        },
        carrito: carritoReconstruido,
        itemsTotal: itemsTotal.toFixed(2),
        descuento: {
          activo: hayDescuento,
          porcentaje: hayDescuento ? (payload.dto ?? 0) : 0,
          expiraAt: cuponExpiraAt ?? (hayDescuento ? payload.exp ?? null : null),
          codigoCupon: cuponCodigo,
          codigoDescuentoId: cuponId,
        },
        // El bonus de puntos del link personal. Reabrir el link no extiende el token; el
        // checkout vuelve a validar cliente, vencimiento y compra mínima.
        puntos: payload.puntos && payload.puntos > 0
          ? {
              activo: payload.exp == null || payload.exp >= Date.now(),
              cantidad: payload.puntos,
              montoMinimo: Math.max(0, Number(payload.pmin) || 0),
            }
          : undefined,
      },
    })
  } catch (err: any) {
    console.error('[marketing] Error en resolver-enlace:', err)
    return c.json({
      success: false,
      code: 'ERROR_RESOLVER_ENLACE',
      message: err?.message || 'No se pudo resolver el enlace de la micro-campaña.'
    }, 500)
  }
})
return route
}

// Se conserva el export histórico y se montan los resolvedores públicos junto
// al endpoint de eventos, bajo el mismo prefijo /public del servidor.
export const marketingPublicRoute = new Hono()
  .route('/', marketingRoute)
  .route('/', marketingSmartLinksRoute)
  .route('/', marketingRecetasPublicRoute)
  .route('/', crearMarketingGrowthPublicRoute())

const recetaCodigos = Object.values(RECETAS_CRECIMIENTO).map((receta) => receta.codigo) as [string, ...string[]]
const slugSchema = z.string().trim().min(3).max(191)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'El slug sólo admite minúsculas, números y guiones')
const textoOpcionalSchema = z.string().trim().min(1).max(255).nullable().optional().transform((valor) => valor ?? null)
const inversionSchema = z.union([z.number(), z.string().regex(/^\d+(?:\.\d{1,2})?$/)])
  .transform((valor) => Number(valor)).refine((valor) => Number.isFinite(valor) && valor >= 0 && valor <= 999999999999.99)
const fechaOpcionalSchema = z.coerce.date().nullable().optional().transform((valor) => valor ?? null)

const camposCampanaSchema = z.object({
  nombre: z.string().trim().min(1).max(255),
  tipo: z.enum(['adquisicion', 'recompra', 'retencion', 'lo_mismo', 'reactivacion']),
  categoria: z.enum(CATEGORIAS_CAMPANA).nullable().optional().transform((valor) => valor ?? null),
  recetaCodigo: z.enum(recetaCodigos).nullable().optional().transform((valor) => valor ?? null),
  estado: z.enum(['borrador', 'activa', 'inactiva']).optional(),
  destinoTipo: z.enum(['tienda', 'producto', 'carrito']),
  productoId: z.number().int().positive().nullable().optional(),
  carritoRep: z.string().trim().max(2048).nullable().optional(),
  codigoDescuentoId: z.number().int().positive().nullable().optional(),
  descuentoProductoPorcentaje: z.number().int().min(0).max(100).optional(),
  beneficioTipo: z.enum(['descuento', 'puntos']).optional(),
  puntosBeneficio: z.number().int().min(0).max(10000).optional(),
  puntosMontoMinimo: z.number().min(0).max(99999999).optional(),
  puntosLimiteOtorgamientos: z.number().int().positive().nullable().optional(),
  puntosLimitePorCliente: z.number().int().min(1).max(50).optional(),
  limiteUsos: z.number().int().positive().nullable().optional(),
  // Beneficio sobre todo el pedido (descuento o envío gratis): se guarda como un cupón
  // GROWTH-* propio del link que la tienda aplica sola. null lo saca.
  cuponLink: z.object({
    tipo: z.enum(['porcentaje', 'monto_fijo', 'envio_gratis']),
    valor: z.number().min(0).max(99999999),
    montoMinimo: z.number().min(0).max(99999999).optional(),
  }).nullable().optional(),
  diaSemana: z.number().int().min(0).max(6).nullable().optional(),
  fechaInicio: fechaOpcionalSchema,
  fechaFin: fechaOpcionalSchema,
  utmSource: textoOpcionalSchema,
  utmMedium: textoOpcionalSchema,
  utmCampaign: textoOpcionalSchema,
  utmTerm: textoOpcionalSchema,
  utmContent: textoOpcionalSchema,
  inversionManual: inversionSchema.optional(),
  usaGrupoControl: z.boolean().optional(),
}).superRefine((valor, ctx) => {
  if (valor.destinoTipo === 'producto' && !valor.productoId) {
    ctx.addIssue({ code: 'custom', path: ['productoId'], message: 'El destino producto requiere productoId' })
  }
  if (valor.destinoTipo === 'carrito' && !valor.carritoRep) {
    ctx.addIssue({ code: 'custom', path: ['carritoRep'], message: 'El destino carrito requiere carritoRep' })
  }
  if (valor.carritoRep && !esCarritoPrearmadoValido(valor.carritoRep)) {
    ctx.addIssue({ code: 'custom', path: ['carritoRep'], message: 'El carrito prearmado no tiene un formato válido' })
  }
  if (valor.fechaInicio && valor.fechaFin && valor.fechaFin <= valor.fechaInicio) {
    ctx.addIssue({ code: 'custom', path: ['fechaFin'], message: 'La fecha de fin debe ser posterior al inicio' })
  }
  if (valor.cuponLink && valor.cuponLink.tipo !== 'envio_gratis' && valor.cuponLink.valor <= 0) {
    ctx.addIssue({ code: 'custom', path: ['cuponLink', 'valor'], message: 'Indicá el valor del descuento' })
  }
  if (valor.cuponLink?.tipo === 'porcentaje' && valor.cuponLink.valor > 100) {
    ctx.addIssue({ code: 'custom', path: ['cuponLink', 'valor'], message: 'El descuento no puede superar el 100%' })
  }
  if (valor.beneficioTipo === 'puntos') {
    if (!valor.puntosBeneficio || valor.puntosBeneficio <= 0) {
      ctx.addIssue({ code: 'custom', path: ['puntosBeneficio'], message: 'El beneficio de puntos necesita una cantidad mayor a cero' })
    }
    if (!valor.puntosMontoMinimo || valor.puntosMontoMinimo <= 0) {
      ctx.addIssue({ code: 'custom', path: ['puntosMontoMinimo'], message: 'Indicá la compra mínima que protege el margen de los puntos' })
    }
  }
})

const crearCampanaSchema = camposCampanaSchema.extend({ slug: slugSchema })
const editarCampanaSchema = camposCampanaSchema.partial().extend({
  // El slug es estable: no se acepta ni siquiera como campo ignorado.
  slug: z.never().optional(),
}).refine((valor) => Object.keys(valor).some((clave) => clave !== 'slug'), 'No hay datos para actualizar')

type CampanaInput = z.infer<typeof camposCampanaSchema>
type CampanaCreadaInput = CampanaInput & { slug: string }

export interface RepositorioCampanasMarketing {
  listar(restauranteId: number): Promise<unknown[]>
  buscar(restauranteId: number, id: number): Promise<any | null>
  slugExiste(restauranteId: number, slug: string): Promise<boolean>
  productoPertenece(restauranteId: number, productoId: number): Promise<boolean>
  codigoPertenece(restauranteId: number, codigoId: number): Promise<boolean>
  crear(restauranteId: number, input: CampanaCreadaInput): Promise<unknown>
  actualizar(restauranteId: number, id: number, input: Partial<CampanaInput>): Promise<unknown>
  desactivar(restauranteId: number, id: number): Promise<unknown>
  tieneAtribucion(restauranteId: number, id: number): Promise<boolean>
  borrar(restauranteId: number, id: number): Promise<void>
  /** Crea o actualiza el cupón propio del link y devuelve su id. */
  guardarCuponLink?(restauranteId: number, cuponPrevioId: number | null, input: CuponLinkInput & { slug: string; limiteUsos: number | null; fechaInicio: Date | null; fechaFin: Date | null }): Promise<number>
}

type CuponLinkInput = NonNullable<z.infer<typeof camposCampanaSchema>['cuponLink']>

/** Traduce `cuponLink` a `codigoDescuentoId`, creando o reutilizando el cupón GROWTH-* del link. */
async function resolverCuponLink(
  repositorio: RepositorioCampanasMarketing,
  restauranteId: number,
  input: Partial<CampanaInput>,
  previo?: any,
): Promise<Partial<CampanaInput>> {
  const { cuponLink, ...resto } = input
  if (cuponLink === undefined) return resto
  if (cuponLink === null || resto.beneficioTipo === 'puntos') return { ...resto, codigoDescuentoId: null }
  if (!repositorio.guardarCuponLink) return resto
  const codigoDescuentoId = await repositorio.guardarCuponLink(restauranteId, previo?.cuponLinkPropioId ?? null, {
    ...cuponLink,
    slug: String((input as any).slug ?? previo?.slug ?? 'link'),
    limiteUsos: resto.limiteUsos ?? null,
    fechaInicio: (resto.fechaInicio as Date | null | undefined) ?? previo?.fechaInicio ?? null,
    fechaFin: (resto.fechaFin as Date | null | undefined) ?? previo?.fechaFin ?? null,
  })
  // El cupo vive en el cupón: la campaña no corta el link al agotarse.
  return { ...resto, codigoDescuentoId, limiteUsos: null }
}

function valoresCampana(input: Partial<CampanaInput>) {
  const valores: Record<string, unknown> = {}
  const campos = ['diaSemana', 'nombre', 'tipo', 'categoria', 'recetaCodigo', 'estado', 'destinoTipo', 'productoId', 'carritoRep', 'codigoDescuentoId', 'descuentoProductoPorcentaje', 'beneficioTipo', 'puntosBeneficio', 'puntosMontoMinimo', 'puntosLimiteOtorgamientos', 'puntosLimitePorCliente', 'limiteUsos', 'fechaInicio', 'fechaFin', 'utmSource', 'utmMedium', 'utmCampaign', 'utmTerm', 'utmContent', 'usaGrupoControl'] as const
  for (const campo of campos) if (input[campo] !== undefined) valores[campo] = input[campo]
  if (input.puntosMontoMinimo !== undefined) valores.puntosMontoMinimo = Number(input.puntosMontoMinimo).toFixed(2)
  // Un link promete descuento o puntos, nunca las dos cosas. Al cambiar de beneficio se
  // limpian los campos del otro para que un payload viejo no deje un beneficio oculto.
  if (input.beneficioTipo === 'puntos') {
    valores.descuentoProductoPorcentaje = 0
    valores.codigoDescuentoId = null
    valores.limiteUsos = null
  }
  if (input.beneficioTipo === 'descuento') {
    valores.puntosBeneficio = 0
    valores.puntosMontoMinimo = '0.00'
    valores.puntosLimiteOtorgamientos = null
    valores.puntosLimitePorCliente = 1
  }
  // Una campaña que abre la tienda es estrictamente de seguimiento. Limpiar
  // estos campos evita que un payload malformado conserve una oferta o un
  // cupo de una promoción anterior al cambiarla a campaña normal.
  if (input.destinoTipo === 'tienda') {
    valores.productoId = null
    valores.carritoRep = null
    valores.descuentoProductoPorcentaje = 0
    valores.limiteUsos = null
  }
  if (input.destinoTipo === 'carrito') {
    valores.productoId = null
    valores.descuentoProductoPorcentaje = 0
    valores.limiteUsos = null
  }
  if (input.destinoTipo === 'producto') {
    valores.carritoRep = null
  }
  if (input.inversionManual !== undefined) valores.inversionManual = input.inversionManual.toFixed(2)
  return valores
}

function crearRepositorioCampanasDrizzle(): RepositorioCampanasMarketing {
  const db = drizzle(pool)
  // Suma a cada campaña el cupón vinculado (tipo, valor y mínimo) para que el panel lo muestre
  // y lo edite; `cuponLinkPropioId` marca el cupón GROWTH-L* que el link creó y puede reescribir.
  const conCupon = async <T extends { codigoDescuentoId: number | null }>(restauranteId: number, campanas: T[]) => {
    const ids = [...new Set(campanas.map((c) => c.codigoDescuentoId).filter((id): id is number => id != null))]
    if (!ids.length) return campanas.map((c) => ({ ...c, cuponLink: null, cuponLinkPropioId: null }))
    const cupones = await db.select().from(CodigoDescuentoTable).where(and(
      eq(CodigoDescuentoTable.restauranteId, restauranteId), inArray(CodigoDescuentoTable.id, ids),
    ))
    return campanas.map((c) => {
      const cupon = cupones.find((x) => x.id === c.codigoDescuentoId)
      return {
        ...c,
        cuponLink: cupon ? { tipo: cupon.tipo, valor: Number(cupon.valor), montoMinimo: Number(cupon.montoMinimo ?? 0), codigo: cupon.codigo, limiteUsos: cupon.limiteUsos, usosActuales: cupon.usosActuales } : null,
        cuponLinkPropioId: cupon?.codigo.startsWith('GROWTH-L') ? cupon.id : null,
      }
    })
  }
  const buscar = async (restauranteId: number, id: number) => {
    const [campana] = await db.select().from(MarketingCampanaTable).where(and(
      eq(MarketingCampanaTable.restauranteId, restauranteId), eq(MarketingCampanaTable.id, id),
    )).limit(1)
    return campana ? (await conCupon(restauranteId, [campana]))[0] : null
  }
  return {
    listar: async (restauranteId) => {
      await asegurarCampanasMaestras(db, restauranteId)
      return conCupon(restauranteId, await db.select().from(MarketingCampanaTable)
        .where(eq(MarketingCampanaTable.restauranteId, restauranteId)).orderBy(MarketingCampanaTable.createdAt))
    },
    async guardarCuponLink(restauranteId, cuponPrevioId, input) {
      // Prefijo GROWTH-: la tienda y el checkout lo aceptan aunque el local no tenga el módulo de cupones.
      const valores = {
        tipo: input.tipo,
        valor: input.tipo === 'envio_gratis' ? '0.00' : input.valor.toFixed(2),
        montoMinimo: (input.montoMinimo ?? 0).toFixed(2),
        limiteUsos: input.limiteUsos,
        fechaInicio: input.fechaInicio,
        fechaFin: input.fechaFin,
        activo: true,
      }
      if (cuponPrevioId != null) {
        await db.update(CodigoDescuentoTable).set(valores).where(and(
          eq(CodigoDescuentoTable.restauranteId, restauranteId), eq(CodigoDescuentoTable.id, cuponPrevioId),
        ))
        return cuponPrevioId
      }
      const base = `GROWTH-L${input.slug.toUpperCase().replace(/[^A-Z0-9]+/g, '').slice(0, 30)}`
      const codigo = `${base}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`
      const resultado = await db.insert(CodigoDescuentoTable).values({
        restauranteId, codigo, usosActuales: 0, generadoAutomaticamente: true, ...valores,
      })
      return Number(resultado[0].insertId)
    },
    buscar,
    async slugExiste(restauranteId, slug) {
      const [campana] = await db.select({ id: MarketingCampanaTable.id }).from(MarketingCampanaTable).where(and(
        eq(MarketingCampanaTable.restauranteId, restauranteId), eq(MarketingCampanaTable.slug, slug),
      )).limit(1)
      return Boolean(campana)
    },
    async productoPertenece(restauranteId, productoId) {
      const [producto] = await db.select({ id: ProductoTable.id }).from(ProductoTable).where(and(
        eq(ProductoTable.restauranteId, restauranteId), eq(ProductoTable.id, productoId),
      )).limit(1)
      return Boolean(producto)
    },
    async codigoPertenece(restauranteId, codigoId) {
      const [codigo] = await db.select({ id: CodigoDescuentoTable.id }).from(CodigoDescuentoTable).where(and(
        eq(CodigoDescuentoTable.restauranteId, restauranteId), eq(CodigoDescuentoTable.id, codigoId),
      )).limit(1)
      return Boolean(codigo)
    },
    async crear(restauranteId, input) {
      const ahora = new Date()
      const estado = input.estado ?? 'borrador'
      const resultado = await db.insert(MarketingCampanaTable).values({
        restauranteId, slug: input.slug, nombre: input.nombre, tipo: input.tipo,
        ...valoresCampana(input), estado,
        activadaAt: estado === 'activa' ? ahora : null,
        desactivadaAt: estado === 'inactiva' ? ahora : null,
      } as any)
      return (await buscar(restauranteId, Number(resultado[0].insertId)))!
    },
    async actualizar(restauranteId, id, input) {
      const previo = await buscar(restauranteId, id)
      if (!previo) throw new Error('NOT_FOUND')
      const valores = valoresCampana(input)
      const ahora = new Date()
      if (input.estado === 'activa' && previo.estado !== 'activa') {
        valores.activadaAt = ahora; valores.desactivadaAt = null
      }
      if (input.estado === 'inactiva' && previo.estado !== 'inactiva') valores.desactivadaAt = ahora
      valores.updatedAt = ahora
      await db.update(MarketingCampanaTable).set(valores as any).where(and(eq(MarketingCampanaTable.id, id), eq(MarketingCampanaTable.restauranteId, restauranteId)))
      return (await buscar(restauranteId, id))!
    },
    async desactivar(restauranteId, id) {
      return this.actualizar(restauranteId, id, { estado: 'inactiva' })
    },
    async tieneAtribucion(restauranteId, id) {
      const [atribucion, pedido] = await Promise.all([
        db.select({ id: PedidoMarketingAtribucionTable.id }).from(PedidoMarketingAtribucionTable)
          .where(and(
            eq(PedidoMarketingAtribucionTable.restauranteId, restauranteId),
            eq(PedidoMarketingAtribucionTable.campanaId, id),
          )).limit(1),
        db.select({ id: PedidoUnificadoTable.id }).from(PedidoUnificadoTable)
          .where(and(
            eq(PedidoUnificadoTable.restauranteId, restauranteId),
            eq(PedidoUnificadoTable.marketingCampanaId, id),
          )).limit(1),
      ])
      return Boolean(atribucion[0] || pedido[0])
    },
    async borrar(restauranteId, id) {
      await db.delete(MarketingCampanaTable).where(and(eq(MarketingCampanaTable.id, id), eq(MarketingCampanaTable.restauranteId, restauranteId)))
    },
  }
}

async function validarReferenciasCampana(repositorio: RepositorioCampanasMarketing, restauranteId: number, input: Partial<CampanaInput>) {
  if (input.productoId != null && !await repositorio.productoPertenece(restauranteId, input.productoId)) return 'El producto no pertenece al restaurante'
  if (input.codigoDescuentoId != null && !await repositorio.codigoPertenece(restauranteId, input.codigoDescuentoId)) return 'El código de descuento no pertenece al restaurante'
  return null
}

/**
 * Ajusta el bonus de puntos de una campaña al techo de margen del club. La promesa del link y lo
 * que el checkout puede acreditar tienen que coincidir: si el dueño pide más puntos de los que
 * entran en su compra mínima, se guarda el máximo permitido en vez de prometer de más.
 * Sólo toca las campañas de puntos: una campaña de descuento no abre la configuración del club.
 */
async function ajustarPuntosCampana(
  restauranteId: number,
  input: Partial<CampanaInput>,
  previo?: Partial<CampanaInput> | null,
): Promise<{ ok: true; input: Partial<CampanaInput> } | { ok: false; message: string }> {
  const tipo = input.beneficioTipo ?? previo?.beneficioTipo
  if (tipo !== 'puntos') return { ok: true, input }
  const puntos = Number(input.puntosBeneficio ?? previo?.puntosBeneficio ?? 0)
  const minimo = Number(input.puntosMontoMinimo ?? previo?.puntosMontoMinimo ?? 0)
  if (!Number.isFinite(puntos) || puntos <= 0) return { ok: false, message: 'Indicá cuántos puntos extra otorga la campaña' }
  if (!Number.isFinite(minimo) || minimo <= 0) return { ok: false, message: 'Indicá la compra mínima que protege el margen de los puntos' }
  const politica = await cargarPoliticaIncentivosPuntos(drizzle(pool), restauranteId)
  if (!politica.disponible || !politica.config) {
    return { ok: false, message: 'El Club de Puntos está pausado: activalo para ofrecer puntos en una campaña' }
  }
  if (politica.config.puntosBonusPorCliente30Dias < 1) {
    return { ok: false, message: 'Los puntos extra están desactivados para los clientes: subí el cupo en el Club de puntos' }
  }
  const maximo = maximoPuntosParaCompra(politica.config, minimo)
  if (maximo < 1) {
    return { ok: false, message: 'La compra mínima es demasiado baja para un bonus de puntos: subila o reducí los puntos' }
  }
  return {
    ok: true,
    input: {
      ...input,
      puntosBeneficio: Math.min(Math.trunc(puntos), maximo),
      puntosMontoMinimo: minimo,
    },
  }
}

const idParamSchema = z.object({ id: z.coerce.number().int().positive() })

// Estas subrutas comparten /marketing. Los middlewares se registran por endpoint:
// use('*') también alcanzaría rutas hermanas y exigiría módulos ajenos.
export function crearMarketingCampanasRoute(
  repositorio: RepositorioCampanasMarketing,
  middlewares: MiddlewareHandler[] = [],
) {
  const route = new Hono()

  route.get('/campanas', ...middlewares, async (c) => c.json({ success: true, data: await repositorio.listar((c as any).user.id) }))
  route.post('/campanas', ...middlewares, zValidator('json', crearCampanaSchema), async (c) => {
    const restauranteId = (c as any).user.id as number; const input = c.req.valid('json')
    if (await repositorio.slugExiste(restauranteId, input.slug)) return c.json({ success: false, message: 'Ya existe una campaña con ese slug' }, 409)
    const error = await validarReferenciasCampana(repositorio, restauranteId, input)
    if (error) return c.json({ success: false, message: error }, 400)
    const ajuste = await ajustarPuntosCampana(restauranteId, input)
    if (!ajuste.ok) return c.json({ success: false, message: ajuste.message }, 400)
    const conCupon = await resolverCuponLink(repositorio, restauranteId, ajuste.input)
    return c.json({ success: true, data: await repositorio.crear(restauranteId, conCupon as CampanaCreadaInput) }, 201)
  })
  route.get('/campanas/:id', ...middlewares, zValidator('param', idParamSchema), async (c) => {
    const campana = await repositorio.buscar((c as any).user.id, c.req.valid('param').id)
    return campana ? c.json({ success: true, data: campana }) : c.json({ success: false, message: 'Campaña no encontrada' }, 404)
  })
  route.put('/campanas/:id', ...middlewares, zValidator('param', idParamSchema), zValidator('json', editarCampanaSchema), async (c) => {
    const restauranteId = (c as any).user.id as number; const id = c.req.valid('param').id; const input = c.req.valid('json')
    const previo = await repositorio.buscar(restauranteId, id)
    if (!previo) return c.json({ success: false, message: 'Campaña no encontrada' }, 404)
    const error = await validarReferenciasCampana(repositorio, restauranteId, input)
    if (error) return c.json({ success: false, message: error }, 400)
    const ajuste = await ajustarPuntosCampana(restauranteId, input, previo)
    if (!ajuste.ok) return c.json({ success: false, message: ajuste.message }, 400)
    const conCupon = await resolverCuponLink(repositorio, restauranteId, ajuste.input, previo)
    return c.json({ success: true, data: await repositorio.actualizar(restauranteId, id, conCupon) })
  })
  route.post('/campanas/:id/desactivar', ...middlewares, zValidator('param', idParamSchema), async (c) => {
    const campana = await repositorio.buscar((c as any).user.id, c.req.valid('param').id)
    if (!campana) return c.json({ success: false, message: 'Campaña no encontrada' }, 404)
    return c.json({ success: true, data: await repositorio.desactivar((c as any).user.id, c.req.valid('param').id) })
  })
  route.delete('/campanas/:id', ...middlewares, zValidator('param', idParamSchema), async (c) => {
    const restauranteId = (c as any).user.id as number; const id = c.req.valid('param').id
    if (!await repositorio.buscar(restauranteId, id)) return c.json({ success: false, message: 'Campaña no encontrada' }, 404)
    if (await repositorio.tieneAtribucion(restauranteId, id)) {
      const campana = await repositorio.desactivar(restauranteId, id)
      return c.json({ success: true, desactivada: true, data: campana, message: 'La campaña tiene atribución y fue desactivada' })
    }
    await repositorio.borrar(restauranteId, id)
    return c.json({ success: true, eliminada: true })
  })
  return route
}

const idempotenciaSchema = z.string().trim().min(8).max(128)
const prepararEnlaceSchema = z.object({
  clienteId: z.number().int().positive(),
  campanaId: z.number().int().positive().nullable().optional(),
  tipoCampana: z.enum(['lo_mismo', 'reactivacion']).optional(),
  descuentoPorcentaje: z.number().int().min(0).max(100).optional(),
  expiraHoras: z.number().int().positive().max(24 * 30).nullable().optional(),
  recetaCodigo: z.enum(recetaCodigos).optional(),
  codigoDescuentoId: z.number().int().positive().nullable().optional(),
  incentivo: z.object({
    descuentoPorcentaje: z.number().int().min(0).max(100),
    expiraHoras: z.number().int().positive().max(24 * 30).nullable(),
  }).optional(),
  incentivoConfirmado: z.boolean().optional(),
  expiraEnHoras: z.number().int().positive().max(24 * 30).optional(),
  idempotenciaClave: idempotenciaSchema,
}).strict()

function crearRepositorioEnlacesDrizzle(): RepositorioEnlacesMarketing {
  const db = drizzle(pool)
  return {
    async buscarPorIdempotencia(restauranteId, clave) {
      const [enlace] = await db.select().from(MarketingEnlaceTable).where(and(
        eq(MarketingEnlaceTable.restauranteId, restauranteId),
        eq(MarketingEnlaceTable.idempotenciaClave, clave),
      )).limit(1)
      return enlace ?? null
    },
    async cargarCliente(restauranteId, clienteId) {
      const [cliente] = await db.select().from(ClienteTable).where(and(
        eq(ClienteTable.restauranteId, restauranteId), eq(ClienteTable.id, clienteId),
      )).limit(1)
      if (!cliente) return null

      // RFM depende de la distribución del local: se calcula para todos los
      // clientes en un único batch, igual que la pantalla existente de Clientes.
      const clientes = await db.select({ id: ClienteTable.id }).from(ClienteTable)
        .where(eq(ClienteTable.restauranteId, restauranteId))
      const pedidos = await db.select({
        id: PedidoUnificadoTable.id, clienteId: PedidoUnificadoTable.clienteId,
        total: PedidoUnificadoTable.total, createdAt: PedidoUnificadoTable.createdAt,
      }).from(PedidoUnificadoTable).where(and(
        eq(PedidoUnificadoTable.restauranteId, restauranteId),
        ne(PedidoUnificadoTable.estado, 'cancelled'),
      ))
      const porCliente = new Map<number, { cantidadPedidos: number; totalGastado: number; fechasPedidos: number[] }>()
      for (const fila of pedidos) {
        if (fila.clienteId == null) continue
        const actual = porCliente.get(fila.clienteId) ?? { cantidadPedidos: 0, totalGastado: 0, fechasPedidos: [] }
        actual.cantidadPedidos += 1
        actual.totalGastado += Number(fila.total)
        actual.fechasPedidos.push(new Date(fila.createdAt).getTime())
        porCliente.set(fila.clienteId, actual)
      }
      const perfiles = computarPerfilesRFM(clientes.map((fila) => porCliente.get(fila.id) ?? {
        cantidadPedidos: 0, totalGastado: 0, fechasPedidos: [],
      }))
      const perfil = perfiles[clientes.findIndex((fila) => fila.id === clienteId)]
      if (!perfil) return null

      const pedidosCliente = pedidos.filter((fila) => fila.clienteId === clienteId)
      const ultimoPedido = pedidosCliente.slice().sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())[0]
      const idsPedidos = pedidosCliente.map((fila) => fila.id)
      const items = idsPedidos.length
        ? await db.select({ pedidoId: ItemPedidoUnificadoTable.pedidoId, productoId: ItemPedidoUnificadoTable.productoId, cantidad: ItemPedidoUnificadoTable.cantidad })
          .from(ItemPedidoUnificadoTable).where(inArray(ItemPedidoUnificadoTable.pedidoId, idsPedidos))
        : []
      const productoIds = [...new Set(items.map((item) => item.productoId))]
      const productos = productoIds.length
        ? await db.select({ id: ProductoTable.id, nombre: ProductoTable.nombre }).from(ProductoTable).where(and(
          eq(ProductoTable.restauranteId, restauranteId), inArray(ProductoTable.id, productoIds),
        ))
        : []
      const productosDisponibles = new Map(productos.map((producto) => [producto.id, producto]))
      const conteo = new Map<number, number>()
      for (const item of items) conteo.set(item.productoId, (conteo.get(item.productoId) ?? 0) + (item.cantidad ?? 1))
      const favoritoId = [...conteo.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]
      const favorito = favoritoId != null ? productosDisponibles.get(favoritoId) : null
      const ultimoCarrito = ultimoPedido
        ? items.filter((item) => item.pedidoId === ultimoPedido.id && productosDisponibles.has(item.productoId))
          .map((item) => ({ productoId: item.productoId, cantidad: item.cantidad ?? 1 }))
        : []
      return {
        clienteId,
        segmento: perfil.segmento,
        esVip: perfil.esVip,
        ultimoCarrito,
        productoFavorito: favorito ? { productoId: favorito.id, nombre: favorito.nombre } : null,
      }
    },
    async buscarCampana(restauranteId, campanaId) {
      const [campana] = await db.select({ id: MarketingCampanaTable.id, recetaCodigo: MarketingCampanaTable.recetaCodigo })
        .from(MarketingCampanaTable).where(and(
          eq(MarketingCampanaTable.restauranteId, restauranteId), eq(MarketingCampanaTable.id, campanaId),
        )).limit(1)
      return campana ?? null
    },
    async codigoPertenece(restauranteId, codigoDescuentoId) {
      const [codigo] = await db.select({ id: CodigoDescuentoTable.id }).from(CodigoDescuentoTable).where(and(
        eq(CodigoDescuentoTable.restauranteId, restauranteId), eq(CodigoDescuentoTable.id, codigoDescuentoId),
      )).limit(1)
      return Boolean(codigo)
    },
    async crearCupon(restauranteId, input) {
      const [existente] = await db.select({ id: CodigoDescuentoTable.id }).from(CodigoDescuentoTable).where(and(
        eq(CodigoDescuentoTable.restauranteId, restauranteId), eq(CodigoDescuentoTable.codigo, input.codigo),
      )).limit(1)
      if (existente) {
        const error: any = new Error('Código de cupón ya reservado')
        error.code = 'ER_DUP_ENTRY'
        throw error
      }
      const resultado = await db.insert(CodigoDescuentoTable).values({
        restauranteId, codigo: input.codigo, tipo: 'porcentaje', valor: String(input.descuentoPorcentaje),
        limiteUsos: 1, usosActuales: 0, montoMinimo: '0.00', fechaInicio: new Date(), fechaFin: input.expiraAt, activo: true,
        generadoAutomaticamente: true,
      })
      return { id: Number(resultado[0].insertId) }
    },
    async sacarClienteDeControl(restauranteId, clienteId) {
      const [campana] = await db.select({ id: CampanaRecompraTable.id }).from(CampanaRecompraTable).where(and(
        eq(CampanaRecompraTable.restauranteId, restauranteId),
        inArray(CampanaRecompraTable.estado, ['activa', 'pausada_manual', 'pausada_sin_saldo', 'completada']),
      )).orderBy(desc(CampanaRecompraTable.createdAt)).limit(1)
      if (!campana) return
      await db.update(ColaRecompraTable).set({ rol: 'contactado', estado: 'enviado', enviadoAt: new Date() }).where(and(
        eq(ColaRecompraTable.campanaId, campana.id), eq(ColaRecompraTable.clienteId, clienteId),
        inArray(ColaRecompraTable.rol, ['control']),
      ))
    },
    async crearEnlace(input) {
      const resultado = await db.insert(MarketingEnlaceTable).values(input)
      const [enlace] = await db.select().from(MarketingEnlaceTable).where(and(
        eq(MarketingEnlaceTable.restauranteId, input.restauranteId), eq(MarketingEnlaceTable.id, Number(resultado[0].insertId)),
      )).limit(1)
      return enlace!
    },
  }
}

export function crearMarketingEnlacesRoute(
  repositorio: RepositorioEnlacesMarketing,
  middlewares: MiddlewareHandler[] = [],
  dbInstancia?: any,
) {
  const route = new Hono()
  route.post('/enlaces', ...middlewares, zValidator('json', prepararEnlaceSchema), async (c) => {
    try {
      const restauranteId = (c as any).user.id as number
      const input = c.req.valid('json')
      const db = dbInstancia || drizzle(pool)

      if (input.tipoCampana) {
        const campanaCodigo = input.tipoCampana
        const campanaSlug = campanaCodigo === 'lo_mismo' ? 'lo-mismo' : 'reactivacion'
        const modalidad = campanaCodigo === 'lo_mismo' ? 'drawer_habitual' : 'descuento_banner'
        const dto = campanaCodigo === 'reactivacion' ? (input.descuentoPorcentaje ?? 10) : 0
        const expiraHoras = input.expiraHoras ?? (dto >= 20 ? 48 : null)
        const expiraAt = expiraHoras ? new Date(Date.now() + expiraHoras * 3600 * 1000) : null
        const expiraAtMs = expiraAt ? expiraAt.getTime() : null

        const campanaMaestra = await asegurarCampanaMaestra(db, restauranteId, campanaCodigo)

        // Buscar último pedido del cliente para derivar carrito habitual
        const [ultimoPedido] = await db.select({
          id: PedidoUnificadoTable.id,
        }).from(PedidoUnificadoTable).where(and(
          eq(PedidoUnificadoTable.restauranteId, restauranteId),
          eq(PedidoUnificadoTable.clienteId, input.clienteId),
          ne(PedidoUnificadoTable.estado, 'cancelled'),
        )).orderBy(desc(PedidoUnificadoTable.id)).limit(1)

        let rep: string | undefined = undefined
        if (ultimoPedido) {
          try {
            const itemsDb = await db.select({
              productoId: ItemPedidoUnificadoTable.productoId,
              cantidad: ItemPedidoUnificadoTable.cantidad,
            }).from(ItemPedidoUnificadoTable).where(eq(ItemPedidoUnificadoTable.pedidoId, ultimoPedido.id))

            const specs = itemsDb
              .filter((it: any) => it && it.productoId != null)
              .map((it: any) => `${it.productoId}x${it.cantidad || 1}`)
            if (specs.length > 0) rep = specs.join('-')
          } catch (e) {
            console.warn('Error derivando rep de último pedido:', e)
          }
        }

        const tokenCifrado = cifrarGrowthPayload({
          rId: restauranteId,
          cId: input.clienteId,
          campana: campanaCodigo,
          modalidad,
          rep,
          dto,
          exp: expiraAtMs,
        })

        const [existente] = await db.select().from(MarketingEnlaceTable).where(and(
          eq(MarketingEnlaceTable.restauranteId, restauranteId),
          eq(MarketingEnlaceTable.idempotenciaClave, input.idempotenciaClave),
        )).limit(1)

        if (existente) {
          return c.json({
            success: true,
            data: {
              enlace: existente,
              token: tokenCifrado,
              idempotente: true,
              campanaSlug,
              campanaCodigo,
              modalidad,
              dto,
              textoSugerido: existente.textoSugerido || '',
              destino: { tipo: modalidad === 'drawer_habitual' ? 'carrito' : 'tienda', carritoRep: rep },
            }
          }, 200)
        }

        const [cliente] = await db.select({ nombre: ClienteTable.nombre }).from(ClienteTable).where(and(
          eq(ClienteTable.restauranteId, restauranteId),
          eq(ClienteTable.id, input.clienteId),
        )).limit(1)

        if (!cliente) {
          return c.json({ success: false, code: 'CLIENTE_NO_ENCONTRADO', message: 'Cliente no encontrado' }, 404)
        }

        const [rest] = await db.select({ nombre: RestauranteTable.nombre, username: RestauranteTable.username }).from(RestauranteTable).where(
          eq(RestauranteTable.id, restauranteId)
        ).limit(1)

        const primerNombre = cliente.nombre ? cliente.nombre.split(' ')[0] : 'Hola'
        const nombreRestaurante = rest?.nombre || 'nuestro local'
        let textoSugerido = ''
        if (campanaCodigo === 'lo_mismo') {
          textoSugerido = `¡Hola ${primerNombre}! Te dejamos listo tu pedido de siempre en ${nombreRestaurante} para pedir en un toque: `
        } else if (dto >= 20) {
          textoSugerido = `¡Hola ${primerNombre}! Te extrañamos en ${nombreRestaurante}. Tenés un 20% OFF exclusivo por 48 horas en tu próximo pedido: `
        } else {
          textoSugerido = `¡Hola ${primerNombre}! Te extrañamos en ${nombreRestaurante}. Te dejamos un ${dto}% OFF exclusivo para tu próximo pedido: `
        }

        const tokenHash = hashTokenMarketing(tokenCifrado)
        const [insertRes] = await db.insert(MarketingEnlaceTable).values({
          restauranteId,
          campanaId: campanaMaestra?.id ?? null,
          clienteId: input.clienteId,
          recetaCodigo: campanaCodigo,
          tokenHash,
          idempotenciaClave: input.idempotenciaClave,
          destinoTipo: modalidad === 'drawer_habitual' ? 'carrito' : 'tienda',
          carritoRep: rep || null,
          codigoDescuentoId: null,
          textoSugerido,
          expiraAt,
          activo: true,
        })

        const enlacePersistido = {
          id: Number((insertRes as any)?.insertId || 0),
          restauranteId,
          campanaId: campanaMaestra?.id ?? null,
          clienteId: input.clienteId,
          recetaCodigo: campanaCodigo,
          tokenHash,
          idempotenciaClave: input.idempotenciaClave,
          destinoTipo: modalidad === 'drawer_habitual' ? 'carrito' : 'tienda',
          productoId: null,
          carritoRep: rep || null,
          codigoDescuentoId: null,
          textoSugerido,
          expiraAt,
          activo: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        }

        await registrarContactoManual(db, restauranteId, input.clienteId).catch(() => {})

        return c.json({
          success: true,
          data: {
            enlace: enlacePersistido,
            token: tokenCifrado,
            idempotente: false,
            campanaSlug,
            campanaCodigo,
            modalidad,
            dto,
            textoSugerido,
            destino: { tipo: modalidad === 'drawer_habitual' ? 'carrito' : 'tienda', carritoRep: rep },
          }
        }, 201)
      }

      const resultado = await prepararEnlaceMarketing(repositorio, restauranteId, {
        ...input,
        incentivoConfirmado: input.incentivoConfirmado ?? true,
      })
      const esHabitual = resultado.recomendacion.receta.codigo === 'segunda_compra' || resultado.recomendacion.receta.codigo === 'volver_a_tiempo' || resultado.recomendacion.receta.codigo === 'mantener_ritmo' || resultado.recomendacion.receta.codigo === 'beneficio_vip'
      const campanaCodigo = esHabitual ? 'lo_mismo' : 'reactivacion'
      const campanaSlug = esHabitual ? 'lo-mismo' : 'reactivacion'
      const modalidad = esHabitual ? 'drawer_habitual' : 'descuento_banner'
      const dto = resultado.recomendacion.incentivoSeleccionado?.descuentoPorcentaje || 0
      const expiraAtMs = resultado.enlace.expiraAt ? new Date(resultado.enlace.expiraAt).getTime() : null

      const tokenCifrado = cifrarGrowthPayload({
        rId: restauranteId,
        cId: input.clienteId,
        campana: campanaCodigo,
        modalidad,
        rep: resultado.recomendacion.destino.tipo === 'carrito' ? resultado.recomendacion.destino.carritoRep : undefined,
        dto,
        exp: expiraAtMs,
      })

      return c.json({ success: true, data: {
        enlace: resultado.enlace,
        token: tokenCifrado,
        tokenLegacy: resultado.token || undefined,
        idempotente: resultado.idempotente,
        receta: resultado.recomendacion.receta,
        destino: resultado.recomendacion.destino,
        textoSugerido: resultado.recomendacion.textoSugerido,
        campanaSlug,
        campanaCodigo,
        modalidad,
        dto,
      } }, resultado.idempotente ? 200 : 201)
    } catch (error) {
      if (error instanceof ErrorPrepararEnlaceMarketing) {
        const status = error.codigo === 'CLIENTE_NO_ENCONTRADO' || error.codigo === 'CAMPANA_NO_ENCONTRADA' || error.codigo === 'CUPON_NO_ENCONTRADO' ? 404 : 400
        return c.json({ success: false, code: error.codigo, message: error.message }, status)
      }
      console.error('Error preparando enlace de marketing:', error)
      return c.json({ success: false, message: (error as any)?.message || 'No se pudo preparar el enlace' }, 500)
    }
  })
  return route
}

type CanalContactoMarketing = 'copiado' | 'wa_me'
type EstadoContactoMarketing = 'preparado' | 'abierto'

export interface EnlaceParaContactoMarketing {
  id: number
  restauranteId: number
  clienteId: number | null
  tokenHash: string
  textoSugerido: string | null
  telefono: string | null
  marketingOptOut: boolean
  username: string
  /** Dominio propio del local; `null` = el link vive en my.piru.app/<username>. */
  dominioTienda: string | null
  /** Base ya aprobada en las plantillas de Meta del local; `null` = plantillas genéricas. */
  dominioPlantillas: string | null
  activo: boolean
  expiraAt: Date | null
}

export interface ContactoMarketingPersistido {
  id: number
  enlaceId: number
  canal: CanalContactoMarketing
  estado: EstadoContactoMarketing
  idempotenciaClave: string
}

export interface RepositorioContactosMarketing {
  buscarEnlace(restauranteId: number, enlaceId: number): Promise<EnlaceParaContactoMarketing | null>
  buscarContactoPorIdempotencia(restauranteId: number, clave: string): Promise<ContactoMarketingPersistido | null>
  cargarToques(restauranteId: number, clienteId: number, desde: Date): Promise<{ createdAt: Date }[]>
  sacarClienteDeControl(restauranteId: number, clienteId: number): Promise<void>
  crearContacto(input: {
    restauranteId: number
    enlaceId: number
    clienteId: number
    canal: CanalContactoMarketing
    estado: EstadoContactoMarketing
    idempotenciaClave: string
  }): Promise<ContactoMarketingPersistido>
}

const contactoSchema = z.object({
  token: z.string().trim().min(20).max(500),
  idempotenciaClave: idempotenciaSchema,
}).strict()

function telefonoWaMe(telefono: string | null): string | null {
  const normalizado = (telefono ?? '').replace(/\D/g, '')
  // wa.me requiere formato internacional E.164 sin el signo +. Nunca se
  // devuelve el teléfono al admin: sólo se incorpora en la URL de apertura.
  return /^\d{8,15}$/.test(normalizado) ? normalizado : null
}

function urlWaMe(telefono: string, texto: string): string {
  return `https://api.whatsapp.com/send?phone=${telefono}&text=${encodeURIComponent(texto)}`
}

/**
 * Copiar y abrir WhatsApp son facilitaciones humanas, nunca entregas: no
 * llaman al wallet ni reportan un mensaje enviado. La clave de idempotencia
 * hace que reintentos no inflen los contactos ni la presión comercial.
 */
export function crearMarketingContactosRoute(
  repositorio: RepositorioContactosMarketing,
  middlewares: MiddlewareHandler[] = [],
  ahora: () => Date = () => new Date(),
) {
  const route = new Hono()

  const registrar = (canal: CanalContactoMarketing, estado: EstadoContactoMarketing) => async (c: any) => {
    const restauranteId = c.user.id as number
    const enlaceId = Number(c.req.param('id'))
    const input = c.req.valid('json') as z.infer<typeof contactoSchema>
    const enlace = await repositorio.buscarEnlace(restauranteId, enlaceId)
    if (!enlace || !enlace.activo || (enlace.expiraAt != null && enlace.expiraAt <= ahora()) || enlace.clienteId == null) {
      return c.json({ success: false, message: 'Enlace no disponible para contacto' }, 404)
    }

    const esTokenCifradoValido = input.token.startsWith('v1.') && (() => {
      const payload = descifrarGrowthPayload(input.token)
      return payload !== null && payload.rId === restauranteId && payload.cId === enlace.clienteId
    })()

    if (!esTokenCifradoValido && !coincideTokenMarketingSeguro(input.token, enlace.tokenHash)) {
      return c.json({ success: false, message: 'Enlace no disponible para contacto' }, 404)
    }

    const campanaSlug = (enlace.recetaCodigo === 'segunda_compra' || enlace.recetaCodigo === 'volver_a_tiempo') ? 'lo-mismo' : 'reactivacion'

    const existente = await repositorio.buscarContactoPorIdempotencia(restauranteId, input.idempotenciaClave)
    if (existente) {
      if (existente.enlaceId !== enlace.id || existente.canal !== canal) {
        return c.json({ success: false, message: 'La clave de idempotencia ya pertenece a otra acción' }, 409)
      }
      const url = urlEnlaceReceta(anclajePublicoDe(enlace), input.token, campanaSlug)
      const telefono = canal === 'wa_me' ? telefonoWaMe(enlace.telefono) : null
      if (canal === 'wa_me' && !telefono) return c.json({ success: false, code: 'telefono_invalido', message: 'El cliente no tiene un teléfono válido para WhatsApp' }, 422)
      return c.json({ success: true, data: {
        contacto: existente,
        url,
        waMeUrl: telefono ? urlWaMe(telefono, `${enlace.textoSugerido ?? ''}\n\n${url}`.trim()) : undefined,
        entregado: false,
        idempotente: true,
      } })
    }

    const instante = ahora()
    if (canal !== 'copiado') {
      const desde = new Date(instante.getTime() - VENTANA_TOPE_DIAS * 24 * 60 * 60 * 1000)
      const proteccion = chequearProteccionMarketing({
        optOut: enlace.marketingOptOut,
        toques: await repositorio.cargarToques(restauranteId, enlace.clienteId, desde),
        ahora: instante.getTime(),
      })
      if (!proteccion.permitido) return c.json({ success: false, code: proteccion.motivo, message: proteccion.mensaje }, 409)

      const toques = await repositorio.cargarToques(restauranteId, enlace.clienteId, new Date(0))
      const ultimoToque = toques.reduce<Date | null>((ultimo, toque) => !ultimo || toque.createdAt > ultimo ? toque.createdAt : ultimo, null)
      if (ultimoToque && instante.getTime() - ultimoToque.getTime() < COOLDOWN_HORAS * 60 * 60 * 1000) {
        return c.json({ success: false, code: 'cooldown', message: `Esperá ${COOLDOWN_HORAS} hs antes de volver a contactar a este cliente` }, 409)
      }
    }

    const telefono = canal === 'wa_me' ? telefonoWaMe(enlace.telefono) : null
    if (canal === 'wa_me' && !telefono) return c.json({ success: false, code: 'telefono_invalido', message: 'El cliente no tiene un teléfono válido para WhatsApp' }, 422)

    // La preparación ya hace esta reclasificación, pero repetirla aquí protege
    // enlaces legacy y mantiene la invariancia antes de toda facilitación.
    await repositorio.sacarClienteDeControl(restauranteId, enlace.clienteId)
    let contacto: ContactoMarketingPersistido
    try {
      contacto = await repositorio.crearContacto({ restauranteId, enlaceId: enlace.id, clienteId: enlace.clienteId, canal, estado, idempotenciaClave: input.idempotenciaClave })
    } catch (error: any) {
      // La unicidad DB es la última barrera ante doble click concurrente. Si
      // otra request ganó la carrera, devolvemos su mismo resultado y no
      // transformamos un reintento seguro en un error 500.
      if (error?.code !== 'ER_DUP_ENTRY') throw error
      const creadoEnParalelo = await repositorio.buscarContactoPorIdempotencia(restauranteId, input.idempotenciaClave)
      if (!creadoEnParalelo || creadoEnParalelo.enlaceId !== enlace.id || creadoEnParalelo.canal !== canal) throw error
      const url = urlEnlaceReceta(anclajePublicoDe(enlace), input.token, campanaSlug)
      const texto = `${enlace.textoSugerido ?? ''}\n\n${url}`.trim()
      return c.json({ success: true, data: { contacto: creadoEnParalelo, url, waMeUrl: telefono ? urlWaMe(telefono, texto) : undefined, entregado: false, idempotente: true } })
    }
    const url = urlEnlaceReceta(anclajePublicoDe(enlace), input.token, campanaSlug)
    const texto = `${enlace.textoSugerido ?? ''}\n\n${url}`.trim()
    return c.json({ success: true, data: {
      contacto,
      url,
      waMeUrl: telefono ? urlWaMe(telefono, texto) : undefined,
      // `abierto` es intención de abrir el composer; nunca se comunica como entrega.
      entregado: false,
      idempotente: false,
    } }, 201)
  }

  route.post('/enlaces/:id/copiar', ...middlewares, zValidator('param', idParamSchema), zValidator('json', contactoSchema), registrar('copiado', 'preparado'))
  route.post('/enlaces/:id/wa-me', ...middlewares, zValidator('param', idParamSchema), zValidator('json', contactoSchema), registrar('wa_me', 'abierto'))
  return route
}

function crearRepositorioContactosDrizzle(): RepositorioContactosMarketing {
  const db = drizzle(pool)
  return {
    async buscarEnlace(restauranteId, enlaceId) {
      const [enlace] = await db.select({
        id: MarketingEnlaceTable.id, restauranteId: MarketingEnlaceTable.restauranteId,
        clienteId: MarketingEnlaceTable.clienteId, tokenHash: MarketingEnlaceTable.tokenHash,
        textoSugerido: MarketingEnlaceTable.textoSugerido, activo: MarketingEnlaceTable.activo,
        expiraAt: MarketingEnlaceTable.expiraAt, telefono: ClienteTable.telefono,
        marketingOptOut: ClienteTable.marketingOptOut, username: RestauranteTable.username,
        dominioTienda: RestauranteTable.dominioTienda, dominioPlantillas: RestauranteTable.dominioPlantillas,
      }).from(MarketingEnlaceTable)
        .innerJoin(RestauranteTable, eq(RestauranteTable.id, MarketingEnlaceTable.restauranteId))
        .leftJoin(ClienteTable, and(eq(ClienteTable.id, MarketingEnlaceTable.clienteId), eq(ClienteTable.restauranteId, MarketingEnlaceTable.restauranteId)))
        .where(and(eq(MarketingEnlaceTable.restauranteId, restauranteId), eq(MarketingEnlaceTable.id, enlaceId))).limit(1)
      return enlace ?? null
    },
    async buscarContactoPorIdempotencia(restauranteId, clave) {
      const [contacto] = await db.select({ id: MarketingContactoTable.id, enlaceId: MarketingContactoTable.enlaceId, canal: MarketingContactoTable.canal, estado: MarketingContactoTable.estado, idempotenciaClave: MarketingContactoTable.idempotenciaClave })
        .from(MarketingContactoTable).where(and(eq(MarketingContactoTable.restauranteId, restauranteId), eq(MarketingContactoTable.idempotenciaClave, clave))).limit(1)
      return contacto as ContactoMarketingPersistido | null
    },
    async cargarToques(restauranteId, clienteId, desde) {
      const [recuperos, contactos] = await Promise.all([
        db.select({ createdAt: RecuperoClienteTable.createdAt }).from(RecuperoClienteTable).where(and(eq(RecuperoClienteTable.restauranteId, restauranteId), eq(RecuperoClienteTable.clienteId, clienteId), gte(RecuperoClienteTable.createdAt, desde))),
        db.select({ createdAt: MarketingContactoTable.createdAt }).from(MarketingContactoTable).where(and(eq(MarketingContactoTable.restauranteId, restauranteId), eq(MarketingContactoTable.clienteId, clienteId), gte(MarketingContactoTable.createdAt, desde), inArray(MarketingContactoTable.estado, ['abierto', 'reservado', 'enviado']))),
      ])
      return [...recuperos, ...contactos].map((toque) => ({ createdAt: new Date(toque.createdAt) }))
    },
    sacarClienteDeControl: (restauranteId, clienteId) => registrarContactoManual(db, restauranteId, clienteId),
    async crearContacto(input) {
      const resultado = await db.insert(MarketingContactoTable).values(input)
      return { id: Number(resultado[0].insertId), enlaceId: input.enlaceId, canal: input.canal, estado: input.estado, idempotenciaClave: input.idempotenciaClave }
    },
  }
}

const enviarWhatsappSchema = contactoSchema

type EstadoEnvioWhatsapp = 'reservado' | 'enviado' | 'revertido' | 'fallido'

export interface EnlaceParaEnvioWhatsapp extends EnlaceParaContactoMarketing {
  clienteNombre: string
  restauranteNombre: string
  creds: WaCredentials | undefined
  usaCredencialesPlataforma: boolean
}

export interface ContactoEnvioWhatsapp {
  id: number
  enlaceId: number
  canal: 'piru_whatsapp'
  estado: EstadoEnvioWhatsapp
  idempotenciaClave: string
  proveedorMessageId?: string | null
}

export interface RepositorioEnvioWhatsappMarketing {
  buscarEnlace(restauranteId: number, enlaceId: number): Promise<EnlaceParaEnvioWhatsapp | null>
  buscarContactoPorIdempotencia(restauranteId: number, clave: string): Promise<ContactoEnvioWhatsapp | null>
  cargarToques(restauranteId: number, clienteId: number, desde: Date): Promise<{ createdAt: Date }[]>
  sacarClienteDeControl(restauranteId: number, clienteId: number): Promise<void>
  crearContacto(input: { restauranteId: number; enlaceId: number; clienteId: number; canal: 'piru_whatsapp'; estado: 'reservado'; idempotenciaClave: string }): Promise<ContactoEnvioWhatsapp>
  actualizarContacto(restauranteId: number, contactoId: number, input: { estado: EstadoEnvioWhatsapp; proveedor?: string | null; proveedorMessageId?: string | null; costoMensajes?: string; enviadoAt?: Date | null }): Promise<void>
}

export interface DependenciasEnvioWhatsappMarketing {
  repositorio: RepositorioEnvioWhatsappMarketing
  walletDb: unknown
  reservar: typeof reservarCreditoMarketing
  confirmar: typeof confirmarReservaCreditoMarketing
  compensar: typeof compensarReservaCreditoMarketing
  enviar: (input: { phone: string; customerName: string; restaurantName: string; texto: string; pathBoton: string; creds: WaCredentials | undefined }) => Promise<{ success: boolean; id?: string; error?: unknown }>
  ahora: () => Date
}

function operacionContactoMarketing(contactoId: number): string {
  return `marketing-contacto:${contactoId}`
}

/**
 * Envía una única receta mediante Piru. El contacto durable se crea antes de
 * reservar: eso serializa doble-clicks por la clave de idempotencia. Un timeout
 * se revierte y no se reintenta contra el proveedor con la misma clave, porque
 * el resultado remoto es ambiguo y duplicar un marketing sería peor.
 */
export function crearMarketingEnvioWhatsappRoute(
  dependencias: DependenciasEnvioWhatsappMarketing,
  middlewares: MiddlewareHandler[] = [],
) {
  const route = new Hono()
  route.post('/enlaces/:id/enviar-whatsapp', ...middlewares, zValidator('param', idParamSchema), zValidator('json', enviarWhatsappSchema), async (c: any) => {
    const restauranteId = c.user.id as number
    const enlaceId = Number(c.req.param('id'))
    const input = c.req.valid('json') as z.infer<typeof enviarWhatsappSchema>
    const enlace = await dependencias.repositorio.buscarEnlace(restauranteId, enlaceId)
    const noDisponible = !enlace || !enlace.activo || enlace.clienteId == null || (enlace.expiraAt != null && enlace.expiraAt <= dependencias.ahora())
    const esTokenCifradoValido = input.token.startsWith('v1.') && (() => {
      const payload = descifrarGrowthPayload(input.token)
      return payload !== null && payload.rId === restauranteId && payload.cId === enlace?.clienteId
    })()

    if (noDisponible || (!esTokenCifradoValido && !coincideTokenMarketingSeguro(input.token, enlace!.tokenHash))) {
      return c.json({ success: false, message: 'Enlace no disponible para contacto' }, 404)
    }

    const existente = await dependencias.repositorio.buscarContactoPorIdempotencia(restauranteId, input.idempotenciaClave)
    if (existente) {
      if (existente.enlaceId !== enlace.id || existente.canal !== 'piru_whatsapp') return c.json({ success: false, message: 'La clave de idempotencia ya pertenece a otra acción' }, 409)
      if (existente.estado === 'enviado') {
        // Si el proceso cayó después de la aceptación del proveedor pero antes
        // de confirmar el ledger, este reintento sólo termina la confirmación;
        // jamás vuelve a llamar a WhatsApp.
        await dependencias.confirmar(dependencias.walletDb as any, restauranteId, operacionContactoMarketing(existente.id))
        return c.json({ success: true, data: { contacto: existente, entregado: true, idempotente: true } })
      }
      // Nunca reintentamos un proveedor después de un timeout/reversión ni en
      // paralelo a un envío reservado: evita duplicar un mensaje de marketing.
      return c.json({ success: false, code: existente.estado === 'reservado' ? 'envio_en_proceso' : 'envio_no_reintentable', message: 'Esta acción ya fue procesada; prepará un enlace nuevo para volver a enviar.' }, 409)
    }

    const instante = dependencias.ahora()
    const desdeVentana = new Date(instante.getTime() - VENTANA_TOPE_DIAS * 24 * 60 * 60 * 1000)
    const toquesVentana = await dependencias.repositorio.cargarToques(restauranteId, enlace.clienteId!, desdeVentana)
    const proteccion = chequearProteccionMarketing({ optOut: enlace.marketingOptOut, toques: toquesVentana, ahora: instante.getTime() })
    if (!proteccion.permitido) return c.json({ success: false, code: proteccion.motivo, message: proteccion.mensaje }, 409)
    const toques = await dependencias.repositorio.cargarToques(restauranteId, enlace.clienteId!, new Date(0))
    const ultimo = toques.reduce<Date | null>((actual, toque) => !actual || toque.createdAt > actual ? toque.createdAt : actual, null)
    if (ultimo && instante.getTime() - ultimo.getTime() < COOLDOWN_HORAS * 60 * 60 * 1000) {
      return c.json({ success: false, code: 'cooldown', message: `Esperá ${COOLDOWN_HORAS} hs antes de volver a contactar a este cliente` }, 409)
    }
    const telefono = telefonoWaMe(enlace.telefono)
    if (!telefono) return c.json({ success: false, code: 'telefono_invalido', message: 'El cliente no tiene un teléfono válido para WhatsApp' }, 422)
    if (!enlace.creds && !enlace.usaCredencialesPlataforma) return c.json({ success: false, code: 'credenciales_whatsapp_incompletas', message: 'Conectá las credenciales de WhatsApp antes de enviar con Piru.' }, 422)

    await dependencias.repositorio.sacarClienteDeControl(restauranteId, enlace.clienteId!)
    let contacto: ContactoEnvioWhatsapp
    try {
      contacto = await dependencias.repositorio.crearContacto({ restauranteId, enlaceId: enlace.id, clienteId: enlace.clienteId!, canal: 'piru_whatsapp', estado: 'reservado', idempotenciaClave: input.idempotenciaClave })
    } catch (error: any) {
      if (error?.code !== 'ER_DUP_ENTRY') throw error
      const paralelo = await dependencias.repositorio.buscarContactoPorIdempotencia(restauranteId, input.idempotenciaClave)
      if (!paralelo || paralelo.enlaceId !== enlace.id || paralelo.canal !== 'piru_whatsapp') throw error
      return c.json({ success: false, code: 'envio_en_proceso', message: 'El envío ya está siendo procesado.' }, 409)
    }

    const operacionId = operacionContactoMarketing(contacto.id)
    const reserva = await dependencias.reservar(dependencias.walletDb as any, restauranteId, operacionId)
    if (reserva.estado === 'sin_saldo') {
      await dependencias.repositorio.actualizarContacto(restauranteId, contacto.id, { estado: 'fallido' })
      return c.json({ success: false, code: 'saldo_insuficiente', message: 'No tenés saldo de mensajes marketing para enviar esta receta.' }, 409)
    }
    if (reserva.estado === 'compensada') {
      await dependencias.repositorio.actualizarContacto(restauranteId, contacto.id, { estado: 'revertido' })
      return c.json({ success: false, code: 'envio_no_reintentable', message: 'La acción ya fue revertida.' }, 409)
    }

    const campanaSlug = (enlace.recetaCodigo === 'segunda_compra' || enlace.recetaCodigo === 'volver_a_tiempo') ? 'lo-mismo' : 'reactivacion'
    // El botón de `crecimiento_receta_v1` trae la base embebida: va el path, no la URL pública.
    const pathBoton = pathBotonPlantilla(enlace, input.token, campanaSlug)
    const envio = await dependencias.enviar({ phone: telefono, customerName: enlace.clienteNombre, restaurantName: enlace.restauranteNombre, texto: enlace.textoSugerido ?? '', pathBoton, creds: enlace.creds })
    if (!envio.success || !envio.id) {
      await dependencias.compensar(dependencias.walletDb as any, restauranteId, operacionId)
      await dependencias.repositorio.actualizarContacto(restauranteId, contacto.id, { estado: 'revertido' })
      return c.json({ success: false, code: 'envio_fallido', message: 'No se pudo enviar el mensaje por WhatsApp.' }, 502)
    }

    // Primero se deja evidencia de que el proveedor aceptó el mensaje. Si el
    // proceso cae antes de confirmar el ledger, el retry no reenvía el mensaje.
    await dependencias.repositorio.actualizarContacto(restauranteId, contacto.id, { estado: 'enviado', proveedor: 'whatsapp_cloud_api', proveedorMessageId: envio.id, costoMensajes: '1.00', enviadoAt: instante })
    await dependencias.confirmar(dependencias.walletDb as any, restauranteId, operacionId)
    return c.json({ success: true, data: { contacto: { ...contacto, estado: 'enviado', proveedorMessageId: envio.id }, entregado: true, idempotente: false } }, 201)
  })
  return route
}

function crearRepositorioEnvioWhatsappDrizzle(): RepositorioEnvioWhatsappMarketing {
  const db = drizzle(pool)
  return {
    async buscarEnlace(restauranteId, enlaceId) {
      const [enlace] = await db.select({
        id: MarketingEnlaceTable.id, restauranteId: MarketingEnlaceTable.restauranteId, clienteId: MarketingEnlaceTable.clienteId,
        recetaCodigo: MarketingEnlaceTable.recetaCodigo,
        tokenHash: MarketingEnlaceTable.tokenHash, textoSugerido: MarketingEnlaceTable.textoSugerido, activo: MarketingEnlaceTable.activo,
        expiraAt: MarketingEnlaceTable.expiraAt, telefono: ClienteTable.telefono, marketingOptOut: ClienteTable.marketingOptOut,
        clienteNombre: ClienteTable.nombre, username: RestauranteTable.username, restauranteNombre: RestauranteTable.nombre,
        dominioTienda: RestauranteTable.dominioTienda, dominioPlantillas: RestauranteTable.dominioPlantillas,
        whatsappPhoneId: RestauranteTable.whatsappPhoneId, whatsappAccessToken: RestauranteTable.whatsappAccessToken,
      }).from(MarketingEnlaceTable).innerJoin(RestauranteTable, eq(RestauranteTable.id, MarketingEnlaceTable.restauranteId))
        .leftJoin(ClienteTable, and(eq(ClienteTable.id, MarketingEnlaceTable.clienteId), eq(ClienteTable.restauranteId, MarketingEnlaceTable.restauranteId)))
        .where(and(eq(MarketingEnlaceTable.restauranteId, restauranteId), eq(MarketingEnlaceTable.id, enlaceId))).limit(1)
      if (!enlace || !enlace.clienteNombre) return null
      return { ...enlace, creds: resolverCredsRestaurante(enlace), usaCredencialesPlataforma: Boolean(process.env.WHATSAPP_PHONE_ID && process.env.WHATSAPP_API_TOKEN) }
    },
    async buscarContactoPorIdempotencia(restauranteId, clave) {
      const [contacto] = await db.select({ id: MarketingContactoTable.id, enlaceId: MarketingContactoTable.enlaceId, canal: MarketingContactoTable.canal, estado: MarketingContactoTable.estado, idempotenciaClave: MarketingContactoTable.idempotenciaClave, proveedorMessageId: MarketingContactoTable.proveedorMessageId })
        .from(MarketingContactoTable).where(and(eq(MarketingContactoTable.restauranteId, restauranteId), eq(MarketingContactoTable.idempotenciaClave, clave))).limit(1)
      return contacto as ContactoEnvioWhatsapp | null
    },
    cargarToques: crearRepositorioContactosDrizzle().cargarToques,
    sacarClienteDeControl: (restauranteId, clienteId) => registrarContactoManual(db, restauranteId, clienteId),
    async crearContacto(input) {
      const resultado = await db.insert(MarketingContactoTable).values(input)
      return { id: Number(resultado[0].insertId), enlaceId: input.enlaceId, canal: input.canal, estado: input.estado, idempotenciaClave: input.idempotenciaClave }
    },
    async actualizarContacto(restauranteId, contactoId, input) {
      await db.update(MarketingContactoTable).set(input).where(and(eq(MarketingContactoTable.restauranteId, restauranteId), eq(MarketingContactoTable.id, contactoId)))
    },
  }
}

export interface RepositorioOportunidadesMarketing {
  cargarDatos(restauranteId: number): Promise<DatosOportunidadesMarketing>
  cargarEnlaces(restauranteId: number): Promise<EnlaceOportunidadInput[]>
}

function crearRepositorioOportunidadesDrizzle(): RepositorioOportunidadesMarketing {
  const db = drizzle(pool)
  return {
    async cargarDatos(restauranteId) {
      // Cada carga es por restaurante, no por cliente: RFM depende de toda la
      // distribución del local y esta forma evita el patrón N+1.
      const [clientes, pedidos, items, productos, recuperos, contactos] = await Promise.all([
        db.select({ id: ClienteTable.id, nombre: ClienteTable.nombre, marketingOptOut: ClienteTable.marketingOptOut })
          .from(ClienteTable).where(eq(ClienteTable.restauranteId, restauranteId)),
        db.select({ id: PedidoUnificadoTable.id, clienteId: PedidoUnificadoTable.clienteId, total: PedidoUnificadoTable.total, createdAt: PedidoUnificadoTable.createdAt })
          .from(PedidoUnificadoTable).where(and(eq(PedidoUnificadoTable.restauranteId, restauranteId), ne(PedidoUnificadoTable.estado, 'cancelled'))),
        db.select({ pedidoId: ItemPedidoUnificadoTable.pedidoId, productoId: ItemPedidoUnificadoTable.productoId, cantidad: ItemPedidoUnificadoTable.cantidad })
          .from(ItemPedidoUnificadoTable).innerJoin(PedidoUnificadoTable, eq(ItemPedidoUnificadoTable.pedidoId, PedidoUnificadoTable.id))
          .where(and(eq(PedidoUnificadoTable.restauranteId, restauranteId), ne(PedidoUnificadoTable.estado, 'cancelled'))),
        db.select({ id: ProductoTable.id, nombre: ProductoTable.nombre }).from(ProductoTable).where(eq(ProductoTable.restauranteId, restauranteId)),
        db.select({ clienteId: RecuperoClienteTable.clienteId, createdAt: RecuperoClienteTable.createdAt }).from(RecuperoClienteTable)
          .where(eq(RecuperoClienteTable.restauranteId, restauranteId)),
        db.select({ clienteId: MarketingContactoTable.clienteId, createdAt: MarketingContactoTable.createdAt }).from(MarketingContactoTable)
          .where(and(eq(MarketingContactoTable.restauranteId, restauranteId), inArray(MarketingContactoTable.estado, ['preparado', 'abierto', 'reservado', 'enviado']))),
      ])
      return { clientes, pedidos, items, productos, recuperos, contactos }
    },
    async cargarEnlaces(restauranteId) {
      return db.select({
        id: MarketingEnlaceTable.id, clienteId: MarketingEnlaceTable.clienteId, recetaCodigo: MarketingEnlaceTable.recetaCodigo,
        destinoTipo: MarketingEnlaceTable.destinoTipo, productoId: MarketingEnlaceTable.productoId,
        carritoRep: MarketingEnlaceTable.carritoRep, codigoDescuentoId: MarketingEnlaceTable.codigoDescuentoId,
        activo: MarketingEnlaceTable.activo, expiraAt: MarketingEnlaceTable.expiraAt, createdAt: MarketingEnlaceTable.createdAt,
      }).from(MarketingEnlaceTable).where(eq(MarketingEnlaceTable.restauranteId, restauranteId)) as Promise<EnlaceOportunidadInput[]>
    },
  }
}

const oportunidadesQuerySchema = z.object({
  segmento: z.enum(['nuevo', 'activo', 'vip', 'en_riesgo', 'dormido', 'perdido']).optional(),
  receta: z.enum(recetaCodigos).optional(),
})

export function crearMarketingOportunidadesRoute(
  repositorio: RepositorioOportunidadesMarketing,
  middlewares: MiddlewareHandler[] = [],
  ahora: () => Date = () => new Date(),
) {
  const route = new Hono()

  const resolver = async (restauranteId: number) => {
    const [datos, enlaces] = await Promise.all([repositorio.cargarDatos(restauranteId), repositorio.cargarEnlaces(restauranteId)])
    return resolverOportunidadesMarketing(datos, enlaces, ahora())
  }
  route.get('/oportunidades', ...middlewares, zValidator('query', oportunidadesQuerySchema), async (c: any) => {
    const oportunidades = filtrarOportunidadesMarketing(await resolver(c.user.id), c.req.valid('query'))
    return c.json({ success: true, data: { oportunidades, total: oportunidades.length } })
  })
  route.get('/clientes/:clienteId/recomendacion', ...middlewares, zValidator('param', z.object({ clienteId: z.coerce.number().int().positive() })), async (c: any) => {
    const clienteId = c.req.valid('param').clienteId
    const recomendacion = (await resolver(c.user.id)).find((oportunidad) => oportunidad.cliente.id === clienteId)
    return recomendacion
      ? c.json({ success: true, data: recomendacion })
      : c.json({ success: false, message: 'Cliente no encontrado' }, 404)
  })
  return route
}

const resultadosQuerySchema = z.object({
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  campaniaId: z.coerce.number().int().positive().optional(),
  sucursalId: z.coerce.number().int().positive().optional(),
  fuente: z.enum(['organico']).optional(),
}).refine((filtros) => !filtros.from || !filtros.to || filtros.from <= filtros.to, { message: 'from debe ser anterior a to' })

export interface RepositorioResultadosMarketing {
  cargar(restauranteId: number): Promise<Omit<DatosResultadosMarketing, 'oportunidades'>>
  cargarOportunidades(restauranteId: number): Promise<OportunidadResultadoMarketing[]>
}
type OportunidadResultadoMarketing = { segmento: string; recetaCodigo: string }

function crearRepositorioResultadosDrizzle(): RepositorioResultadosMarketing {
  const db = drizzle(pool)
  const oportunidades = crearRepositorioOportunidadesDrizzle()
  return {
    async cargar(restauranteId) {
      const [pedidos, campanas, atribuciones, sesiones, eventos, contactos, enlaces, itemsPedido] = await Promise.all([
        db.select({ id: PedidoUnificadoTable.id, clienteId: PedidoUnificadoTable.clienteId, sucursalId: PedidoUnificadoTable.sucursalId, total: PedidoUnificadoTable.total, montoDescuento: PedidoUnificadoTable.montoDescuento, marketingCampanaId: PedidoUnificadoTable.marketingCampanaId, createdAt: PedidoUnificadoTable.createdAt, pagado: PedidoUnificadoTable.pagado }).from(PedidoUnificadoTable).where(eq(PedidoUnificadoTable.restauranteId, restauranteId)),
        db.select({ id: MarketingCampanaTable.id, nombre: MarketingCampanaTable.nombre, slug: MarketingCampanaTable.slug, tipo: MarketingCampanaTable.tipo, productoId: MarketingCampanaTable.productoId, visitas: MarketingCampanaTable.visitas, inversionManual: MarketingCampanaTable.inversionManual, usaGrupoControl: MarketingCampanaTable.usaGrupoControl }).from(MarketingCampanaTable).where(eq(MarketingCampanaTable.restauranteId, restauranteId)),
        db.select({ pedidoUnificadoId: PedidoMarketingAtribucionTable.pedidoUnificadoId, campanaId: PedidoMarketingAtribucionTable.campanaId, recetaCodigo: PedidoMarketingAtribucionTable.recetaCodigo, revenueAtribuido: PedidoMarketingAtribucionTable.revenueAtribuido, descuentoAtribuido: PedidoMarketingAtribucionTable.descuentoAtribuido, createdAt: PedidoMarketingAtribucionTable.createdAt }).from(PedidoMarketingAtribucionTable).where(eq(PedidoMarketingAtribucionTable.restauranteId, restauranteId)),
        db.select({ id: MarketingSesionTable.id, firstTouchTipo: MarketingSesionTable.firstTouchTipo, lastTouchTipo: MarketingSesionTable.lastTouchTipo, firstTouchCampanaId: MarketingSesionTable.firstTouchCampanaId, lastTouchCampanaId: MarketingSesionTable.lastTouchCampanaId, createdAt: MarketingSesionTable.createdAt }).from(MarketingSesionTable).where(eq(MarketingSesionTable.restauranteId, restauranteId)),
        db.select({ id: MarketingEventoTable.id, marketingSesionId: MarketingEventoTable.marketingSesionId, sesionUuid: MarketingEventoTable.sesionUuid, campanaId: MarketingEventoTable.campanaId, tipo: MarketingEventoTable.tipo, productoId: MarketingEventoTable.productoId, pedidoUnificadoId: MarketingEventoTable.pedidoUnificadoId, ocurridoAt: MarketingEventoTable.ocurridoAt }).from(MarketingEventoTable).where(eq(MarketingEventoTable.restauranteId, restauranteId)),
        db.select({ id: MarketingContactoTable.id, enlaceId: MarketingContactoTable.enlaceId, canal: MarketingContactoTable.canal, estado: MarketingContactoTable.estado, costoMensajes: MarketingContactoTable.costoMensajes, createdAt: MarketingContactoTable.createdAt }).from(MarketingContactoTable).where(eq(MarketingContactoTable.restauranteId, restauranteId)),
        db.select({ id: MarketingEnlaceTable.id, campanaId: MarketingEnlaceTable.campanaId, recetaCodigo: MarketingEnlaceTable.recetaCodigo, createdAt: MarketingEnlaceTable.createdAt }).from(MarketingEnlaceTable).where(eq(MarketingEnlaceTable.restauranteId, restauranteId)),
        db.select({ pedidoId: ItemPedidoUnificadoTable.pedidoId, productoId: ItemPedidoUnificadoTable.productoId })
          .from(ItemPedidoUnificadoTable)
          .innerJoin(PedidoUnificadoTable, eq(ItemPedidoUnificadoTable.pedidoId, PedidoUnificadoTable.id))
          .where(eq(PedidoUnificadoTable.restauranteId, restauranteId)),
      ])
      return { pedidos, campanas, atribuciones, sesiones, eventos, contactos, enlaces, itemsPedido } as Omit<DatosResultadosMarketing, 'oportunidades'>
    },
    async cargarOportunidades(restauranteId) {
      const [datos, enlaces] = await Promise.all([oportunidades.cargarDatos(restauranteId), oportunidades.cargarEnlaces(restauranteId)])
      return resolverOportunidadesMarketing(datos, enlaces).map((fila) => ({ segmento: fila.diagnostico.segmento, recetaCodigo: fila.receta.codigo }))
    },
  }
}

export function crearMarketingResultadosRoute(repositorio: RepositorioResultadosMarketing, middlewares: MiddlewareHandler[] = []) {
  const route = new Hono()
  const responder = async (c: any, filtros = c.req.valid('query') as FiltrosResultadosMarketing) => {
    const restauranteId = c.user.id as number
    const [datos, oportunidades] = await Promise.all([repositorio.cargar(restauranteId), repositorio.cargarOportunidades(restauranteId)])
    return c.json({ success: true, data: resumirResultadosMarketing({ ...datos, oportunidades }, filtros) })
  }
  route.get('/resumen', ...middlewares, zValidator('query', resultadosQuerySchema), async (c: any) => responder(c, c.req.valid('query')))
  route.get('/organico/resultados', ...middlewares, zValidator('query', resultadosQuerySchema), async (c: any) =>
    responder(c, { ...c.req.valid('query'), campaniaId: undefined, fuente: 'organico' }))
  route.get('/campanas/:id/resultados', ...middlewares, zValidator('param', idParamSchema), zValidator('query', resultadosQuerySchema), async (c: any) =>
    responder(c, { ...c.req.valid('query'), campaniaId: c.req.valid('param').id }))
  return route
}

const marketingMiddlewares = [authMiddleware, requireModulo(MODULE_KEYS.CRECIMIENTO)]
const retencionMiddlewares = [authMiddleware, requireModulo(MODULE_KEYS.MOTOR_RECOMPRA)]
const dependenciasEnvioWhatsappDrizzle: DependenciasEnvioWhatsappMarketing = {
  repositorio: crearRepositorioEnvioWhatsappDrizzle(), walletDb: drizzle(pool), reservar: reservarCreditoMarketing, confirmar: confirmarReservaCreditoMarketing, compensar: compensarReservaCreditoMarketing,
  enviar: ({ creds, ...input }) => sendClientGrowthRecipeWhatsApp({ env: process.env } as any, input, creds), ahora: () => new Date(),
}
export const marketingCampanasRoute = new Hono()
  .route('/', crearMarketingCampanasRoute(crearRepositorioCampanasDrizzle(), marketingMiddlewares))
  .route('/', crearMarketingEnlacesRoute(crearRepositorioEnlacesDrizzle(), retencionMiddlewares))
  .route('/', crearMarketingContactosRoute(crearRepositorioContactosDrizzle(), retencionMiddlewares))
  .route('/', crearMarketingEnvioWhatsappRoute(dependenciasEnvioWhatsappDrizzle, retencionMiddlewares))
  .route('/', crearMarketingOportunidadesRoute(crearRepositorioOportunidadesDrizzle(), retencionMiddlewares))
  .route('/', crearMarketingResultadosRoute(crearRepositorioResultadosDrizzle(), marketingMiddlewares))
