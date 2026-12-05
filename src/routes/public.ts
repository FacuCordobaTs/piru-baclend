import { calcularBeneficioCupon } from '../lib/cupones'
import { checkoutSinCelular, lineasConectadas, numeroDelLocal, pedidosPorVinculado } from '../lib/whatsapp-vinculado'
import { sucursalPublica } from '../lib/sucursales-operacion'
import { Hono, type Context } from 'hono'
import { pool } from '../db'
import { restaurante as RestauranteTable, producto as ProductoTable, categoria as CategoriaTable, etiqueta as EtiquetaTable, productoIngrediente as ProductoIngredienteTable, ingrediente as IngredienteTable, agregado as AgregadoTable, productoAgregado as ProductoAgregadoTable, horarioRestaurante as HorarioRestauranteTable, codigoDescuento as CodigoDescuentoTable, varianteProducto as VarianteProductoTable, franjaHorarioPedido as FranjaHorarioPedidoTable, marketingCampana as MarketingCampanaTable } from '../db/schema'
import { drizzle } from 'drizzle-orm/mysql2'
import { normalizarTelefonoCliente, resolverClienteParaPedido } from '../lib/clientes-identidad'
import type { MySql2Database } from 'drizzle-orm/mysql2'
import { eq, and, desc, or, lt, lte, gte, isNull, sql, inArray } from 'drizzle-orm'
import { wsManager } from '../websocket/manager'
import { sendOrderWhatsApp, notificarClientePagoConfirmado } from '../services/whatsapp'
import { productoPuntos as ProductoPuntosTable, zonaDelivery as ZonaDeliveryTable, zonaEspecial as ZonaEspecialTable } from '../db/schema'
import { asignarAliasAPedido } from '../services/cucuru'
import { crearPagoTalo } from '../services/talo'
import { findZoneForPoint } from '../utils/geo'
import UUID = require("uuid-js");
import {
  buildMetodosPublicosList,
  resolverMetodoPagoPedido,
  debeEsperarWebhookParaNotificar,
  proveedorTransferenciaDinamica,
  isMetodoManualVerificable,
  METODO_PAGO,
  rowToPagoRow,
} from '../lib/metodos-pago'
import { emitirEventoPedido } from '../lib/pedidos-activos'
import { contarPedidosPagadosFranja } from '../lib/franjas'
import { MODULE_KEYS, leerSuscripcionYPlan, tieneModuloActivo } from '../lib/modulos'
import { tiendaParaPlan } from '../lib/tienda-config'
import { leerImagenesExtra } from '../lib/producto-imagenes'
import {
  obtenerConfiguracionPuntos,
  calcularPuntosGanados,
  registrarTransaccionPuntos,
  acreditarPuntosPedidoAprobado,
} from '../lib/puntos'
import { estaPausadoPorSuscripcion } from '../lib/suscripciones'
import { resolverBonusPuntosPedido } from '../lib/puntos-beneficios-pedido'
import { puntosCanjeVariante } from '../lib/puntos-variantes'
import { salirDeColaPorPedido } from '../lib/motor-recompra'
import { atribuirPedidoMarketingBestEffort } from '../lib/marketing-atribucion'
import { aplicarOfertaProducto, ofertaProductoEstaVigente, type OfertaProductoCampana } from '../lib/campana-oferta'
import { esDiaDeReparto, estadoVentanaZona, horarioValido, puedePedirZonaEspecial } from '../lib/zonas-especiales'
import { puedeCoordinarEnvio, ZONA_NOMBRE_COORDINAR } from '../lib/envio-coordinar'
import { crearLimitador } from '../lib/carrito-publico'
import { restauranteDeOrigenPaginas } from '../lib/sitios-publicados'
import { leerOpcionesCarta, resolverOpcionesItems } from '../lib/opciones-pedido'
import { geocodificarDireccion } from '../services/geocoding'
import { elegirDireccion, sugerirDirecciones } from '../services/direcciones'
import { gruposVariantesExtra, PRIMER_GRUPO_EXTRA, resolverVariantesExtra, leerVariantesExtra, type VarianteExtraElegida } from '../lib/variantes-extra'

function isDiscountActive(descuento: number | null, inicio: Date | null, fin: Date | null): boolean {
  if (!descuento || descuento === 0) return false
  const now = new Date()
  if (inicio && inicio > now) return false
  if (fin && fin < now) return false
  return true
}

async function resolverOfertaProductoCampana(
  db: MySql2Database<Record<string, never>>,
  restauranteId: number,
  campaniaSlug: string | undefined,
): Promise<OfertaProductoCampana | null> {
  if (!campaniaSlug) return null
  const [oferta] = await db.select({
    id: MarketingCampanaTable.id,
    destinoTipo: MarketingCampanaTable.destinoTipo,
    productoId: MarketingCampanaTable.productoId,
    descuentoProductoPorcentaje: MarketingCampanaTable.descuentoProductoPorcentaje,
    limiteUsos: MarketingCampanaTable.limiteUsos,
    usosActuales: MarketingCampanaTable.usosActuales,
    diaSemana: MarketingCampanaTable.diaSemana,
    fechaInicio: MarketingCampanaTable.fechaInicio,
    fechaFin: MarketingCampanaTable.fechaFin,
  }).from(MarketingCampanaTable).where(and(
    eq(MarketingCampanaTable.restauranteId, restauranteId),
    eq(MarketingCampanaTable.slug, campaniaSlug),
    eq(MarketingCampanaTable.estado, 'activa'),
  )).limit(1)
  // Un link de seguimiento no modifica nunca el precio, aunque un dato legacy
  // haya dejado producto/descuento en la fila. Sólo las promociones de
  // producto pueden constituir una oferta en el checkout.
  if (!oferta?.productoId || oferta.destinoTipo !== 'producto') return null
  const normalizada = { ...oferta, productoId: oferta.productoId }
  return ofertaProductoEstaVigente(normalizada) ? normalizada : null
}

async function resolverCampanaPedidoExplicita(
  db: MySql2Database<Record<string, never>>,
  restauranteId: number,
  campanaId: number | undefined,
  campaniaSlug: string | undefined,
): Promise<number | null> {
  if (!campanaId && !campaniaSlug) return null
  const condiciones = [eq(MarketingCampanaTable.restauranteId, restauranteId)]
  if (campanaId) condiciones.push(eq(MarketingCampanaTable.id, campanaId))
  if (campaniaSlug) condiciones.push(eq(MarketingCampanaTable.slug, campaniaSlug))
  const [campana] = await db.select({ id: MarketingCampanaTable.id })
    .from(MarketingCampanaTable).where(and(...condiciones)).limit(1)
  return campana?.id ?? null
}

async function consumirCupoOfertaProducto(
  db: MySql2Database<Record<string, never>>,
  oferta: OfertaProductoCampana | null,
  contieneProductoPromocionado: boolean,
): Promise<boolean> {
  if (!oferta || !contieneProductoPromocionado) return true
  const ahora = new Date()
  const resultado = await db.update(MarketingCampanaTable)
    .set({ usosActuales: sql`${MarketingCampanaTable.usosActuales} + 1` })
    .where(and(
      eq(MarketingCampanaTable.id, oferta.id),
      eq(MarketingCampanaTable.estado, 'activa'),
      or(isNull(MarketingCampanaTable.diaSemana), eq(MarketingCampanaTable.diaSemana, new Date(ahora.getTime() - 3 * 3600000).getUTCDay())),
      or(isNull(MarketingCampanaTable.fechaInicio), lte(MarketingCampanaTable.fechaInicio, ahora)),
      or(isNull(MarketingCampanaTable.fechaFin), gte(MarketingCampanaTable.fechaFin, ahora)),
      or(isNull(MarketingCampanaTable.limiteUsos), lt(MarketingCampanaTable.usosActuales, MarketingCampanaTable.limiteUsos)),
    ))
  return Number(resultado[0]?.affectedRows ?? 0) === 1
}

// Una franja deja de poder elegirse una vez que ya pasó su horario de inicio (son pedidos "para más adelante")
function isFranjaVigente(horaInicio: string): boolean {
  const [h, m] = horaInicio.split(':').map(Number)
  if (Number.isNaN(h) || Number.isNaN(m)) return true
  const now = new Date()
  const nowMinutos = now.getHours() * 60 + now.getMinutes()
  return nowMinutos < (h * 60 + m)
}

function minutosDeHorario(hora: string | null | undefined): number | null {
  const [h, m] = (hora ?? '').slice(0, 5).split(':').map(Number)
  if (!Number.isInteger(h) || !Number.isInteger(m)) return null
  return h * 60 + m
}

/** Misma semántica que el estado de la tienda: sin horarios cargados, está abierto. */
async function localAbiertoAhora(
  db: any,
  restauranteId: number,
  ahora: Date = new Date(),
): Promise<boolean> {
  const horarios = await db
    .select({
      diaSemana: HorarioRestauranteTable.diaSemana,
      horaApertura: HorarioRestauranteTable.horaApertura,
      horaCierre: HorarioRestauranteTable.horaCierre,
    })
    .from(HorarioRestauranteTable)
    .where(eq(HorarioRestauranteTable.restauranteId, restauranteId))
  if (horarios.length === 0) return true

  const diaHoy = ahora.getDay()
  const diaAyer = (diaHoy + 6) % 7
  const minutos = ahora.getHours() * 60 + ahora.getMinutes()
  for (const horario of horarios) {
    const apertura = minutosDeHorario(horario.horaApertura)
    const cierre = minutosDeHorario(horario.horaCierre)
    if (apertura === null || cierre === null) continue
    if (cierre > apertura) {
      if (horario.diaSemana === diaHoy && minutos >= apertura && minutos < cierre) return true
    } else {
      if (horario.diaSemana === diaHoy && minutos >= apertura) return true
      if (horario.diaSemana === diaAyer && minutos < cierre) return true
    }
  }
  return false
}

// Si el restaurante obliga a programar el pedido (soloPedidosProgramados), valida que se haya
// enviado un horarioProgramado válido y, de usar franjas, que corresponda a una franja activa y vigente.
async function validarHorarioProgramadoObligatorio(
  db: ReturnType<typeof drizzle>,
  restauranteId: number,
  horarioProgramado: string | undefined,
): Promise<string | null> {
  const [cfg] = await db.select({
    usarFranjasHorario: RestauranteTable.usarFranjasHorario,
    soloPedidosProgramados: RestauranteTable.soloPedidosProgramados,
  }).from(RestauranteTable).where(eq(RestauranteTable.id, restauranteId)).limit(1)

  if (!cfg?.soloPedidosProgramados) return null
  if (!horarioProgramado) return 'Debés seleccionar un horario de entrega para tu pedido'

  if (cfg.usarFranjasHorario) {
    const franjasRestaurante = await db.select({
      horaInicio: FranjaHorarioPedidoTable.horaInicio,
      horaFin: FranjaHorarioPedidoTable.horaFin,
    })
      .from(FranjaHorarioPedidoTable)
      .where(and(
        eq(FranjaHorarioPedidoTable.restauranteId, restauranteId),
        eq(FranjaHorarioPedidoTable.activo, true),
      ))
    const valido = franjasRestaurante.some(
      (f) => `${f.horaInicio}-${f.horaFin}` === horarioProgramado && isFranjaVigente(f.horaInicio)
    )
    if (!valido) return 'El horario seleccionado no es válido o ya no está disponible'
  }

  return null
}

const publicRoute = new Hono()

// Los navegadores móviles pueden repetir un POST cuando cambia la app al abrir
// WhatsApp o cuando la conexión entrega tarde la respuesta. Una misma clave de
// intento comparte la respuesta en curso (y la conserva brevemente), de modo
// que el alta pública se ejecuta una sola vez incluso si llegan dos requests.
const PEDIDO_IDEMPOTENCY_TTL_MS = 30 * 60 * 1000
const pedidosPublicosEnCurso = new Map<string, Promise<Response>>()

const protegerAltaPedidoPublico = async (c: any, next: () => Promise<void>) => {
  const requestId = c.req.header('Idempotency-Key')?.trim()
  if (!requestId || !/^[A-Za-z0-9_-]{16,100}$/.test(requestId)) {
    await next()
    return
  }

  const key = `${c.req.path}:${requestId}`
  const existente = pedidosPublicosEnCurso.get(key)
  if (existente) {
    c.res = (await existente).clone()
    return
  }

  let resolver!: (response: Response) => void
  const respuestaCompartida = new Promise<Response>((resolve) => { resolver = resolve })
  pedidosPublicosEnCurso.set(key, respuestaCompartida)

  try {
    await next()
    const response = c.res as Response
    resolver(response.clone())

    if (response.ok) {
      setTimeout(() => pedidosPublicosEnCurso.delete(key), PEDIDO_IDEMPOTENCY_TTL_MS)
    } else {
      pedidosPublicosEnCurso.delete(key)
    }
  } catch (error) {
    resolver(new Response(JSON.stringify({
      success: false,
      message: 'Error al crear el pedido',
    }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    }))
    pedidosPublicosEnCurso.delete(key)
    throw error
  }
}

publicRoute.use('/delivery/create', protegerAltaPedidoPublico)
publicRoute.use('/takeaway/create', protegerAltaPedidoPublico)

/** El celular llega con el mensaje del pedido vaya a la sucursal que vaya (ver pedidosPorVinculado). */
async function todasLasLineasVinculadas(db: any, restauranteId: number): Promise<boolean> {
    if (!checkoutSinCelular()) return false
    const lineas = await lineasConectadas(db, restauranteId)
    if (lineas.size === 0) return false
    const sucursales = await db.select({
        id: SucursalTable.id,
        activo: SucursalTable.activo,
        whatsappEnabled: SucursalTable.whatsappEnabled,
        whatsappNumber: SucursalTable.whatsappNumber,
    }).from(SucursalTable).where(sucursalPublica(restauranteId))
    const [local] = await db.select({ comprobantesWhatsapp: RestauranteTable.comprobantesWhatsapp, telefono: RestauranteTable.telefono })
        .from(RestauranteTable).where(eq(RestauranteTable.id, restauranteId)).limit(1)
    return pedidosPorVinculado(lineas, sucursales, numeroDelLocal(local)).local
}

async function whatsappPropioDeSucursal(
    db: any,
    restauranteId: number,
    sucursalId: number | null,
): Promise<string | null> {
    if (sucursalId == null) return null
    const [sucursal] = await db.select({
        whatsappEnabled: SucursalTable.whatsappEnabled,
        whatsappNumber: SucursalTable.whatsappNumber,
    }).from(SucursalTable).where(and(
        eq(SucursalTable.id, sucursalId),
        eq(SucursalTable.restauranteId, restauranteId),
        eq(SucursalTable.activo, true),
    )).limit(1)
    return sucursal?.whatsappEnabled && sucursal.whatsappNumber ? sucursal.whatsappNumber : null
}

async function aliasTransferenciaDeSucursal(
    db: any,
    restauranteId: number,
    sucursalId: number | null,
): Promise<string | null> {
    if (sucursalId == null) return null
    const [sucursal] = await db.select({
        transferenciaAlias: SucursalTable.transferenciaAlias,
    }).from(SucursalTable).where(and(
        eq(SucursalTable.id, sucursalId),
        eq(SucursalTable.restauranteId, restauranteId),
        eq(SucursalTable.activo, true),
    )).limit(1)
    return sucursal?.transferenciaAlias?.trim() || null
}

// Ambos accesos comparten el mismo catálogo y la misma selección de datos públicos.
const obtenerRestaurantePublico = async (c: Context) => {
    const db = drizzle(pool)
    const username = c.req.param('username')
    const idParam = c.req.param('id')
    const id = idParam === undefined ? undefined : Number(idParam)
    if (idParam !== undefined && (!/^\d+$/.test(idParam) || !Number.isSafeInteger(id) || id! <= 0)) {
        return c.json({ message: 'ID de restaurante inválido', success: false }, 400)
    }

    try {
        const restaurante = await db.select({
            id: RestauranteTable.id,
            username: RestauranteTable.username,
            nombre: RestauranteTable.nombre,
            imagenUrl: RestauranteTable.imagenUrl,
            imagenLightUrl: RestauranteTable.imagenLightUrl,
            tienda: RestauranteTable.tienda,
            // Configuración pública (no secreta) necesaria para que el storefront
            // cargue dinámicamente el contenedor propio del restaurante.
            gtmContainerId: RestauranteTable.gtmContainerId,
            metaPixelId: RestauranteTable.metaPixelId,
            direccion: RestauranteTable.direccion,
            direccionTexto: RestauranteTable.direccionTexto,
            direccionLat: RestauranteTable.direccionLat,
            direccionLng: RestauranteTable.direccionLng,
            telefono: RestauranteTable.telefono,
            deliveryFee: RestauranteTable.deliveryFee,
            cucuruConfigurado: RestauranteTable.cucuruConfigurado,
            cucuruEnabled: RestauranteTable.cucuruEnabled,
            cardsPaymentsEnabled: RestauranteTable.cardsPaymentsEnabled,
            mpConnected: RestauranteTable.mpConnected,
            mpPublicKey: RestauranteTable.mpPublicKey,
            transferenciaAlias: RestauranteTable.transferenciaAlias,
            proveedorPago: RestauranteTable.proveedorPago,
            metodosPagoConfig: RestauranteTable.metodosPagoConfig,
            taloCredencialesOk: sql<boolean>`(${RestauranteTable.taloClientId} IS NOT NULL AND ${RestauranteTable.taloClientSecret} IS NOT NULL AND ${RestauranteTable.taloUserId} IS NOT NULL)`.as('taloCredencialesOk'),
            colorPrimario: RestauranteTable.colorPrimario,
            colorSecundario: RestauranteTable.colorSecundario,
            usarColorUnico: RestauranteTable.usarColorUnico,
            disenoAlternativo: RestauranteTable.disenoAlternativo,
            orderGroupEnabled: RestauranteTable.orderGroupEnabled,
            deliveryEnabled: RestauranteTable.deliveryEnabled,
            direccionSoloTexto: RestauranteTable.direccionSoloTexto,
            envioCobraCadeteria: RestauranteTable.envioCobraCadeteria,
            envioCoordinarFueraZona: RestauranteTable.envioCoordinarFueraZona,
            takeawayEnabled: RestauranteTable.takeawayEnabled,
            comprobantesWhatsapp: RestauranteTable.comprobantesWhatsapp,
            notificarClientesWhatsapp: RestauranteTable.notificarClientesWhatsapp,
            permitirPedidosProgramados: RestauranteTable.permitirPedidosProgramados,
            usarFranjasHorario: RestauranteTable.usarFranjasHorario,
            soloPedidosProgramados: RestauranteTable.soloPedidosProgramados,
        })
            .from(RestauranteTable)
            .where(id === undefined ? eq(RestauranteTable.username, username!) : eq(RestauranteTable.id, id))
            .limit(1)

        if (!restaurante || restaurante.length === 0) {
            return c.json({ message: 'Restaurante no encontrado', success: false }, 404)
        }

        const restauranteId = restaurante[0].id
        const r0 = restaurante[0]
        const [mercadopagoActivo, taloActivo, descuentosActivos, puntosModuloActivo] = await Promise.all([
            tieneModuloActivo(db, restauranteId, MODULE_KEYS.MERCADOPAGO),
            tieneModuloActivo(db, restauranteId, MODULE_KEYS.TALO),
            tieneModuloActivo(db, restauranteId, MODULE_KEYS.CODIGOS_DESCUENTO),
            tieneModuloActivo(db, restauranteId, MODULE_KEYS.PUNTOS_CLIENTES),
        ])
        const configPuntos = puntosModuloActivo ? await obtenerConfiguracionPuntos(db, restauranteId) : null
        const sistemaPuntosHabilitado = Boolean(puntosModuloActivo && configPuntos?.activo)
        const pagoRowPerfil = rowToPagoRow({
            metodosPagoConfig: r0.metodosPagoConfig,
            cardsPaymentsEnabled: r0.cardsPaymentsEnabled,
            mpConnected: r0.mpConnected,
            mpPublicKey: r0.mpPublicKey,
            cucuruConfigurado: r0.cucuruConfigurado,
            cucuruEnabled: r0.cucuruEnabled,
            proveedorPago: r0.proveedorPago,
            taloClientId: r0.taloCredencialesOk ? 'x' : null,
            taloClientSecret: r0.taloCredencialesOk ? 'x' : null,
            taloUserId: r0.taloCredencialesOk ? 'x' : null,
            transferenciaAlias: r0.transferenciaAlias,
            mercadopagoHabilitado: mercadopagoActivo,
            taloHabilitado: taloActivo,
        })
        const metodosPagoPublicos = buildMetodosPublicosList(pagoRowPerfil)
        const transferenciaAliasCliente = metodosPagoPublicos.some((m) => m.id === METODO_PAGO.MANUAL_TRANSFER)
            ? r0.transferenciaAlias
            : null
        const {
            proveedorPago: _pp,
            metodosPagoConfig: _mpc,
            taloCredencialesOk: _taloOk,
            ...restaurantePublicoBase
        } = r0
        // La misma activación de Cupones gobierna el panel, el input y su validación.
        // El nombre del DTO se conserva para las tiendas; el flag histórico de DB no participa.
        const { plan } = await leerSuscripcionYPlan(db, restauranteId)
        const restauranteSeguro = {
            ...restaurantePublicoBase,
            tienda: tiendaParaPlan(restaurantePublicoBase.tienda, plan.efectivo),
            codigoDescuentoEnabled: descuentosActivos,
            sistemaPuntos: sistemaPuntosHabilitado,
            configuracionPuntos: sistemaPuntosHabilitado ? configPuntos : null,
        }

        // Obtener horarios de atención
        const horarios = await db
            .select({
                id: HorarioRestauranteTable.id,
                diaSemana: HorarioRestauranteTable.diaSemana,
                horaApertura: HorarioRestauranteTable.horaApertura,
                horaCierre: HorarioRestauranteTable.horaCierre,
            })
            .from(HorarioRestauranteTable)
            .where(eq(HorarioRestauranteTable.restauranteId, restauranteId))

        // Obtener franjas de horario activas para pedidos programados (son pedidos "para más adelante",
        // por lo que se excluyen las franjas cuyo horario de inicio ya pasó hoy).
        // Además, si la franja tiene un cupo, se excluye cuando ya se alcanzó la cantidad de
        // pedidos pagados de hoy para esa franja (no se ofrece más, pero NO bloquea crear pedidos ni pagos).
        let franjasActivas: { id: number; nombre: string; horaInicio: string; horaFin: string }[] = []
        if (restauranteSeguro.usarFranjasHorario) {
            const franjasRaw = (await db.select({
                id: FranjaHorarioPedidoTable.id,
                nombre: FranjaHorarioPedidoTable.nombre,
                horaInicio: FranjaHorarioPedidoTable.horaInicio,
                horaFin: FranjaHorarioPedidoTable.horaFin,
                cupo: FranjaHorarioPedidoTable.cupo,
                cupoReseteadoAt: FranjaHorarioPedidoTable.cupoReseteadoAt,
            })
                .from(FranjaHorarioPedidoTable)
                .where(and(
                    eq(FranjaHorarioPedidoTable.restauranteId, restauranteId),
                    eq(FranjaHorarioPedidoTable.activo, true),
                ))).filter((f) => isFranjaVigente(f.horaInicio))

            const disponibles = await Promise.all(
                franjasRaw.map(async (f) => {
                    if (f.cupo == null) return f
                    const usados = await contarPedidosPagadosFranja(db, restauranteId, f)
                    return usados < f.cupo ? f : null
                })
            )

            franjasActivas = disponibles
                .filter((f): f is NonNullable<typeof f> => f !== null)
                .map(({ id, nombre, horaInicio, horaFin }) => ({ id, nombre, horaInicio, horaFin }))
        }

        const sucursalesRaw = await db
            .select({
                id: SucursalTable.id,
                nombre: SucursalTable.nombre,
                direccion: SucursalTable.direccion,
                direccionLat: SucursalTable.direccionLat,
                direccionLng: SucursalTable.direccionLng,
                direccionCiudad: SucursalTable.direccionCiudad,
                transferenciaAlias: SucursalTable.transferenciaAlias,
                activo: SucursalTable.activo,
                whatsappEnabled: SucursalTable.whatsappEnabled,
                whatsappNumber: SucursalTable.whatsappNumber,
            })
            .from(SucursalTable)
            .where(sucursalPublica(restauranteId))
        // WhatsApp vinculado por línea: cada sucursal dice si su pedido llega a un WhatsApp vinculado
        // (entonces el celular sale del mensaje y la tienda no lo pide).
        // Apagado por defecto (checkoutSinCelular): la tienda sigue pidiendo el celular.
        const vinculadoPedidos = pedidosPorVinculado(
            checkoutSinCelular() ? await lineasConectadas(db, restauranteId).catch(() => new Map<number, string | null>()) : new Map<number, string | null>(),
            sucursalesRaw,
            numeroDelLocal(restaurante[0]),
        )
        const sucursales = sucursalesRaw.map(({ activo: _a, whatsappEnabled: _e, whatsappNumber: _n, ...s }) => ({
            ...s,
            whatsappVinculadoPedidos: vinculadoPedidos.porSucursal[s.id] === true,
        }))

        // Productos sin joins (evita bug Drizzle orderSelectedFields con leftJoin null)
        const productosRaw = await db
            .select()
            .from(ProductoTable)
            .where(and(eq(ProductoTable.restauranteId, restauranteId), isNull(ProductoTable.eventoSucursalId), eq(ProductoTable.activo, true)))
            .orderBy(ProductoTable.orden, ProductoTable.id)

        // Categorías y puntos en consultas separadas
        const categoriasMap = new Map<number, { nombre: string; orden: number }>()
        const puntosMap = new Map<number, { puntosNecesarios: string | null; puntosGanados: string | null }>()
        if (productosRaw.length > 0) {
            const catIds = [...new Set(productosRaw.map((p) => p.categoriaId).filter(Boolean))] as number[]
            const prodIds = productosRaw.map((p) => p.id)
            if (catIds.length > 0) {
                const categorias = await db.select({ id: CategoriaTable.id, nombre: CategoriaTable.nombre, orden: CategoriaTable.orden }).from(CategoriaTable).where(inArray(CategoriaTable.id, catIds))
                for (const c of categorias) categoriasMap.set(c.id, { nombre: c.nombre, orden: c.orden })
            }
            const puntosRows = await db.select().from(ProductoPuntosTable).where(inArray(ProductoPuntosTable.productoId, prodIds))
            for (const pp of puntosRows) puntosMap.set(pp.productoId, { puntosNecesarios: pp.puntosNecesarios.toString(), puntosGanados: pp.puntosGanados.toString() })
        }

        // Obtener ingredientes y agregados para cada producto
        const productosConIngredientes = await Promise.all(
            productosRaw.map(async (p) => {
                const [ingredientes, agregados, variantes] = await Promise.all([
                    db
                        .select({
                            id: IngredienteTable.id,
                            nombre: IngredienteTable.nombre,
                        })
                        .from(ProductoIngredienteTable)
                        .innerJoin(IngredienteTable, eq(ProductoIngredienteTable.ingredienteId, IngredienteTable.id))
                        .where(eq(ProductoIngredienteTable.productoId, p.id)),
                    db
                        .select({
                            id: AgregadoTable.id,
                            nombre: AgregadoTable.nombre,
                            precio: AgregadoTable.precio,
                            grupo: ProductoAgregadoTable.grupo,
                        })
                        .from(ProductoAgregadoTable)
                        .innerJoin(AgregadoTable, eq(ProductoAgregadoTable.agregadoId, AgregadoTable.id))
                        .where(and(
                            eq(ProductoAgregadoTable.productoId, p.id),
                            eq(AgregadoTable.activo, true),
                        )),
                    db
                        .select({
                            id: VarianteProductoTable.id,
                            nombre: VarianteProductoTable.nombre,
                            precio: VarianteProductoTable.precio,
                            grupo: VarianteProductoTable.grupo,
                            // Costo de canje propio (null = el del producto). Aditivo.
                            puntosNecesarios: VarianteProductoTable.puntosNecesarios,
                        })
                        .from(VarianteProductoTable)
                        .where(eq(VarianteProductoTable.productoId, p.id))
                ])
                const puntos = puntosMap.get(p.id)
                const descuentoActivo = isDiscountActive(p.descuento, p.descuentoFechaInicio, p.descuentoFechaFin)
                const descuentoEfectivo = descuentoActivo ? (p.descuento ?? 0) : 0
                const fechaFinEfectiva = descuentoActivo ? p.descuentoFechaFin : null
                return {
                    id: p.id,
                    restauranteId: p.restauranteId,
                    categoriaId: p.categoriaId,
                    nombre: p.nombre,
                    descripcion: p.descripcion,
                    precio: p.precio,
                    activo: p.activo,
                    imagenUrl: p.imagenUrl,
                    // Galería opcional del detalle; la portada sigue siendo `imagenUrl`. Aditivo.
                    imagenesExtra: leerImagenesExtra(p.imagenesExtra),
                    descuento: descuentoEfectivo,
                    descuentoFechaFin: fechaFinEfectiva,
                    tituloVariantesPrimarias: p.tituloVariantesPrimarias,
                    tituloVariantesSecundarias: p.tituloVariantesSecundarias,
                    tituloExtrasPrimarios: p.tituloExtrasPrimarios,
                    tituloExtrasSecundarios: p.tituloExtrasSecundarios,
                    permiteNota: p.permiteNota,
                    tituloNota: p.tituloNota,
                    createdAt: p.createdAt,
                    categoria: p.categoriaId ? categoriasMap.get(p.categoriaId)?.nombre ?? null : null,
                    categoriaOrden: p.categoriaId ? categoriasMap.get(p.categoriaId)?.orden ?? null : null,
                    puntosNecesarios: puntos?.puntosNecesarios ?? null,
                    soloCanjePuntos: p.soloCanjePuntos,
                    puntosGanados: puntos?.puntosGanados ?? null,
                    ingredientes,
                    agregados,
                    agregadosPrimarios: agregados.filter(a => a.grupo === 1),
                    agregadosSecundarios: agregados.filter(a => a.grupo === 2),
                    variantes: variantes.filter(v => v.grupo === 1),
                    variantesSecundarias: variantes.filter(v => v.grupo === 2),
                    gruposVariantesExtra: gruposVariantesExtra(variantes, p.titulosVariantesExtra),
                }
            })
        )

        // El cliente usa este entitlement para decidir si muestra el botón manual wa.me.
        const avisosWhatsappClienteEnabled = await tieneModuloActivo(
            db,
            restauranteId,
            MODULE_KEYS.AVISOS_AUTOMATICOS_WHATSAPP,
        )

        // Las zonas especiales (countries/barrios cerrados) sólo se ofrecen con el
        // módulo de avisos activo y con su interruptor maestro encendido. El
        // interruptor nace apagado: por defecto la tienda no menciona countries.
        let zonasEspecialesHabilitadas = false
        let permitirPrePedidosZonasEspeciales = false
        if (avisosWhatsappClienteEnabled) {
            try {
                const [cfgZonas] = await db
                    .select({
                        habilitadas: RestauranteTable.zonasEspecialesHabilitadas,
                        permitir: RestauranteTable.permitirPrePedidosZonasEspeciales,
                    })
                    .from(RestauranteTable)
                    .where(eq(RestauranteTable.id, restauranteId))
                    .limit(1)
                zonasEspecialesHabilitadas = cfgZonas?.habilitadas === true
                permitirPrePedidosZonasEspeciales = cfgZonas?.permitir === true
            } catch (error) {
                console.error('Error leyendo la configuración de zonas especiales:', error)
            }
        }

        const ahoraZonasEspeciales = new Date()
        let zonasEspeciales: Array<{
            id: number
            nombre: string
            precio: string
            horaInicio: string
            horaFin: string
            enVentana: boolean
            proximaVentana: string
        }> = []
        if (avisosWhatsappClienteEnabled && zonasEspecialesHabilitadas) {
            try {
                const zonasRaw = await db
                    .select()
                    .from(ZonaEspecialTable)
                    .where(and(
                        eq(ZonaEspecialTable.restauranteId, restauranteId),
                        eq(ZonaEspecialTable.activa, true),
                    ))
                    .orderBy(ZonaEspecialTable.nombre, ZonaEspecialTable.id)
                // Fuera de sus días de reparto la zona no se ofrece: la opción
                // country sólo aparece los días que el local reparte.
                zonasEspeciales = zonasRaw
                    .filter((zona) => horarioValido(zona) && esDiaDeReparto(zona, ahoraZonasEspeciales))
                    .map((zona) => {
                    const estado = estadoVentanaZona(zona, ahoraZonasEspeciales)
                    return {
                        id: zona.id,
                        nombre: zona.nombre,
                        precio: zona.precio,
                        horaInicio: zona.horaInicio,
                        horaFin: zona.horaFin,
                        enVentana: estado.enVentana,
                        proximaVentana: estado.ventana.etiqueta,
                    }
                })
            } catch (error) {
                // Si la migración todavía no se aplicó, la tienda no puede caerse
                // entera: simplemente no ofrece zonas especiales.
                console.error('Error cargando zonas especiales públicas:', error)
            }
        }

        // ¿El local está "pausado" por su suscripción (suspendida/cancelada)? La tienda se muestra
        // "cerrada temporalmente" y no toma pedidos nuevos (Claim Flow · Tarea 8: degradación, no
        // apagón — el menú sigue visible, nada se borra). Aditivo: bundles viejos lo ignoran.
        const pausadoPorSuscripcion = await estaPausadoPorSuscripcion(db, restauranteId)

        return c.json({
            message: 'Datos obtenidos correctamente',
            success: true,
            data: {
                restaurante: {
                    ...restauranteSeguro,
                    // El glassmorphism quedó discontinuado: la tienda usa siempre el diseño
                    // sólido. Forzamos `true` para que hasta los bundles cliente viejos
                    // (que aún ramifican por este flag) rendericen la carta no-glass.
                    disenoAlternativo: true,
                    transferenciaAlias: transferenciaAliasCliente,
                    metodosPago: metodosPagoPublicos,
                    avisosWhatsappClienteEnabled,
                    // Sin avisos y con el WhatsApp del local vinculado, el número sale del mensaje del pedido.
                    // true sólo si todas las líneas (principal y sucursales con WhatsApp propio) están
                    // vinculadas; con algunas, la tienda decide por la sucursal elegida (`sucursales[]`).
                    whatsappVinculadoPedidos: !avisosWhatsappClienteEnabled && vinculadoPedidos.local,
                    // Aditivo: los storefronts viejos lo ignoran. Sólo tiene efecto
                    // si además hay zonas especiales activas.
                    permitirPrePedidosZonasEspeciales: zonasEspecialesHabilitadas
                        ? permitirPrePedidosZonasEspeciales
                        : false,
                    // Va también dentro de `restaurante` porque es lo que guardan
                    // los storefronts al recibir el perfil (MenuDelivery y el
                    // checkout leen `restaurante.zonasEspeciales`).
                    zonasEspeciales,
                    pausadoPorSuscripcion,
                },
                productos: productosConIngredientes,
                horarios,
                sucursales,
                franjas: franjasActivas,
                zonasEspeciales,
            }
        }, 200)

    } catch (error) {
        console.error('Error getting public restaurant profile:', error)
        return c.json({ message: 'Error getting profile', error: (error as Error).message }, 500)
    }
}

publicRoute.get('/restaurante/id/:id', obtenerRestaurantePublico)
publicRoute.get('/restaurante/:username', obtenerRestaurantePublico)

import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import { 
    pedidoUnificado as PedidoUnificadoTable, 
    itemPedidoUnificado as ItemPedidoUnificadoTable, 
    cliente as ClienteTable,
    sala as SalaTable,
    sucursal as SucursalTable,
} from '../db/schema'

const createSalaSchema = z.object({
    restauranteId: z.number().int().positive(),
    nombreCliente: z.string().min(1), // we might not really use it for the table but good to know
    telefono: z.string().optional(),
})

publicRoute.get('/sala/:token/order-created', async (c) => {
    const token = c.req.param('token')
    const order = wsManager.getSalaOrderFromCache(token)
    // Un sitio de Páginas sólo ve los pedidos en grupo de su propio local.
    const restauranteDelSitio = restauranteDeOrigenPaginas(c.req.header('Origin'))
    if (!order || (restauranteDelSitio && order.restauranteId !== restauranteDelSitio)) {
      return c.json({ success: false, order: null }, 200)
    }
    return c.json({ success: true, order }, 200)
})

// Lo mínimo para invitar a una sala desde la página de un local (Páginas): de quién es el pedido.
// No devuelve la carta ni datos del local: el sitio ya los tiene. Para otro local, 404.
publicRoute.get('/sala/:token/info', async (c) => {
    const db = drizzle(pool)
    const token = c.req.param('token')
    try {
        const [sala] = await db.select({ nombre: SalaTable.nombre, restauranteId: SalaTable.restauranteId })
            .from(SalaTable).where(eq(SalaTable.token, token)).limit(1)
        const restauranteDelSitio = restauranteDeOrigenPaginas(c.req.header('Origin'))
        if (!sala || (restauranteDelSitio && sala.restauranteId !== restauranteDelSitio)) {
            return c.json({ success: false, message: 'Sala no encontrada' }, 404)
        }
        return c.json({ success: true, data: { nombre: sala.nombre, restauranteId: sala.restauranteId } }, 200)
    } catch (error) {
        console.error('Error leyendo sala:', error)
        return c.json({ success: false, message: 'Error al leer la sala' }, 500)
    }
})

// Endpoint para que el cliente se una a una sala (reemplaza /mesa/join/:token para el flujo grupal)
publicRoute.get('/sala/join/:token', async (c) => {
    const db = drizzle(pool)
    const token = c.req.param('token')

    try {
        const sala = await db.select().from(SalaTable).where(eq(SalaTable.token, token)).limit(1)
        if (!sala[0]) {
            return c.json({ success: false, message: 'Sala no encontrada' }, 404)
        }

        const restaurante = await db.select({
            id: RestauranteTable.id,
            nombre: RestauranteTable.nombre,
            imagenUrl: RestauranteTable.imagenUrl,
            mpConnected: RestauranteTable.mpConnected,
            colorPrimario: RestauranteTable.colorPrimario,
            colorSecundario: RestauranteTable.colorSecundario,
            usarColorUnico: RestauranteTable.usarColorUnico,
            direccion: RestauranteTable.direccion,
            username: RestauranteTable.username,
            transferenciaAlias: RestauranteTable.transferenciaAlias,
            mpPublicKey: RestauranteTable.mpPublicKey,
            telefono: RestauranteTable.telefono,
            comprobantesWhatsapp: RestauranteTable.comprobantesWhatsapp,
            envioCobraCadeteria: RestauranteTable.envioCobraCadeteria,
        }).from(RestauranteTable).where(eq(RestauranteTable.id, sala[0].restauranteId!)).limit(1)

        if (!restaurante[0]) {
            return c.json({ success: false, message: 'Restaurante no encontrado' }, 404)
        }

        // El cliente usa este entitlement para decidir si muestra el botón manual wa.me.
        const avisosWhatsappClienteEnabled = await tieneModuloActivo(
            db,
            sala[0].restauranteId!,
            MODULE_KEYS.AVISOS_AUTOMATICOS_WHATSAPP,
        )

        const productosRaw = await db.select({
            id: ProductoTable.id,
            nombre: ProductoTable.nombre,
            descripcion: ProductoTable.descripcion,
            precio: ProductoTable.precio,
            imagenUrl: ProductoTable.imagenUrl,
            imagenesExtra: ProductoTable.imagenesExtra,
            categoriaId: ProductoTable.categoriaId,
            categoria: CategoriaTable.nombre,
            categoriaOrden: CategoriaTable.orden,
            tituloVariantesPrimarias: ProductoTable.tituloVariantesPrimarias,
            tituloVariantesSecundarias: ProductoTable.tituloVariantesSecundarias,
            titulosVariantesExtra: ProductoTable.titulosVariantesExtra,
            tituloExtrasPrimarios: ProductoTable.tituloExtrasPrimarios,
            tituloExtrasSecundarios: ProductoTable.tituloExtrasSecundarios,
            permiteNota: ProductoTable.permiteNota,
            tituloNota: ProductoTable.tituloNota,
        })
            .from(ProductoTable)
            .leftJoin(CategoriaTable, eq(ProductoTable.categoriaId, CategoriaTable.id))
            .where(and(
                eq(ProductoTable.restauranteId, sala[0].restauranteId!), isNull(ProductoTable.eventoSucursalId),
                eq(ProductoTable.activo, true)
            ))
            .orderBy(ProductoTable.orden, ProductoTable.id)

        const productos = await Promise.all(
            productosRaw.map(async (p) => {
                const [ingredientes, agregados, variantes] = await Promise.all([
                    db.select({ id: IngredienteTable.id, nombre: IngredienteTable.nombre })
                        .from(ProductoIngredienteTable)
                        .innerJoin(IngredienteTable, eq(ProductoIngredienteTable.ingredienteId, IngredienteTable.id))
                        .where(eq(ProductoIngredienteTable.productoId, p.id)),
                    db.select({ id: AgregadoTable.id, nombre: AgregadoTable.nombre, precio: AgregadoTable.precio, grupo: ProductoAgregadoTable.grupo })
                        .from(ProductoAgregadoTable)
                        .innerJoin(AgregadoTable, eq(ProductoAgregadoTable.agregadoId, AgregadoTable.id))
                        .where(and(
                            eq(ProductoAgregadoTable.productoId, p.id),
                            eq(AgregadoTable.activo, true),
                        )),
                    db.select({ id: VarianteProductoTable.id, nombre: VarianteProductoTable.nombre, precio: VarianteProductoTable.precio, grupo: VarianteProductoTable.grupo })
                        .from(VarianteProductoTable)
                        .where(eq(VarianteProductoTable.productoId, p.id)),
                ])
                return {
                    ...p,
                    imagenesExtra: leerImagenesExtra(p.imagenesExtra),
                    ingredientes,
                    agregados,
                    agregadosPrimarios: agregados.filter(a => a.grupo === 1),
                    agregadosSecundarios: agregados.filter(a => a.grupo === 2),
                    variantes: variantes.filter(v => v.grupo === 1),
                    variantesSecundarias: variantes.filter(v => v.grupo === 2),
                    gruposVariantesExtra: gruposVariantesExtra(variantes, p.titulosVariantesExtra),
                }
            })
        )

        return c.json({
            success: true,
            data: {
                sala: {
                    id: sala[0].id,
                    nombre: sala[0].nombre,
                    token: sala[0].token,
                    restauranteId: sala[0].restauranteId,
                },
                productos,
                restaurante: {
                    ...restaurante[0],
                    avisosWhatsappClienteEnabled,
                    whatsappVinculadoPedidos: !avisosWhatsappClienteEnabled && await todasLasLineasVinculadas(db, sala[0].restauranteId!).catch(() => false),
                },
            }
        }, 200)
    } catch (error) {
        console.error('Error joining sala:', error)
        return c.json({ success: false, message: 'Error al unirse a la sala' }, 500)
    }
})

publicRoute.post('/sala/create', zValidator('json', createSalaSchema), async (c) => {
    const db = drizzle(pool)
    const { restauranteId, nombreCliente } = c.req.valid('json')
    // Desde un sitio de Páginas sólo se crean salas de su propio local.
    const restauranteDelSitio = restauranteDeOrigenPaginas(c.req.header('Origin'))
    if (restauranteDelSitio && restauranteDelSitio !== restauranteId) {
        return c.json({ success: false, message: 'No disponible desde este sitio', code: 'sitio_sin_permiso' }, 403)
    }

    try {
        const token = UUID.create().toString()

        // Create the sala with the client's name or a default name
        const sala = await db.insert(SalaTable).values({
            nombre: `Pedido de ${nombreCliente.trim().slice(0, 80)}`,
            restauranteId,
            token
        })

        return c.json({
            message: 'Sala creada correctamente',
            success: true,
            data: {
                id: Number(sala[0].insertId),
                token
            }
        }, 201)
    } catch (error) {
        console.error('Error creating sala:', error)
        return c.json({ message: 'Error creating sala', error: (error as Error).message }, 500)
    }
})

const validarDescuentoSchema = z.object({
    restauranteId: z.number().int().positive(),
    codigo: z.string().min(1).max(50).transform((v) => v.toUpperCase().trim()),
    totalCarrito: z.number().finite().min(0),
    tipoPedido: z.enum(['delivery', 'takeaway']).optional(),
    costoEnvio: z.number().finite().min(0).optional(),
})

publicRoute.post('/descuentos/validar', zValidator('json', validarDescuentoSchema), async (c) => {
    const db = drizzle(pool)
    const { restauranteId, codigo, totalCarrito, tipoPedido, costoEnvio } = c.req.valid('json')

    try {
        const [restauranteExistente] = await db
            .select({ id: RestauranteTable.id })
            .from(RestauranteTable)
            .where(eq(RestauranteTable.id, restauranteId))
            .limit(1)

        if (!restauranteExistente) {
            return c.json({ success: false, message: 'Restaurante no encontrado' }, 404)
        }

        const [cupon] = await db
            .select()
            .from(CodigoDescuentoTable)
            .where(
                and(
                    eq(CodigoDescuentoTable.restauranteId, restauranteId),
                    eq(CodigoDescuentoTable.codigo, codigo)
                )
            )
            .limit(1)

        if (!cupon) {
            return c.json({ success: false, message: 'Código no encontrado' }, 200)
        }

        const esCuponGrowth = cupon.codigo.startsWith('CRECE-') || cupon.codigo.startsWith('GROWTH-') || cupon.codigo.startsWith('VOLVE')
        if (!esCuponGrowth) {
            if (!(await tieneModuloActivo(db, restauranteId, MODULE_KEYS.CODIGOS_DESCUENTO))) {
                return c.json({ success: false, message: 'Este local no tiene habilitados los códigos de descuento' }, 200)
            }
        }
        if (!cupon.activo) {
            return c.json({ success: false, message: 'Este código ya no está activo' }, 200)
        }

        const ahora = new Date()
        if (cupon.fechaInicio && new Date(cupon.fechaInicio) > ahora) {
            return c.json({ success: false, message: 'Este código aún no está vigente' }, 200)
        }
        if (cupon.fechaFin && new Date(cupon.fechaFin) < ahora) {
            return c.json({ success: false, message: 'Este código ha expirado' }, 200)
        }

        if (cupon.limiteUsos !== null && (cupon.usosActuales || 0) >= cupon.limiteUsos) {
            return c.json({ success: false, message: 'Este código alcanzó su límite de usos' }, 200)
        }

        const beneficio = calcularBeneficioCupon(cupon, { total: totalCarrito, tipoPedido, costoEnvio })
        if (beneficio.error) return c.json({ success: false, message: beneficio.error }, 200)
        const montoDescuento = beneficio.montoDescuento!
        const totalConDescuento = Math.max(0, totalCarrito - montoDescuento)

        return c.json({
            success: true,
            data: {
                codigoDescuentoId: cupon.id,
                codigo: cupon.codigo,
                tipo: cupon.tipo,
                montoDescuento: montoDescuento.toFixed(2),
                totalConDescuento: totalConDescuento.toFixed(2),
            },
        }, 200)
    } catch (error) {
        console.error('Error validando descuento:', error)
        return c.json({ success: false, message: 'Error al validar el código' }, 500)
    }
})

const createDeliverySchema = z.object({
    restauranteId: z.number().int().positive(),
    // Con `zonaEspecialId` la dirección no se pide: el pedido va a la puerta del
    // country/barrio cerrado y sólo se valida la zona en el servidor.
    direccion: z.string().min(5).optional(),
    zonaEspecialId: z.number().int().positive().optional(),
    lat: z.number().optional(),
    lng: z.number().optional(),
    nombreCliente: z.string().optional(),
    telefono: z.string().optional(),
    notas: z.string().optional(),
    // `nullish` y no `optional`: los storefronts serializan campos opcionales sin
    // valor como `null` (el checkout pre-cargado de una micro-campaña envía
    // `metodoPago: null`), y `optional` rechaza `null` con un 400 sin log.
    metodoPago: z.string().nullish(),
    codigoDescuentoId: z.number().int().positive().optional(),
    canjeEnvioGratis: z.boolean().optional().default(false),
    canjeDescuento: z.boolean().optional().default(false),
    notificarWhatsapp: z.boolean().optional().default(false),
    horarioProgramado: z.string().max(20).optional(),
    grupal: z.boolean().optional().default(false),
    // Campos aditivos de Growth. Los storefronts instalados que no los envían
    // siguen creando pedidos exactamente igual.
    visitorId: z.string().trim().min(1).max(64).optional(),
    sesionUuid: z.string().trim().min(1).max(64).optional(),
    campaniaSlug: z.string().trim().min(1).max(191).optional(),
    campanaId: z.number().int().positive().optional(),
    recetaToken: z.string().trim().min(1).max(512).optional(),
    items: z.array(z.object({
        productoId: z.number().int().positive(),
        varianteId: z.number().int().positive().optional(),
        varianteSecundariaId: z.number().int().positive().optional(),
        variantesExtraIds: z.array(z.number().int().positive()).max(20).optional(),
        cantidad: z.number().int().positive().default(1),
        ingredientesExcluidos: z.array(z.number().int().positive()).optional(),
        agregados: z.array(z.object({
            id: z.number().int().positive(),
            nombre: z.string(),
            precio: z.string()
        })).optional(),
        esCanjePuntos: z.boolean().optional().default(false),
        clienteNombre: z.string().optional(),
        clienteTelefono: z.string().optional(),
        clienteId: z.number().int().positive().optional(),
        nota: z.string().trim().max(500).optional(),
    })).min(1)
})

publicRoute.post('/delivery/create', zValidator('json', createDeliverySchema), async (c) => {
    const db = drizzle(pool)
    const { restauranteId, direccion, zonaEspecialId, lat, lng, nombreCliente, telefono, notas, metodoPago, codigoDescuentoId, canjeEnvioGratis, canjeDescuento, items, notificarWhatsapp, horarioProgramado, grupal, visitorId, sesionUuid, campaniaSlug, campanaId, recetaToken } = c.req.valid('json')

    try {
        const [deliveryCheck] = await db.select({
            deliveryEnabled: RestauranteTable.deliveryEnabled,
            direccionSoloTexto: RestauranteTable.direccionSoloTexto,
            envioCobraCadeteria: RestauranteTable.envioCobraCadeteria,
            envioCoordinarFueraZona: RestauranteTable.envioCoordinarFueraZona,
            envioCoordinarRadioKm: RestauranteTable.envioCoordinarRadioKm,
            direccionLat: RestauranteTable.direccionLat,
            direccionLng: RestauranteTable.direccionLng,
        })
            .from(RestauranteTable).where(eq(RestauranteTable.id, restauranteId)).limit(1)
        if (deliveryCheck && deliveryCheck.deliveryEnabled === false) {
            return c.json({ message: 'El delivery no está disponible en este momento', success: false }, 400)
        }

        // Zona especial: la dirección se reemplaza por el nombre del country y el
        // fee/ventana salen de la zona configurada. Sin `zonaEspecialId` sigue el
        // flujo normal con Google Maps o dirección escrita.
        let zonaEspecialSeleccionada: typeof ZonaEspecialTable.$inferSelect | null = null
        if (zonaEspecialId) {
            const [zona] = await db
                .select()
                .from(ZonaEspecialTable)
                .where(and(
                    eq(ZonaEspecialTable.id, zonaEspecialId),
                    eq(ZonaEspecialTable.restauranteId, restauranteId),
                    eq(ZonaEspecialTable.activa, true),
                ))
                .limit(1)
            if (!zona) {
                return c.json({ message: 'La zona especial elegida no está disponible', success: false }, 400)
            }
            if (!(await tieneModuloActivo(db, restauranteId, MODULE_KEYS.AVISOS_AUTOMATICOS_WHATSAPP))) {
                return c.json({ message: 'Las zonas especiales no están habilitadas en este local', success: false }, 400)
            }
            let zonasEspecialesHabilitadas = false
            let permitirPrePedidos = false
            try {
                const [cfgZona] = await db
                    .select({
                        habilitadas: RestauranteTable.zonasEspecialesHabilitadas,
                        permitir: RestauranteTable.permitirPrePedidosZonasEspeciales,
                    })
                    .from(RestauranteTable)
                    .where(eq(RestauranteTable.id, restauranteId))
                    .limit(1)
                zonasEspecialesHabilitadas = cfgZona?.habilitadas === true
                permitirPrePedidos = cfgZona?.permitir === true
            } catch (error) {
                console.error('Error leyendo la configuración de zona especial:', error)
            }
            if (!zonasEspecialesHabilitadas) {
                return c.json({ message: 'Las zonas especiales están desactivadas en este local', success: false }, 400)
            }
            const abierto = await localAbiertoAhora(db, restauranteId)
            const decision = puedePedirZonaEspecial(zona, {
                pedidosPreOrdenadosHabilitados: permitirPrePedidos,
                localCerrado: !abierto,
            })
            if (!decision.permitido) {
                return c.json({
                    message: decision.motivo === 'fuera_de_ventana'
                        ? `Los pre-pedidos para este country se toman ${decision.ventana?.etiqueta.replace(/^(\S)/, (l) => l.toLowerCase()) ?? 'en su día de reparto'}.`
                        : decision.motivo === 'local_cerrado'
                            ? 'El local está cerrado y todavía no habilitó los pre-pedidos.'
                            : 'La zona especial no está disponible en este momento.',
                    success: false,
                }, 400)
            }
            zonaEspecialSeleccionada = zona
        } else {
            if (deliveryCheck && !deliveryCheck.direccionSoloTexto && !deliveryCheck.envioCobraCadeteria && (lat === undefined || lng === undefined)) {
                return c.json({ message: 'Seleccioná una dirección válida de Google Maps', success: false }, 400)
            }
            if (!direccion || direccion.trim().length < 5) {
                return c.json({ message: 'Ingresá una dirección de entrega', success: false }, 400)
            }
        }

        // Local pausado por suscripción (Claim Flow · Tarea 8): la tienda está "cerrada
        // temporalmente" y no toma pedidos nuevos. Defensa server-side (bundles cliente viejos
        // no conocen el flag `pausadoPorSuscripcion` y podrían intentar crear el pedido igual).
        if (await estaPausadoPorSuscripcion(db, restauranteId)) {
            return c.json({ message: 'El local no está recibiendo pedidos en este momento', success: false }, 400)
        }

        // La zona especial ya trae su propia ventana horaria: no compite con las
        // franjas de "pedidos programados" del local.
        if (!zonaEspecialSeleccionada) {
            const errorHorarioProgramado = await validarHorarioProgramadoObligatorio(db, restauranteId, horarioProgramado)
            if (errorHorarioProgramado) {
                return c.json({ message: errorHorarioProgramado, success: false }, 400)
            }
        }

        const uniqueProductosIds = [...new Set(items.map(i => i.productoId))]
        const productosRaw = await db.select().from(ProductoTable).where(and(
            inArray(ProductoTable.id, uniqueProductosIds),
            eq(ProductoTable.restauranteId, restauranteId), isNull(ProductoTable.eventoSucursalId)
        ))
        const puntosRows = await db.select().from(ProductoPuntosTable).where(inArray(ProductoPuntosTable.productoId, uniqueProductosIds))
        const puntosMap = new Map(puntosRows.map(pp => [pp.productoId, pp]))

        if (productosRaw.length !== uniqueProductosIds.length) {
            return c.json({ message: 'Algunos productos no fueron encontrados', success: false }, 400)
        }

        // Extras e ingredientes contra la carta: el nombre y el precio de cada extra salen de la
        // base, nunca del request (lib/opciones-pedido.ts). Desde acá, `items` ya está normalizado.
        const opcionesItems = resolverOpcionesItems(
            items,
            await leerOpcionesCarta(db, restauranteId, uniqueProductosIds),
            new Map(productosRaw.map(p => [p.id, p.nombre])),
        )
        if (!opcionesItems.ok) {
            return c.json({ message: opcionesItems.error, success: false }, 400)
        }
        items.forEach((item, i) => Object.assign(item, opcionesItems.opciones[i]))

        const productosMap = new Map(productosRaw.map(p => [p.id, { producto: p, puntos: puntosMap.get(p.id) ?? null }]))
        const marketingCampanaId = await resolverCampanaPedidoExplicita(db, restauranteId, campanaId, campaniaSlug)
        if ((campanaId || campaniaSlug) && marketingCampanaId == null) {
            return c.json({ message: 'La campaña del pedido no es válida', success: false }, 400)
        }
        const ofertaCampana = await resolverOfertaProductoCampana(db, restauranteId, campaniaSlug)

        const uniqueVariantesIds = [...new Set(items.map(i => i.varianteId).filter(Boolean))] as number[];
        const uniqueVariantesSecundariasIds = [...new Set(items.map(i => i.varianteSecundariaId).filter(Boolean))] as number[];
        let variantesMap = new Map();
        if (uniqueVariantesIds.length > 0) {
            const variantesRaw = await db.select().from(VarianteProductoTable).where(inArray(VarianteProductoTable.id, uniqueVariantesIds));
            variantesMap = new Map(variantesRaw.filter(v => v.grupo === 1).map(v => [v.id, v]));
        }
        let variantesSecundariasMap = new Map();
        if (uniqueVariantesSecundariasIds.length > 0) {
            const rows = await db.select().from(VarianteProductoTable).where(inArray(VarianteProductoTable.id, uniqueVariantesSecundariasIds));
            variantesSecundariasMap = new Map(rows.filter(v => v.grupo === 2).map(v => [v.id, v]));
        }
        const opcionesRequeridas = await db.select({ productoId: VarianteProductoTable.productoId, grupo: VarianteProductoTable.grupo })
            .from(VarianteProductoTable)
            .where(and(inArray(VarianteProductoTable.productoId, uniqueProductosIds), eq(VarianteProductoTable.activo, true)))
        const requierenPrimaria = new Set(opcionesRequeridas.filter(v => v.grupo === 1).map(v => v.productoId))
        const requierenSecundaria = new Set(opcionesRequeridas.filter(v => v.grupo === 2).map(v => v.productoId))
        const opcionesExtraPorProducto = new Map<number, Array<typeof VarianteProductoTable.$inferSelect>>()
        for (const v of await db.select().from(VarianteProductoTable).where(and(
            inArray(VarianteProductoTable.productoId, uniqueProductosIds), gte(VarianteProductoTable.grupo, PRIMER_GRUPO_EXTRA), eq(VarianteProductoTable.activo, true),
        ))) opcionesExtraPorProducto.set(v.productoId, [...(opcionesExtraPorProducto.get(v.productoId) ?? []), v])
        const variantesExtraPorItem = new Map<object, VarianteExtraElegida[]>()
        const adicionalExtra = (item: object) => (variantesExtraPorItem.get(item) ?? []).reduce((suma, v) => suma + v.precio, 0)

        let total = 0
        let montoDescuentoCampana = 0
        let puntosGanados = 0;
        let puntosUsados = 0;

        for (const item of items) {
            const row = productosMap.get(item.productoId)!
            if (requierenPrimaria.has(item.productoId) && !item.varianteId) {
                return c.json({ message: 'Debés elegir una variante del producto', success: false }, 400)
            }
            if (requierenSecundaria.has(item.productoId) && !item.varianteSecundariaId) {
                return c.json({ message: 'Debés elegir la segunda variante del producto', success: false }, 400)
            }
            if (item.varianteId && variantesMap.get(item.varianteId)?.productoId !== item.productoId) {
                return c.json({ message: 'La variante no pertenece al producto', success: false }, 400)
            }
            if (item.varianteSecundariaId && variantesSecundariasMap.get(item.varianteSecundariaId)?.productoId !== item.productoId) {
                return c.json({ message: 'La segunda variante no pertenece al producto', success: false }, 400)
            }
            const extra = resolverVariantesExtra(opcionesExtraPorProducto.get(item.productoId) ?? [], item.variantesExtraIds, { exigirTodos: true })
            if (!extra.ok) return c.json({ message: extra.error, success: false }, 400)
            variantesExtraPorItem.set(item, extra.elegidas)
            if (row.producto.soloCanjePuntos && !item.esCanjePuntos) {
                return c.json({ message: 'Este producto sólo se puede canjear por puntos', success: false }, 400)
            }
            if (item.esCanjePuntos) {
                // La variante elegida puede tener su propio costo (lib/puntos-variantes.ts).
                const costoCanje = puntosCanjeVariante(row.puntos?.puntosNecesarios, item.varianteId ? variantesMap.get(item.varianteId) : null)
                if (costoCanje <= 0) {
                    return c.json({ message: 'El producto no es canjeable por puntos', success: false }, 400)
                }
                puntosUsados += costoCanje * item.cantidad
            } else {
                let precioBase = parseFloat(row.producto.precio)
                if (item.varianteId && variantesMap.has(item.varianteId)) {
                    precioBase = parseFloat(variantesMap.get(item.varianteId).precio)
                }
                if (item.varianteSecundariaId && variantesSecundariasMap.has(item.varianteSecundariaId)) {
                    precioBase += parseFloat(variantesSecundariasMap.get(item.varianteSecundariaId).precio)
                }
                precioBase += adicionalExtra(item)
                const descuentoPct = isDiscountActive(row.producto.descuento || 0, row.producto.descuentoFechaInicio, row.producto.descuentoFechaFin)
                    ? row.producto.descuento || 0 : 0
                const precioOferta = aplicarOfertaProducto(precioBase, descuentoPct, item.productoId, ofertaCampana)
                precioBase = precioOferta.precioFinal
                montoDescuentoCampana += precioOferta.descuentoAtribuibleCampana * item.cantidad

                // Sumar el precio de los agregados
                if (item.agregados && item.agregados.length > 0) {
                    for (const ag of item.agregados) {
                        precioBase += parseFloat(ag.precio)
                    }
                }

                total += precioBase * item.cantidad
                if (row.puntos) {
                    puntosGanados += row.puntos.puntosGanados * item.cantidad
                }
            }
        }

        const resRestaurante = await db.select({
            deliveryFee: RestauranteTable.deliveryFee,
            cucuruApiKey: RestauranteTable.cucuruApiKey,
            cucuruCollectorId: RestauranteTable.cucuruCollectorId,
            cucuruConfigurado: RestauranteTable.cucuruConfigurado,
            cucuruEnabled: RestauranteTable.cucuruEnabled,
            transferenciaAlias: RestauranteTable.transferenciaAlias,
            proveedorPago: RestauranteTable.proveedorPago,
            taloClientId: RestauranteTable.taloClientId,
            taloClientSecret: RestauranteTable.taloClientSecret,
            taloUserId: RestauranteTable.taloUserId,
            username: RestauranteTable.username,
            id: RestauranteTable.id,
            mpConnected: RestauranteTable.mpConnected,
            mpPublicKey: RestauranteTable.mpPublicKey,
            cardsPaymentsEnabled: RestauranteTable.cardsPaymentsEnabled,
            metodosPagoConfig: RestauranteTable.metodosPagoConfig,
            nombre: RestauranteTable.nombre,
            notificarClientesWhatsapp: RestauranteTable.notificarClientesWhatsapp,
            modoConfirmacionManual: RestauranteTable.modoConfirmacionManual,
        }).from(RestauranteTable).where(eq(RestauranteTable.id, restauranteId)).limit(1)

        // --- Lógica de zonas de delivery ---
        let deliveryFeeAplicado = 0
        let zonaNombre: string | null = null
        let pedidoSucursalId: number | null = null
        // Fuera de todas las zonas pero en la ciudad, con «Coordinar el envío» prendido.
        let envioACoordinar = false
        // Con zona especial no hay polígono ni dirección: la entrega es en la
        // puerta del country y el nombre de la zona ocupa el lugar de la dirección.
        const direccionEntrega = zonaEspecialSeleccionada
            ? `Country · ${zonaEspecialSeleccionada.nombre}`.slice(0, 255)
            : direccion!.trim()
        // En countries el horario de la zona es para pre-pedir, no de entrega: la
        // entrega se avisa por WhatsApp cuando el pedido está en camino.
        const horarioEntregaFinal = zonaEspecialSeleccionada ? null : horarioProgramado

        if (zonaEspecialSeleccionada) {
            deliveryFeeAplicado = parseFloat(zonaEspecialSeleccionada.precio)
            zonaNombre = zonaEspecialSeleccionada.nombre
        } else {
            // 1. Buscar zonas configuradas para este restaurante
            const zonasDelivery = await db.select().from(ZonaDeliveryTable)
                .where(eq(ZonaDeliveryTable.restauranteId, restauranteId))

            // Con dirección escrita (envío fijo) las zonas guardadas no cuentan: se cobra el costo fijo.
            // Si el envío lo cobra la cadetería, la tienda no cobra nada (ni zonas ni costo fijo).
            const cobraCadeteria = deliveryCheck?.envioCobraCadeteria === true
            const usaZonas = !deliveryCheck?.direccionSoloTexto && !cobraCadeteria
            if (usaZonas && zonasDelivery.length > 0 && lat !== undefined && lng !== undefined) {
                // Hay zonas configuradas → validar que el punto caiga en alguna
                const zonaMatch = findZoneForPoint({ lat, lng }, zonasDelivery)

                if (!zonaMatch && puedeCoordinarEnvio(deliveryCheck, { lat, lng })) {
                    // El envío no se cobra acá: el local acuerda el precio por WhatsApp.
                    envioACoordinar = true
                    deliveryFeeAplicado = 0
                    zonaNombre = ZONA_NOMBRE_COORDINAR
                } else if (!zonaMatch) {
                    return c.json({
                        message: 'Lo sentimos, tu ubicación está fuera de nuestra área de delivery.',
                        success: false,
                        code: 'FUERA_DE_ZONA'
                    }, 400)
                } else {
                    if (zonaMatch.sucursalId) {
                        const [sc] = await db
                            .select({ activo: SucursalTable.activo })
                            .from(SucursalTable)
                            .where(and(eq(SucursalTable.id, zonaMatch.sucursalId), sucursalPublica(restauranteId)))
                            .limit(1)
                        if (!sc || !sc.activo) {
                            return c.json({
                                message: 'El local de esta zona no está disponible en este momento.',
                                success: false,
                                code: 'FUERA_DE_ZONA'
                            }, 400)
                        }
                    }

                    deliveryFeeAplicado = parseFloat(zonaMatch.precio)
                    zonaNombre = zonaMatch.nombre
                    pedidoSucursalId = zonaMatch.sucursalId ?? null
                }
            } else if (!cobraCadeteria && resRestaurante.length > 0 && resRestaurante[0].deliveryFee) {
                // Fallback: usar deliveryFee global del restaurante
                deliveryFeeAplicado = parseFloat(resRestaurante[0].deliveryFee)
            }
        }

        const sistemaPuntosModuloActivo = await tieneModuloActivo(db, restauranteId, MODULE_KEYS.PUNTOS_CLIENTES)
        const configPuntos = sistemaPuntosModuloActivo ? await obtenerConfiguracionPuntos(db, restauranteId) : null
        const sistemaPuntosActivo = Boolean(sistemaPuntosModuloActivo && configPuntos?.activo)

        const puntosUsadosProductos = puntosUsados
        // Base del bonus de puntos: subtotal de productos, antes del canje de puntos y del cupón.
        const totalProductosParaBonus = Math.max(0, total)
        let puntosUsadosEnvio = 0
        let puntosUsadosDescuento = 0
        let descuentoPuntosEnvio = 0
        let descuentoPuntosDinero = 0
        const tiposCanje: string[] = []
        if (puntosUsadosProductos > 0) tiposCanje.push('producto')

        if (sistemaPuntosActivo && configPuntos) {
            // Canje por Envío Gratis
            if (canjeEnvioGratis && configPuntos.permitirCanjeEnvioGratis && deliveryFeeAplicado > 0) {
                puntosUsadosEnvio = configPuntos.puntosEnvioGratis
                descuentoPuntosEnvio = deliveryFeeAplicado
                deliveryFeeAplicado = 0
                tiposCanje.push('envio')
            }

            // Canje por Descuento en Dinero o Porcentaje
            if (canjeDescuento && configPuntos.permitirCanjeDescuento) {
                const montoMinimoReq = parseFloat(configPuntos.descuentoMontoMinimo || '0')
                if (total >= montoMinimoReq) {
                    let descPuntos = 0
                    if (configPuntos.descuentoTipo === 'porcentaje') {
                        descPuntos = total * (parseFloat(configPuntos.descuentoValor) / 100)
                        const tope = parseFloat(configPuntos.descuentoTope || '0')
                        if (tope > 0) descPuntos = Math.min(descPuntos, tope)
                    } else {
                        descPuntos = parseFloat(configPuntos.descuentoValor || '0')
                    }
                    descuentoPuntosDinero = Math.min(descPuntos, total)
                    puntosUsadosDescuento = configPuntos.descuentoPuntosCosto
                    total = Math.max(0, total - descuentoPuntosDinero)
                    tiposCanje.push('descuento')
                }
            }

            puntosUsados = puntosUsadosProductos + puntosUsadosEnvio + puntosUsadosDescuento

            // Calcular puntos ganados según configuración
            const puntosMapParaCalculo = new Map<number, { puntosGanados: number; puntosNecesarios: number }>()
            for (const [prodId, data] of productosMap.entries()) {
                if (data.puntos) {
                    puntosMapParaCalculo.set(prodId, {
                        puntosGanados: Number(data.puntos.puntosGanados || 0),
                        puntosNecesarios: Number(data.puntos.puntosNecesarios || 0),
                    })
                }
            }
            puntosGanados = calcularPuntosGanados(configPuntos, total, items, puntosMapParaCalculo)
        } else {
            puntosGanados = 0
            if (puntosUsados > 0 || canjeEnvioGratis || canjeDescuento) {
                return c.json({ message: 'El sistema de puntos está inactivo', success: false }, 400)
            }
        }

        total += deliveryFeeAplicado

        const perfilCliente = await db.transaction((tx) => resolverClienteParaPedido(tx, {
            restauranteId, nombre: nombreCliente, telefono,
        }))
        const clienteId = perfilCliente?.id ?? null

        // Bonus de puntos de una campaña o de un link personal. Se valida acá y se acredita
        // recién cuando el pedido se cobra; el navegador no puede inflar el monto.
        const bonusPuntos = await resolverBonusPuntosPedido(db, {
            restauranteId,
            clienteId,
            totalProductos: totalProductosParaBonus,
            marketingCampanaId,
            recetaToken,
        })

        if (puntosUsados > (perfilCliente?.puntos ?? 0)) {
            return c.json({ message: 'Puntos insuficientes para realizar el canje', success: false }, 400)
        }

        const puntosCanjeTipo = tiposCanje.length > 1 ? 'mixto' : (tiposCanje[0] ?? null)
        const descuentoPuntosTotal = descuentoPuntosEnvio + descuentoPuntosDinero

        let montoDescuento = 0
        let codigoDescuentoIdFinal: number | null = null
        if (codigoDescuentoId) {
            if (bonusPuntos.puntos > 0) {
                return c.json({ message: 'Los puntos extra no se combinan con un cupón. Quitá el cupón para sumar los puntos.', success: false }, 400)
            }
            const [cupon] = await db.select().from(CodigoDescuentoTable).where(eq(CodigoDescuentoTable.id, codigoDescuentoId)).limit(1)
            if (!cupon || cupon.restauranteId !== restauranteId) {
                return c.json({ message: 'Código de descuento inválido', success: false }, 400)
            }
            const esCuponGrowth = cupon.codigo.startsWith('CRECE-') || cupon.codigo.startsWith('GROWTH-') || cupon.codigo.startsWith('VOLVE')
            if (!esCuponGrowth && !(await tieneModuloActivo(db, restauranteId, MODULE_KEYS.CODIGOS_DESCUENTO))) {
                return c.json({ message: 'Este local no tiene habilitados los códigos de descuento', success: false }, 400)
            }
            const ahoraCupon = new Date()
            if (!cupon.activo || (cupon.fechaInicio && new Date(cupon.fechaInicio) > ahoraCupon) || (cupon.fechaFin && new Date(cupon.fechaFin) < ahoraCupon)) {
                return c.json({ message: 'El código de descuento no está vigente', success: false }, 400)
            }
            const beneficio = calcularBeneficioCupon(cupon, { total, tipoPedido: 'delivery', costoEnvio: deliveryFeeAplicado })
            if (beneficio.error) return c.json({ message: beneficio.error, success: false }, 400)
            montoDescuento = beneficio.montoDescuento!
            const updateResult = await db.update(CodigoDescuentoTable)
                .set({ usosActuales: sql`${CodigoDescuentoTable.usosActuales} + 1` })
                .where(
                    and(
                        eq(CodigoDescuentoTable.id, codigoDescuentoId),
                        eq(CodigoDescuentoTable.activo, true),
                        or(
                            isNull(CodigoDescuentoTable.limiteUsos),
                            lt(CodigoDescuentoTable.usosActuales, CodigoDescuentoTable.limiteUsos)
                        )
                    )
                )
            if (updateResult[0].affectedRows === 0) {
                return c.json({ message: 'El cupón ya no es válido o alcanzó su límite de usos', success: false }, 400)
            }
            total = Math.max(0, total - montoDescuento)
            codigoDescuentoIdFinal = codigoDescuentoId
        }

        const rDel = resRestaurante[0]!
        const [mercadopagoActivoDel, taloActivoDel] = await Promise.all([
            tieneModuloActivo(db, restauranteId, MODULE_KEYS.MERCADOPAGO),
            tieneModuloActivo(db, restauranteId, MODULE_KEYS.TALO),
        ])
        const pagoRowDel = rowToPagoRow({ ...rDel, mercadopagoHabilitado: mercadopagoActivoDel, taloHabilitado: taloActivoDel })
        const resolvedDel = resolverMetodoPagoPedido(metodoPago ?? null, pagoRowDel)
        if (resolvedDel.error || !resolvedDel.metodo) {
            return c.json({ message: resolvedDel.error || 'Método de pago no disponible', success: false }, 400)
        }
        const metodoPagoEfectivoDelivery = resolvedDel.metodo

        const contieneProductoPromocionado = ofertaCampana != null
            && items.some((item) => !item.esCanjePuntos && item.productoId === ofertaCampana.productoId)
        if (!await consumirCupoOfertaProducto(db, ofertaCampana, contieneProductoPromocionado)) {
            return c.json({ message: 'La promoción alcanzó su límite o ya no está vigente', success: false }, 400)
        }
        const montoDescuentoTotal = montoDescuento + montoDescuentoCampana

        const nuevoPedido = await db.insert(PedidoUnificadoTable).values({
            restauranteId,
            clienteId: clienteId || null,
            marketingCampanaId,
            tipo: 'delivery',
            sucursalId: pedidoSucursalId,
            direccion: direccionEntrega,
            // Aditivo: no se nombra la columna en pedidos normales para que un
            // deploy sin la migración de zonas especiales siga creando pedidos.
            ...(zonaEspecialSeleccionada ? { zonaEspecialId: zonaEspecialSeleccionada.id } : {}),
            ...(envioACoordinar ? { envioACoordinar: true } : {}),
            latitud: lat !== undefined ? lat.toString() : null,
            longitud: lng !== undefined ? lng.toString() : null,
            nombreCliente: nombreCliente || null,
            telefono: telefono || null,
            notas: notas || null,
            metodoPago: metodoPagoEfectivoDelivery,
            // Efectivo / transferencia manual se cobran contra entrega: el pedido nace
            // pagado (no hay webhook que lo acredite ni botón de cobrar en el panel).
            pagado: isMetodoManualVerificable(metodoPagoEfectivoDelivery),
            estado: 'pending',
            total: total.toFixed(2),
            codigoDescuentoId: codigoDescuentoIdFinal,
            montoDescuento: montoDescuentoTotal.toFixed(2),
            notificarWhatsapp: notificarWhatsapp || false,
            horarioProgramado: horarioEntregaFinal || null,
            deliveryFee: deliveryFeeAplicado.toFixed(2),
            puntosGanados,
            puntosUsados,
            puntosBonus: bonusPuntos.puntos,
            puntosBonusOrigen: bonusPuntos.origen,
            puntosBonusClave: bonusPuntos.clave,
            puntosCanjeTipo,
            descuentoPuntos: descuentoPuntosTotal.toFixed(2),
            grupal: grupal || false,
        })

        const pedidoId = Number(nuevoPedido[0].insertId)

        if (clienteId && puntosUsados > 0) {
            const motivoCanje = tiposCanje.length > 1
                ? `Canje combinado en pedido #${pedidoId}`
                : tiposCanje[0] === 'envio'
                ? `Canje de envío gratis en pedido #${pedidoId}`
                : tiposCanje[0] === 'descuento'
                ? `Canje de descuento en pedido #${pedidoId}`
                : `Canje de producto en pedido #${pedidoId}`

            await db.transaction(async (tx) => {
                await registrarTransaccionPuntos(tx, {
                    restauranteId,
                    clienteId,
                    pedidoUnificadoId: pedidoId,
                    tipo: (tiposCanje[0] ? `canje_${tiposCanje[0]}` : 'canje_producto') as any,
                    puntos: -puntosUsados,
                    motivo: motivoCanje,
                })
            })
        }

        if (isMetodoManualVerificable(metodoPagoEfectivoDelivery) && (puntosGanados > 0 || bonusPuntos.puntos > 0)) {
            void acreditarPuntosPedidoAprobado(db, pedidoId).catch((err) =>
                console.error('Error acreditando puntos pedido manual:', err)
            )
        }

        // Motor de Recompra · regla sagrada: si el cliente pidió, sale YA de la cola de recupero
        // (nada peor que un "te extrañamos" a quien acaba de pedir). Best-effort, no frena el pedido.
        if (clienteId) { salirDeColaPorPedido(db, restauranteId, clienteId).catch(() => {}) }

        const participantClientIds = new Map<string, number>()
        if (clienteId && telefono?.trim()) {
            if (nombreCliente?.trim()) {
                participantClientIds.set(`${nombreCliente.trim()}:${telefono.trim()}`, clienteId)
            }
            participantClientIds.set(telefono.trim(), clienteId)
        }

        for (const item of items) {
            const itemNombre = item.clienteNombre?.trim() || nombreCliente?.trim()
            const itemTel = item.clienteTelefono?.trim() || (itemNombre === nombreCliente?.trim() ? telefono?.trim() : null)
            if (itemTel && itemNombre) {
                const key = `${itemNombre}:${itemTel}`
                if (!participantClientIds.has(key)) {
                    try {
                        const perfil = await db.transaction((tx) => resolverClienteParaPedido(tx, {
                            restauranteId,
                            nombre: itemNombre,
                            telefono: itemTel,
                        }))
                        if (perfil?.id) {
                            participantClientIds.set(key, perfil.id)
                            participantClientIds.set(itemTel, perfil.id)
                            salirDeColaPorPedido(db, restauranteId, perfil.id).catch(() => {})
                        }
                    } catch (err) {
                        console.error('Error resolviendo participante delivery:', err)
                    }
                }
            }
        }

        for (const item of items) {
            const row = productosMap.get(item.productoId)!
            let precioUnitario = item.esCanjePuntos ? '0.00' : row.producto.precio
            if (!item.esCanjePuntos) {
                let precioVal = parseFloat(row.producto.precio)
                if (item.varianteId && variantesMap.has(item.varianteId)) {
                    precioVal = parseFloat(variantesMap.get(item.varianteId).precio)
                }
                if (item.varianteSecundariaId && variantesSecundariasMap.has(item.varianteSecundariaId)) {
                    precioVal += parseFloat(variantesSecundariasMap.get(item.varianteSecundariaId).precio)
                }
                precioVal += adicionalExtra(item)
                const descuentoPct = isDiscountActive(row.producto.descuento || 0, row.producto.descuentoFechaInicio, row.producto.descuentoFechaFin)
                    ? row.producto.descuento || 0 : 0
                precioVal = aplicarOfertaProducto(precioVal, descuentoPct, item.productoId, ofertaCampana).precioFinal
                if (item.agregados && item.agregados.length > 0) {
                    for (const ag of item.agregados) {
                        precioVal += parseFloat(ag.precio)
                    }
                }
                precioUnitario = precioVal.toFixed(2)
            }
            const itemNombre = item.clienteNombre?.trim() || null
            const itemTelefono = item.clienteTelefono?.trim() || (itemNombre && itemNombre === nombreCliente?.trim() ? telefono?.trim() || null : null)
            let itemClienteId: number | null = item.clienteId || null
            if (!itemClienteId && itemTelefono) {
                itemClienteId = (itemNombre ? participantClientIds.get(`${itemNombre}:${itemTelefono}`) : null)
                    || participantClientIds.get(itemTelefono)
                    || (itemTelefono === telefono?.trim() ? clienteId : null)
                    || null
            }

            await db.insert(ItemPedidoUnificadoTable).values({
                pedidoId,
                productoId: item.productoId,
                varianteId: item.varianteId || null,
                varianteNombre: item.varianteId && variantesMap.has(item.varianteId) ? variantesMap.get(item.varianteId).nombre : null,
                varianteSecundariaId: item.varianteSecundariaId || null,
                varianteSecundariaNombre: item.varianteSecundariaId && variantesSecundariasMap.has(item.varianteSecundariaId) ? variantesSecundariasMap.get(item.varianteSecundariaId).nombre : null,
                variantesExtra: variantesExtraPorItem.get(item)?.length ? variantesExtraPorItem.get(item) : null,
                cantidad: item.cantidad,
                precioUnitario,
                ingredientesExcluidos: item.ingredientesExcluidos?.length ? item.ingredientesExcluidos : null,
                agregados: item.agregados?.length ? item.agregados : null,
                nota: row.producto.permiteNota ? (item.nota?.trim() || null) : null,
                esCanjePuntos: item.esCanjePuntos || false,
                clienteNombre: itemNombre,
                clienteTelefono: itemTelefono,
                clienteId: itemClienteId,
            })
        }

        let cuentaCucuru = null;
        let cuentaTalo: { cvu: string; alias: string } | null = null;
        const provDel = proveedorTransferenciaDinamica(metodoPagoEfectivoDelivery, pagoRowDel)
        if (provDel === 'talo' && resRestaurante[0]?.taloClientId && resRestaurante[0]?.taloClientSecret && resRestaurante[0]?.taloUserId) {
            try {
                const taloRes = await crearPagoTalo({
                    restauranteId,
                    total,
                    pedidoId: pedidoId.toString(),
                    talo_client_id: resRestaurante[0].taloClientId,
                    talo_client_secret: resRestaurante[0].taloClientSecret,
                    talo_user_id: resRestaurante[0].taloUserId,
                });
                cuentaTalo = { cvu: taloRes.cvu, alias: taloRes.alias };
            } catch (error) {
                console.error('[Talo] Error al crear pago para pedido delivery #' + pedidoId + ':', error);
            }
        } else if (provDel === 'cucuru' && resRestaurante[0]?.cucuruConfigurado) {
            try {
                cuentaCucuru = await asignarAliasAPedido({
                    db,
                    restaurante: resRestaurante[0],
                    pedidoId,
                    slug: resRestaurante[0].username!,
                    tipoPedido: 'delivery'
                });
            } catch (error) {
                console.error("❌ Error asignando CVU/Alias de Cucuru:", error);
            }
        }

        // Persistir Growth antes del primer upsert por WebSocket: así el
        // Dashboard recibe el pedido ya etiquetado con su campaña.
        const atribucionMarketing = await atribuirPedidoMarketingBestEffort(db, {
            restauranteId, pedidoUnificadoId: pedidoId, clienteId,
            visitorId, sesionUuid, campaniaSlug, campanaId: marketingCampanaId, recetaToken,
        })

        const waitToPay = debeEsperarWebhookParaNotificar(metodoPagoEfectivoDelivery)
        try {
            const restaurante = await db.select({
                whatsappEnabled: RestauranteTable.whatsappEnabled,
                whatsappNumber: RestauranteTable.whatsappNumber,
                nombre: RestauranteTable.nombre,
                notificarClientesWhatsapp: RestauranteTable.notificarClientesWhatsapp,
            }).from(RestauranteTable).where(eq(RestauranteTable.id, restauranteId)).limit(1);

            let whatsappLocalNumber: string | null = null
            if (pedidoSucursalId) {
                const [scWa] = await db
                    .select({
                        whatsappEnabled: SucursalTable.whatsappEnabled,
                        whatsappNumber: SucursalTable.whatsappNumber,
                    })
                    .from(SucursalTable)
                    .where(and(
                        eq(SucursalTable.id, pedidoSucursalId),
                        eq(SucursalTable.restauranteId, restauranteId),
                    ))
                    .limit(1)
                if (scWa?.whatsappEnabled && scWa?.whatsappNumber) {
                    whatsappLocalNumber = scWa.whatsappNumber
                }
            }
            if (!whatsappLocalNumber && restaurante[0]?.whatsappEnabled && restaurante[0]?.whatsappNumber) {
                whatsappLocalNumber = restaurante[0].whatsappNumber
            }

            if (whatsappLocalNumber && !waitToPay) {
                const orderItemsForWa = items.map(item => {
                    const row = productosMap.get(item.productoId)!;
                    return {
                        name: item.esCanjePuntos ? `${row.producto.nombre} (Canje Puntos)` : row.producto.nombre,
                        quantity: item.cantidad
                    };
                });

                if (deliveryFeeAplicado > 0) {
                    orderItemsForWa.push({
                        name: zonaNombre ? `Delivery (${zonaNombre})` : 'Delivery',
                        quantity: 1
                    });
                }

                console.log("⏳ Iniciando envío de WhatsApp a:", whatsappLocalNumber);
                sendOrderWhatsApp(c, {
                    restauranteId,
                    phone: whatsappLocalNumber,
                    customerName: nombreCliente || 'Cliente no especificado',
                    address: direccionEntrega || 'Sin dirección',
                    total: metodoPagoEfectivoDelivery ? `${total.toFixed(2)} (${metodoPagoEfectivoDelivery})` : total.toFixed(2),
                    items: orderItemsForWa,
                    orderId: pedidoId.toString(),
                    horarioProgramado: horarioProgramado || null,
                }).catch(err => {
                    console.error("❌ Error en envío de WhatsApp en background:", err);
                });
            }
        } catch (error) {
            console.error("❌ Error obteniendo datos del restaurante para WhatsApp:", error);
        }

        if (!waitToPay) {
            // Aviso automático al cliente (pago confirmado). Va por `notificarClientePagoConfirmado`,
            // que aplica el gate del módulo de Avisos: sin él el cliente usa el botón manual wa.me.
            // Además resuelve las credenciales de Meta del local (marca propia) y registra el mensaje.
            if (telefono) {
                notificarClientePagoConfirmado(c, { restauranteId, pedidoId }).catch(err => {
                    console.error("❌ Error en envío de WhatsApp al cliente en background:", err);
                });
            }

            wsManager.notifyAdmins(restauranteId, {
                id: `notif-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
                tipo: 'NUEVO_PEDIDO_PENDIENTE_PAGO',
                mesaId: 0,
                mesaNombre: 'Delivery',
                mensaje: `Pedido pendiente de verificación de pago`,
                detalles: `${nombreCliente || 'Cliente'} - $${total.toFixed(2)} · ${metodoPagoEfectivoDelivery}`,
                timestamp: new Date().toISOString(),
                leida: false,
                pedidoId: pedidoId
            })
            await emitirEventoPedido(db, {
                restauranteId,
                pedidoId,
                tipo: 'delivery',
                sucursalId: pedidoSucursalId ?? null,
                event: 'upsert',
                reason: 'created',
                shouldPrint: !waitToPay
            })
        }

        return c.json({
            message: 'Pedido de delivery creado correctamente',
            success: true,
            data: {
                id: pedidoId,
                direccion: direccionEntrega,
                zonaEspecialId: zonaEspecialSeleccionada?.id ?? null,
                zonaEspecialNombre: zonaEspecialSeleccionada?.nombre ?? null,
                nombreCliente,
                telefono,
                total: total.toFixed(2),
                estado: 'pending',
                // Aditivo: el checkout de Páginas muestra los puntos y el medio de pago
                // en la pantalla de éxito sin volver a consultar el pedido.
                metodoPago: metodoPagoEfectivoDelivery,
                puntosGanados,
                puntosUsados,
                puntosBonus: bonusPuntos.puntos,
                aliasDinamico: cuentaCucuru?.alias || cuentaTalo?.alias || null,
                cvuDinamico: cuentaCucuru?.accountNumber || cuentaTalo?.cvu || null,
                deliveryFee: deliveryFeeAplicado.toFixed(2),
                zonaNombre,
                envioACoordinar,
                sucursalId: pedidoSucursalId,
                // Campo aditivo para clientes nuevos. Los bundles viejos siguen
                // usando el WhatsApp general del restaurante.
                whatsappDestino: await whatsappPropioDeSucursal(db, restauranteId, pedidoSucursalId),
                transferenciaAliasDestino: await aliasTransferenciaDeSucursal(db, restauranteId, pedidoSucursalId),
                horarioProgramado: horarioEntregaFinal || null,
                // Diagnóstico aditivo para storefronts nuevos; no altera el
                // contrato que consumen las versiones instaladas.
                marketingAttribution: marketingCampanaId != null ? 'atribuido' : (atribucionMarketing?.estado ?? 'sin_tracking'),
                marketingCampanaId,
            }
        }, 201)
    } catch (error) {
        console.error('Error creating public delivery:', error)
        return c.json({ message: 'Error creating delivery', error: (error as Error).message }, 500)
    }
})

const createTakeawaySchema = z.object({
    restauranteId: z.number().int().positive(),
    sucursalId: z.number().int().positive().optional(),
    nombreCliente: z.string().optional(),
    telefono: z.string().optional(),
    notas: z.string().optional(),
    // `nullish` y no `optional`: los storefronts serializan campos opcionales sin
    // valor como `null` (el checkout pre-cargado de una micro-campaña envía
    // `metodoPago: null`), y `optional` rechaza `null` con un 400 sin log.
    metodoPago: z.string().nullish(),
    codigoDescuentoId: z.number().int().positive().optional(),
    canjeDescuento: z.boolean().optional().default(false),
    notificarWhatsapp: z.boolean().optional().default(false),
    horarioProgramado: z.string().max(20).optional(),
    grupal: z.boolean().optional().default(false),
    visitorId: z.string().trim().min(1).max(64).optional(),
    sesionUuid: z.string().trim().min(1).max(64).optional(),
    campaniaSlug: z.string().trim().min(1).max(191).optional(),
    campanaId: z.number().int().positive().optional(),
    recetaToken: z.string().trim().min(1).max(512).optional(),
    items: z.array(z.object({
        productoId: z.number().int().positive(),
        varianteId: z.number().int().positive().optional(),
        varianteSecundariaId: z.number().int().positive().optional(),
        variantesExtraIds: z.array(z.number().int().positive()).max(20).optional(),
        cantidad: z.number().int().positive().default(1),
        ingredientesExcluidos: z.array(z.number().int().positive()).optional(),
        agregados: z.array(z.object({
            id: z.number().int().positive(),
            nombre: z.string(),
            precio: z.string()
        })).optional(),
        esCanjePuntos: z.boolean().optional().default(false),
        clienteNombre: z.string().optional(),
        clienteTelefono: z.string().optional(),
        clienteId: z.number().int().positive().optional(),
        nota: z.string().trim().max(500).optional(),
    })).min(1)
})

publicRoute.post('/takeaway/create', zValidator('json', createTakeawaySchema), async (c) => {
    const db = drizzle(pool)
    const { restauranteId, sucursalId, nombreCliente, telefono, notas, metodoPago, codigoDescuentoId, canjeDescuento, items, notificarWhatsapp, horarioProgramado, grupal, visitorId, sesionUuid, campaniaSlug, campanaId, recetaToken } = c.req.valid('json')

    try {
        const [takeawayCheck] = await db.select({ takeawayEnabled: RestauranteTable.takeawayEnabled })
            .from(RestauranteTable).where(eq(RestauranteTable.id, restauranteId)).limit(1)
        if (takeawayCheck && takeawayCheck.takeawayEnabled === false) {
            return c.json({ message: 'El take away no está disponible en este momento', success: false }, 400)
        }

        // Local pausado por suscripción (Claim Flow · Tarea 8): tienda "cerrada temporalmente",
        // no toma pedidos nuevos. Defensa server-side (ver /delivery/create).
        if (await estaPausadoPorSuscripcion(db, restauranteId)) {
            return c.json({ message: 'El local no está recibiendo pedidos en este momento', success: false }, 400)
        }

        const errorHorarioProgramado = await validarHorarioProgramadoObligatorio(db, restauranteId, horarioProgramado)
        if (errorHorarioProgramado) {
            return c.json({ message: errorHorarioProgramado, success: false }, 400)
        }

        const uniqueProductosIds = [...new Set(items.map(i => i.productoId))]
        const productosRaw = await db.select().from(ProductoTable).where(and(
            inArray(ProductoTable.id, uniqueProductosIds),
            eq(ProductoTable.restauranteId, restauranteId), isNull(ProductoTable.eventoSucursalId)
        ))
        const puntosRows = await db.select().from(ProductoPuntosTable).where(inArray(ProductoPuntosTable.productoId, uniqueProductosIds))
        const puntosMap = new Map(puntosRows.map(pp => [pp.productoId, pp]))

        if (productosRaw.length !== uniqueProductosIds.length) {
            return c.json({ message: 'Algunos productos no fueron encontrados', success: false }, 400)
        }

        // Extras e ingredientes contra la carta: el nombre y el precio de cada extra salen de la
        // base, nunca del request (lib/opciones-pedido.ts). Desde acá, `items` ya está normalizado.
        const opcionesItems = resolverOpcionesItems(
            items,
            await leerOpcionesCarta(db, restauranteId, uniqueProductosIds),
            new Map(productosRaw.map(p => [p.id, p.nombre])),
        )
        if (!opcionesItems.ok) {
            return c.json({ message: opcionesItems.error, success: false }, 400)
        }
        items.forEach((item, i) => Object.assign(item, opcionesItems.opciones[i]))

        const productosMap = new Map(productosRaw.map(p => [p.id, { producto: p, puntos: puntosMap.get(p.id) ?? null }]))
        const marketingCampanaId = await resolverCampanaPedidoExplicita(db, restauranteId, campanaId, campaniaSlug)
        if ((campanaId || campaniaSlug) && marketingCampanaId == null) {
            return c.json({ message: 'La campaña del pedido no es válida', success: false }, 400)
        }
        const ofertaCampana = await resolverOfertaProductoCampana(db, restauranteId, campaniaSlug)

        const uniqueVariantesIds = [...new Set(items.map(i => i.varianteId).filter(Boolean))] as number[];
        const uniqueVariantesSecundariasIds = [...new Set(items.map(i => i.varianteSecundariaId).filter(Boolean))] as number[];
        let variantesMap = new Map();
        if (uniqueVariantesIds.length > 0) {
            const variantesRaw = await db.select().from(VarianteProductoTable).where(inArray(VarianteProductoTable.id, uniqueVariantesIds));
            variantesMap = new Map(variantesRaw.filter(v => v.grupo === 1).map(v => [v.id, v]));
        }
        let variantesSecundariasMap = new Map();
        if (uniqueVariantesSecundariasIds.length > 0) {
            const rows = await db.select().from(VarianteProductoTable).where(inArray(VarianteProductoTable.id, uniqueVariantesSecundariasIds));
            variantesSecundariasMap = new Map(rows.filter(v => v.grupo === 2).map(v => [v.id, v]));
        }
        const opcionesRequeridas = await db.select({ productoId: VarianteProductoTable.productoId, grupo: VarianteProductoTable.grupo })
            .from(VarianteProductoTable)
            .where(and(inArray(VarianteProductoTable.productoId, uniqueProductosIds), eq(VarianteProductoTable.activo, true)))
        const requierenPrimaria = new Set(opcionesRequeridas.filter(v => v.grupo === 1).map(v => v.productoId))
        const requierenSecundaria = new Set(opcionesRequeridas.filter(v => v.grupo === 2).map(v => v.productoId))
        const opcionesExtraPorProducto = new Map<number, Array<typeof VarianteProductoTable.$inferSelect>>()
        for (const v of await db.select().from(VarianteProductoTable).where(and(
            inArray(VarianteProductoTable.productoId, uniqueProductosIds), gte(VarianteProductoTable.grupo, PRIMER_GRUPO_EXTRA), eq(VarianteProductoTable.activo, true),
        ))) opcionesExtraPorProducto.set(v.productoId, [...(opcionesExtraPorProducto.get(v.productoId) ?? []), v])
        const variantesExtraPorItem = new Map<object, VarianteExtraElegida[]>()
        const adicionalExtra = (item: object) => (variantesExtraPorItem.get(item) ?? []).reduce((suma, v) => suma + v.precio, 0)

        let total = 0
        let montoDescuentoCampanaTk = 0
        let puntosGanados = 0;
        let puntosUsados = 0;

        for (const item of items) {
            const row = productosMap.get(item.productoId)!
            if (requierenPrimaria.has(item.productoId) && !item.varianteId) {
                return c.json({ message: 'Debés elegir una variante del producto', success: false }, 400)
            }
            if (requierenSecundaria.has(item.productoId) && !item.varianteSecundariaId) {
                return c.json({ message: 'Debés elegir la segunda variante del producto', success: false }, 400)
            }
            if (item.varianteId && variantesMap.get(item.varianteId)?.productoId !== item.productoId) {
                return c.json({ message: 'La variante no pertenece al producto', success: false }, 400)
            }
            if (item.varianteSecundariaId && variantesSecundariasMap.get(item.varianteSecundariaId)?.productoId !== item.productoId) {
                return c.json({ message: 'La segunda variante no pertenece al producto', success: false }, 400)
            }
            const extra = resolverVariantesExtra(opcionesExtraPorProducto.get(item.productoId) ?? [], item.variantesExtraIds, { exigirTodos: true })
            if (!extra.ok) return c.json({ message: extra.error, success: false }, 400)
            variantesExtraPorItem.set(item, extra.elegidas)
            if (row.producto.soloCanjePuntos && !item.esCanjePuntos) {
                return c.json({ message: 'Este producto sólo se puede canjear por puntos', success: false }, 400)
            }
            if (item.esCanjePuntos) {
                // La variante elegida puede tener su propio costo (lib/puntos-variantes.ts).
                const costoCanje = puntosCanjeVariante(row.puntos?.puntosNecesarios, item.varianteId ? variantesMap.get(item.varianteId) : null)
                if (costoCanje <= 0) {
                    return c.json({ message: 'El producto no es canjeable por puntos', success: false }, 400)
                }
                puntosUsados += costoCanje * item.cantidad
            } else {
                let precioBase = parseFloat(row.producto.precio)
                if (item.varianteId && variantesMap.has(item.varianteId)) {
                    precioBase = parseFloat(variantesMap.get(item.varianteId).precio)
                }
                if (item.varianteSecundariaId && variantesSecundariasMap.has(item.varianteSecundariaId)) {
                    precioBase += parseFloat(variantesSecundariasMap.get(item.varianteSecundariaId).precio)
                }
                precioBase += adicionalExtra(item)
                const descuentoPctTk = isDiscountActive(row.producto.descuento || 0, row.producto.descuentoFechaInicio, row.producto.descuentoFechaFin)
                    ? row.producto.descuento || 0 : 0
                const precioOferta = aplicarOfertaProducto(precioBase, descuentoPctTk, item.productoId, ofertaCampana)
                precioBase = precioOferta.precioFinal
                montoDescuentoCampanaTk += precioOferta.descuentoAtribuibleCampana * item.cantidad

                // Sumar el precio de los agregados
                if (item.agregados && item.agregados.length > 0) {
                    for (const ag of item.agregados) {
                        precioBase += parseFloat(ag.precio)
                    }
                }

                total += precioBase * item.cantidad
                if (row.puntos) {
                    puntosGanados += row.puntos.puntosGanados * item.cantidad
                }
            }
        }

        const resRestaurante = await db.select({
            cucuruApiKey: RestauranteTable.cucuruApiKey,
            cucuruCollectorId: RestauranteTable.cucuruCollectorId,
            cucuruConfigurado: RestauranteTable.cucuruConfigurado,
            cucuruEnabled: RestauranteTable.cucuruEnabled,
            transferenciaAlias: RestauranteTable.transferenciaAlias,
            proveedorPago: RestauranteTable.proveedorPago,
            taloClientId: RestauranteTable.taloClientId,
            taloClientSecret: RestauranteTable.taloClientSecret,
            taloUserId: RestauranteTable.taloUserId,
            username: RestauranteTable.username,
            id: RestauranteTable.id,
            mpConnected: RestauranteTable.mpConnected,
            mpPublicKey: RestauranteTable.mpPublicKey,
            cardsPaymentsEnabled: RestauranteTable.cardsPaymentsEnabled,
            metodosPagoConfig: RestauranteTable.metodosPagoConfig,
            nombre: RestauranteTable.nombre,
            notificarClientesWhatsapp: RestauranteTable.notificarClientesWhatsapp,
            modoConfirmacionManual: RestauranteTable.modoConfirmacionManual,
        }).from(RestauranteTable).where(eq(RestauranteTable.id, restauranteId)).limit(1)
        const sistemaPuntosModuloActivo = await tieneModuloActivo(db, restauranteId, MODULE_KEYS.PUNTOS_CLIENTES)
        const configPuntos = sistemaPuntosModuloActivo ? await obtenerConfiguracionPuntos(db, restauranteId) : null
        const sistemaPuntosActivo = Boolean(sistemaPuntosModuloActivo && configPuntos?.activo)

        const puntosUsadosProductos = puntosUsados
        // Base del bonus de puntos: subtotal de productos, antes del canje de puntos y del cupón.
        const totalProductosParaBonus = Math.max(0, total)
        let puntosUsadosDescuento = 0
        let descuentoPuntosDinero = 0
        const tiposCanje: string[] = []
        if (puntosUsadosProductos > 0) tiposCanje.push('producto')

        if (sistemaPuntosActivo && configPuntos) {
            // Canje por Descuento en Dinero o Porcentaje
            if (canjeDescuento && configPuntos.permitirCanjeDescuento) {
                const montoMinimoReq = parseFloat(configPuntos.descuentoMontoMinimo || '0')
                if (total >= montoMinimoReq) {
                    let descPuntos = 0
                    if (configPuntos.descuentoTipo === 'porcentaje') {
                        descPuntos = total * (parseFloat(configPuntos.descuentoValor) / 100)
                        const tope = parseFloat(configPuntos.descuentoTope || '0')
                        if (tope > 0) descPuntos = Math.min(descPuntos, tope)
                    } else {
                        descPuntos = parseFloat(configPuntos.descuentoValor || '0')
                    }
                    descuentoPuntosDinero = Math.min(descPuntos, total)
                    puntosUsadosDescuento = configPuntos.descuentoPuntosCosto
                    total = Math.max(0, total - descuentoPuntosDinero)
                    tiposCanje.push('descuento')
                }
            }

            puntosUsados = puntosUsadosProductos + puntosUsadosDescuento

            // Calcular puntos ganados según configuración
            const puntosMapParaCalculo = new Map<number, { puntosGanados: number; puntosNecesarios: number }>()
            for (const [prodId, data] of productosMap.entries()) {
                if (data.puntos) {
                    puntosMapParaCalculo.set(prodId, {
                        puntosGanados: Number(data.puntos.puntosGanados || 0),
                        puntosNecesarios: Number(data.puntos.puntosNecesarios || 0),
                    })
                }
            }
            puntosGanados = calcularPuntosGanados(configPuntos, total, items, puntosMapParaCalculo)
        } else {
            puntosGanados = 0
            if (puntosUsados > 0 || canjeDescuento) {
                return c.json({ message: 'El sistema de puntos está inactivo', success: false }, 400)
            }
        }

        const perfilCliente = await db.transaction((tx) => resolverClienteParaPedido(tx, {
            restauranteId, nombre: nombreCliente, telefono,
        }))
        const clienteId = perfilCliente?.id ?? null

        // Bonus de puntos de una campaña o de un link personal. Se valida acá y se acredita
        // recién cuando el pedido se cobra; el navegador no puede inflar el monto.
        const bonusPuntos = await resolverBonusPuntosPedido(db, {
            restauranteId,
            clienteId,
            totalProductos: totalProductosParaBonus,
            marketingCampanaId,
            recetaToken,
        })

        if (puntosUsados > (perfilCliente?.puntos ?? 0)) {
            return c.json({ message: 'Puntos insuficientes para realizar el canje', success: false }, 400)
        }

        const puntosCanjeTipo = tiposCanje.length > 1 ? 'mixto' : (tiposCanje[0] ?? null)
        const descuentoPuntosTotal = descuentoPuntosDinero

        let montoDescuentoTk = 0
        let codigoDescuentoIdFinalTk: number | null = null
        if (codigoDescuentoId) {
            if (bonusPuntos.puntos > 0) {
                return c.json({ message: 'Los puntos extra no se combinan con un cupón. Quitá el cupón para sumar los puntos.', success: false }, 400)
            }
            const [cupon] = await db.select().from(CodigoDescuentoTable).where(eq(CodigoDescuentoTable.id, codigoDescuentoId)).limit(1)
            if (!cupon || cupon.restauranteId !== restauranteId) {
                return c.json({ message: 'Código de descuento inválido', success: false }, 400)
            }
            const esCuponGrowth = cupon.codigo.startsWith('CRECE-') || cupon.codigo.startsWith('GROWTH-') || cupon.codigo.startsWith('VOLVE')
            if (!esCuponGrowth && !(await tieneModuloActivo(db, restauranteId, MODULE_KEYS.CODIGOS_DESCUENTO))) {
                return c.json({ message: 'Este local no tiene habilitados los códigos de descuento', success: false }, 400)
            }
            const ahoraCupon = new Date()
            if (!cupon.activo || (cupon.fechaInicio && new Date(cupon.fechaInicio) > ahoraCupon) || (cupon.fechaFin && new Date(cupon.fechaFin) < ahoraCupon)) {
                return c.json({ message: 'El código de descuento no está vigente', success: false }, 400)
            }
            const beneficio = calcularBeneficioCupon(cupon, { total, tipoPedido: 'takeaway' })
            if (beneficio.error) return c.json({ message: beneficio.error, success: false }, 400)
            montoDescuentoTk = beneficio.montoDescuento!
            const updateResult = await db.update(CodigoDescuentoTable)
                .set({ usosActuales: sql`${CodigoDescuentoTable.usosActuales} + 1` })
                .where(
                    and(
                        eq(CodigoDescuentoTable.id, codigoDescuentoId),
                        eq(CodigoDescuentoTable.activo, true),
                        or(
                            isNull(CodigoDescuentoTable.limiteUsos),
                            lt(CodigoDescuentoTable.usosActuales, CodigoDescuentoTable.limiteUsos)
                        )
                    )
                )
            if (updateResult[0].affectedRows === 0) {
                return c.json({ message: 'El cupón ya no es válido o alcanzó su límite de usos', success: false }, 400)
            }
            total = Math.max(0, total - montoDescuentoTk)
            codigoDescuentoIdFinalTk = codigoDescuentoId
        }

        const rTk = resRestaurante[0]!
        const [mercadopagoActivoTk, taloActivoTk] = await Promise.all([
            tieneModuloActivo(db, restauranteId, MODULE_KEYS.MERCADOPAGO),
            tieneModuloActivo(db, restauranteId, MODULE_KEYS.TALO),
        ])
        const pagoRowTk = rowToPagoRow({ ...rTk, mercadopagoHabilitado: mercadopagoActivoTk, taloHabilitado: taloActivoTk })
        const resolvedTk = resolverMetodoPagoPedido(metodoPago ?? null, pagoRowTk)
        if (resolvedTk.error || !resolvedTk.metodo) {
            return c.json({ message: resolvedTk.error || 'Método de pago no disponible', success: false }, 400)
        }
        const metodoPagoEfectivo = resolvedTk.metodo

        const contieneProductoPromocionadoTk = ofertaCampana != null
            && items.some((item) => !item.esCanjePuntos && item.productoId === ofertaCampana.productoId)
        if (!await consumirCupoOfertaProducto(db, ofertaCampana, contieneProductoPromocionadoTk)) {
            return c.json({ message: 'La promoción alcanzó su límite o ya no está vigente', success: false }, 400)
        }
        const montoDescuentoTotalTk = montoDescuentoTk + montoDescuentoCampanaTk

        let pedidoSucursalIdTk: number | null = null
        if (sucursalId != null) {
            const [scRow] = await db
                .select({ id: SucursalTable.id })
                .from(SucursalTable)
                .where(and(
                    eq(SucursalTable.id, sucursalId),
                    sucursalPublica(restauranteId),
                ))
                .limit(1)
            if (!scRow) {
                return c.json({ message: 'Sucursal no encontrada', success: false }, 400)
            }
            pedidoSucursalIdTk = scRow.id
        }

        const nuevoPedido = await db.insert(PedidoUnificadoTable).values({
            restauranteId,
            clienteId: clienteId || null,
            marketingCampanaId,
            tipo: 'takeaway',
            sucursalId: pedidoSucursalIdTk,
            nombreCliente: nombreCliente || null,
            telefono: telefono || null,
            notas: notas || null,
            metodoPago: metodoPagoEfectivo,
            // Efectivo / transferencia manual se cobran contra entrega: el pedido nace
            // pagado (no hay webhook que lo acredite ni botón de cobrar en el panel).
            pagado: isMetodoManualVerificable(metodoPagoEfectivo),
            estado: 'pending',
            total: total.toFixed(2),
            codigoDescuentoId: codigoDescuentoIdFinalTk,
            montoDescuento: montoDescuentoTotalTk.toFixed(2),
            notificarWhatsapp: notificarWhatsapp || false,
            horarioProgramado: horarioProgramado || null,
            deliveryFee: '0.00',
            puntosGanados,
            puntosUsados,
            puntosBonus: bonusPuntos.puntos,
            puntosBonusOrigen: bonusPuntos.origen,
            puntosBonusClave: bonusPuntos.clave,
            puntosCanjeTipo,
            descuentoPuntos: descuentoPuntosTotal.toFixed(2),
            grupal: grupal || false,
        })

        const pedidoId = Number(nuevoPedido[0].insertId)

        if (clienteId && puntosUsados > 0) {
            const motivoCanje = tiposCanje.length > 1
                ? `Canje combinado en pedido #${pedidoId}`
                : tiposCanje[0] === 'descuento'
                ? `Canje de descuento en pedido #${pedidoId}`
                : `Canje de producto en pedido #${pedidoId}`

            await db.transaction(async (tx) => {
                await registrarTransaccionPuntos(tx, {
                    restauranteId,
                    clienteId,
                    pedidoUnificadoId: pedidoId,
                    tipo: (tiposCanje[0] ? `canje_${tiposCanje[0]}` : 'canje_producto') as any,
                    puntos: -puntosUsados,
                    motivo: motivoCanje,
                })
            })
        }

        if (isMetodoManualVerificable(metodoPagoEfectivo) && (puntosGanados > 0 || bonusPuntos.puntos > 0)) {
            void acreditarPuntosPedidoAprobado(db, pedidoId).catch((err) =>
                console.error('Error acreditando puntos pedido manual takeaway:', err)
            )
        }

        // Motor de Recompra · regla sagrada: si el cliente pidió, sale YA de la cola de recupero
        // (nada peor que un "te extrañamos" a quien acaba de pedir). Best-effort, no frena el pedido.
        if (clienteId) { salirDeColaPorPedido(db, restauranteId, clienteId).catch(() => {}) }

        const participantClientIds = new Map<string, number>()
        if (clienteId && telefono?.trim()) {
            if (nombreCliente?.trim()) {
                participantClientIds.set(`${nombreCliente.trim()}:${telefono.trim()}`, clienteId)
            }
            participantClientIds.set(telefono.trim(), clienteId)
        }

        for (const item of items) {
            const itemNombre = item.clienteNombre?.trim() || nombreCliente?.trim()
            const itemTel = item.clienteTelefono?.trim() || (itemNombre === nombreCliente?.trim() ? telefono?.trim() : null)
            if (itemTel && itemNombre) {
                const key = `${itemNombre}:${itemTel}`
                if (!participantClientIds.has(key)) {
                    try {
                        const perfil = await db.transaction((tx) => resolverClienteParaPedido(tx, {
                            restauranteId,
                            nombre: itemNombre,
                            telefono: itemTel,
                        }))
                        if (perfil?.id) {
                            participantClientIds.set(key, perfil.id)
                            participantClientIds.set(itemTel, perfil.id)
                            salirDeColaPorPedido(db, restauranteId, perfil.id).catch(() => {})
                        }
                    } catch (err) {
                        console.error('Error resolviendo participante takeaway:', err)
                    }
                }
            }
        }

        for (const item of items) {
            const row = productosMap.get(item.productoId)!
            let precioUnitario = item.esCanjePuntos ? '0.00' : row.producto.precio
            if (!item.esCanjePuntos) {
                let precioVal = parseFloat(row.producto.precio)
                if (item.varianteId && variantesMap.has(item.varianteId)) {
                    precioVal = parseFloat(variantesMap.get(item.varianteId).precio)
                }
                if (item.varianteSecundariaId && variantesSecundariasMap.has(item.varianteSecundariaId)) {
                    precioVal += parseFloat(variantesSecundariasMap.get(item.varianteSecundariaId).precio)
                }
                precioVal += adicionalExtra(item)
                const descuentoPctItem = isDiscountActive(row.producto.descuento || 0, row.producto.descuentoFechaInicio, row.producto.descuentoFechaFin)
                    ? row.producto.descuento || 0 : 0
                precioVal = aplicarOfertaProducto(precioVal, descuentoPctItem, item.productoId, ofertaCampana).precioFinal
                if (item.agregados && item.agregados.length > 0) {
                    for (const ag of item.agregados) {
                        precioVal += parseFloat(ag.precio)
                    }
                }
                precioUnitario = precioVal.toFixed(2)
            }
            const itemNombre = item.clienteNombre?.trim() || null
            const itemTelefono = item.clienteTelefono?.trim() || (itemNombre && itemNombre === nombreCliente?.trim() ? telefono?.trim() || null : null)
            let itemClienteId: number | null = item.clienteId || null
            if (!itemClienteId && itemTelefono) {
                itemClienteId = (itemNombre ? participantClientIds.get(`${itemNombre}:${itemTelefono}`) : null)
                    || participantClientIds.get(itemTelefono)
                    || (itemTelefono === telefono?.trim() ? clienteId : null)
                    || null
            }

            await db.insert(ItemPedidoUnificadoTable).values({
                pedidoId,
                productoId: item.productoId,
                varianteId: item.varianteId || null,
                varianteNombre: item.varianteId && variantesMap.has(item.varianteId) ? variantesMap.get(item.varianteId).nombre : null,
                varianteSecundariaId: item.varianteSecundariaId || null,
                varianteSecundariaNombre: item.varianteSecundariaId && variantesSecundariasMap.has(item.varianteSecundariaId) ? variantesSecundariasMap.get(item.varianteSecundariaId).nombre : null,
                variantesExtra: variantesExtraPorItem.get(item)?.length ? variantesExtraPorItem.get(item) : null,
                cantidad: item.cantidad,
                precioUnitario,
                ingredientesExcluidos: item.ingredientesExcluidos?.length ? item.ingredientesExcluidos : null,
                agregados: item.agregados?.length ? item.agregados : null,
                nota: row.producto.permiteNota ? (item.nota?.trim() || null) : null,
                esCanjePuntos: item.esCanjePuntos || false,
                clienteNombre: itemNombre,
                clienteTelefono: itemTelefono,
                clienteId: itemClienteId,
            })
        }

        let cuentaCucuru = null;
        let cuentaTalo: { cvu: string; alias: string } | null = null;
        const provTk = proveedorTransferenciaDinamica(metodoPagoEfectivo, pagoRowTk)
        if (provTk === 'talo' && resRestaurante[0]?.taloClientId && resRestaurante[0]?.taloClientSecret && resRestaurante[0]?.taloUserId) {
            try {
                const taloRes = await crearPagoTalo({
                    restauranteId,
                    total,
                    pedidoId: pedidoId.toString(),
                    talo_client_id: resRestaurante[0].taloClientId,
                    talo_client_secret: resRestaurante[0].taloClientSecret,
                    talo_user_id: resRestaurante[0].taloUserId,
                });
                cuentaTalo = { cvu: taloRes.cvu, alias: taloRes.alias };
            } catch (error) {
                console.error('[Talo] Error al crear pago para pedido takeaway #' + pedidoId + ':', error);
            }
        } else if (provTk === 'cucuru' && resRestaurante[0]?.cucuruConfigurado) {
            try {
                console.log(`🛍️ [Takeaway] Asignando CVU Cucuru para pedido #${pedidoId} (restaurante ${restauranteId})`);
                cuentaCucuru = await asignarAliasAPedido({
                    db,
                    restaurante: resRestaurante[0],
                    pedidoId,
                    slug: resRestaurante[0].username!,
                    tipoPedido: 'takeaway'
                });
                console.log(`✅ [Takeaway] CVU asignado: ${cuentaCucuru?.alias} -> pedido #${pedidoId}`);
            } catch (error) {
                console.error("❌ [Takeaway] Error asignando CVU/Alias de Cucuru - el pedido NO recibirá webhook automático:", error);
            }
        }

        // Persistir Growth antes del primer upsert por WebSocket: así el
        // Dashboard recibe el pedido ya etiquetado con su campaña.
        const atribucionMarketing = await atribuirPedidoMarketingBestEffort(db, {
            restauranteId, pedidoUnificadoId: pedidoId, clienteId,
            visitorId, sesionUuid, campaniaSlug, campanaId: marketingCampanaId, recetaToken,
        })

        const waitToPay = debeEsperarWebhookParaNotificar(metodoPagoEfectivo)
        try {
            const restaurante = await db.select({
                whatsappEnabled: RestauranteTable.whatsappEnabled,
                whatsappNumber: RestauranteTable.whatsappNumber,
                nombre: RestauranteTable.nombre,
                notificarClientesWhatsapp: RestauranteTable.notificarClientesWhatsapp,
            }).from(RestauranteTable).where(eq(RestauranteTable.id, restauranteId)).limit(1);

            let whatsappLocalNumber: string | null = null
            if (pedidoSucursalIdTk) {
                const [scWa] = await db
                    .select({
                        whatsappEnabled: SucursalTable.whatsappEnabled,
                        whatsappNumber: SucursalTable.whatsappNumber,
                    })
                    .from(SucursalTable)
                    .where(and(
                        eq(SucursalTable.id, pedidoSucursalIdTk),
                        eq(SucursalTable.restauranteId, restauranteId),
                    ))
                    .limit(1)
                if (scWa?.whatsappEnabled && scWa?.whatsappNumber) {
                    whatsappLocalNumber = scWa.whatsappNumber
                }
            }
            if (!whatsappLocalNumber && restaurante[0]?.whatsappEnabled && restaurante[0]?.whatsappNumber) {
                whatsappLocalNumber = restaurante[0].whatsappNumber
            }

            if (whatsappLocalNumber && !waitToPay) {
                const orderItemsForWa = items.map(item => {
                    const row = productosMap.get(item.productoId)!;
                    return {
                        name: item.esCanjePuntos ? `${row.producto.nombre} (Canje Puntos)` : row.producto.nombre,
                        quantity: item.cantidad
                    };
                });

                console.log("⏳ Iniciando envío de WhatsApp a:", whatsappLocalNumber);
                sendOrderWhatsApp(c, {
                    restauranteId,
                    phone: whatsappLocalNumber,
                    customerName: nombreCliente || 'Cliente no especificado',
                    address: 'Retira en local (Take Away)',
                    total: metodoPagoEfectivo ? `${total.toFixed(2)} (${metodoPagoEfectivo})` : total.toFixed(2),
                    items: orderItemsForWa,
                    orderId: pedidoId.toString(),
                    horarioProgramado: horarioProgramado || null,
                }).catch(err => {
                    console.error("❌ Error en envío de WhatsApp en background:", err);
                });
            }
        } catch (error) {
            console.error("❌ Error obteniendo datos del restaurante para WhatsApp:", error);
        }

        if (!waitToPay) {
            // Aviso automático al cliente (pago confirmado). Va por `notificarClientePagoConfirmado`,
            // que aplica el gate del módulo de Avisos: sin él el cliente usa el botón manual wa.me.
            // Además resuelve las credenciales de Meta del local (marca propia) y registra el mensaje.
            if (telefono) {
                notificarClientePagoConfirmado(c, { restauranteId, pedidoId }).catch(err => {
                    console.error("❌ Error en envío de WhatsApp al cliente en background:", err);
                });
            }

            wsManager.notifyAdmins(restauranteId, {
                id: `notif-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
                tipo: 'NUEVO_PEDIDO_PENDIENTE_PAGO',
                mesaId: 0,
                mesaNombre: 'Take Away',
                mensaje: `Pedido pendiente de verificación de pago`,
                detalles: `${nombreCliente || 'Cliente'} - $${total.toFixed(2)} · ${metodoPagoEfectivo}`,
                timestamp: new Date().toISOString(),
                leida: false,
                pedidoId: pedidoId
            })
            await emitirEventoPedido(db, {
                restauranteId,
                pedidoId,
                tipo: 'takeaway',
                sucursalId: pedidoSucursalIdTk ?? null,
                event: 'upsert',
                reason: 'created',
                shouldPrint: !waitToPay
            })
        }

        return c.json({
            message: 'Pedido de takeaway creado correctamente',
            success: true,
            data: {
                id: pedidoId,
                nombreCliente,
                telefono,
                total: total.toFixed(2),
                estado: 'pending',
                // Aditivo: el checkout de Páginas muestra los puntos y el medio de pago
                // en la pantalla de éxito sin volver a consultar el pedido.
                metodoPago: metodoPagoEfectivo,
                puntosGanados,
                puntosUsados,
                puntosBonus: bonusPuntos.puntos,
                aliasDinamico: cuentaCucuru?.alias || cuentaTalo?.alias || null,
                cvuDinamico: cuentaCucuru?.accountNumber || cuentaTalo?.cvu || null,
                sucursalId: pedidoSucursalIdTk,
                whatsappDestino: await whatsappPropioDeSucursal(db, restauranteId, pedidoSucursalIdTk),
                transferenciaAliasDestino: await aliasTransferenciaDeSucursal(db, restauranteId, pedidoSucursalIdTk),
                horarioProgramado: horarioProgramado || null,
                marketingAttribution: marketingCampanaId != null ? 'atribuido' : (atribucionMarketing?.estado ?? 'sin_tracking'),
                marketingCampanaId,
            }
        }, 201)
    } catch (error) {
        console.error('Error creating public takeaway:', error)
        return c.json({ message: 'Error creating takeaway', error: (error as Error).message }, 500)
    }
})

const setMetodoPagoSchema = z.object({
    metodoPago: z.string().min(1)
})

publicRoute.put('/delivery/:id/metodo-pago', zValidator('json', setMetodoPagoSchema), async (c) => {
    const db = drizzle(pool)
    const id = parseInt(c.req.param('id'))
    const { metodoPago } = c.req.valid('json')

    try {
        const result = await db.update(PedidoUnificadoTable)
            .set({ metodoPago, ...(isMetodoManualVerificable(metodoPago) ? { pagado: true } : {}) })
            .where(and(eq(PedidoUnificadoTable.id, id), eq(PedidoUnificadoTable.tipo, 'delivery')))

        if (result[0].affectedRows === 0) {
            return c.json({ message: 'Pedido no encontrado', success: false }, 404)
        }

        const pedido = await db.select({
            restauranteId: PedidoUnificadoTable.restauranteId,
            sucursalId: PedidoUnificadoTable.sucursalId,
        }).from(PedidoUnificadoTable).where(eq(PedidoUnificadoTable.id, id)).limit(1)
        if (pedido.length > 0 && pedido[0].restauranteId) {
            await emitirEventoPedido(db, {
                restauranteId: pedido[0].restauranteId,
                pedidoId: id,
                tipo: 'delivery',
                sucursalId: pedido[0].sucursalId ?? null,
                event: 'upsert',
                reason: 'updated',
                shouldPrint: false
            })
        }

        return c.json({ message: 'Método de pago actualizado', success: true }, 200)
    } catch (error) {
        return c.json({ message: 'Error', error: (error as Error).message }, 500)
    }
})

publicRoute.put('/takeaway/:id/metodo-pago', zValidator('json', setMetodoPagoSchema), async (c) => {
    const db = drizzle(pool)
    const id = parseInt(c.req.param('id'))
    const { metodoPago } = c.req.valid('json')

    try {
        const result = await db.update(PedidoUnificadoTable)
            .set({ metodoPago, ...(isMetodoManualVerificable(metodoPago) ? { pagado: true } : {}) })
            .where(and(eq(PedidoUnificadoTable.id, id), eq(PedidoUnificadoTable.tipo, 'takeaway')))

        if (result[0].affectedRows === 0) {
            return c.json({ message: 'Pedido no encontrado', success: false }, 404)
        }

        const pedido = await db.select({
            restauranteId: PedidoUnificadoTable.restauranteId,
            sucursalId: PedidoUnificadoTable.sucursalId,
        }).from(PedidoUnificadoTable).where(eq(PedidoUnificadoTable.id, id)).limit(1)
        if (pedido.length > 0 && pedido[0].restauranteId) {
            await emitirEventoPedido(db, {
                restauranteId: pedido[0].restauranteId,
                pedidoId: id,
                tipo: 'takeaway',
                sucursalId: pedido[0].sucursalId ?? null,
                event: 'upsert',
                reason: 'updated',
                shouldPrint: false
            })
        }

        return c.json({ message: 'Método de pago actualizado', success: true }, 200)
    } catch (error) {
        return c.json({ message: 'Error', error: (error as Error).message }, 500)
    }
})

publicRoute.get('/restaurante/:id/cliente/:telefono', async (c) => {
    const db = drizzle(pool)
    const id = parseInt(c.req.param('id'))
    const telefonoRaw = c.req.param('telefono')
    const telNorm = normalizarTelefonoCliente(telefonoRaw)

    try {
        const cliente = await db.select({
            id: ClienteTable.id,
            nombre: ClienteTable.nombre,
            puntos: ClienteTable.puntos
        }).from(ClienteTable).where(
            and(
                eq(ClienteTable.restauranteId, id),
                telNorm
                    ? or(eq(ClienteTable.telefonoNormalizado, telNorm), eq(ClienteTable.telefono, telefonoRaw))
                    : eq(ClienteTable.telefono, telefonoRaw)
            )
        ).limit(1)

        if (cliente.length === 0) {
            return c.json({ message: 'Cliente no encontrado', success: false }, 404)
        }

        return c.json({ message: 'Cliente encontrado', success: true, data: cliente[0] }, 200)
    } catch (error) {
        console.error('Error getting client:', error)
        return c.json({ message: 'Error', error: (error as Error).message }, 500)
    }
})

// Geocodifica la dirección escrita en el checkout de Páginas. El sitio no carga Google Maps:
// manda el texto y recibe coordenadas para consultar la zona con `check-zona`.
const limitarGeocodificacion = crearLimitador(30, 60_000)
publicRoute.post('/restaurante/:id/geocodificar', async (c) => {
    const restauranteId = parseInt(c.req.param('id'), 10)
    if (isNaN(restauranteId)) return c.json({ success: false, message: 'Local inválido' }, 400)
    const ip = c.req.header('CF-Connecting-IP') ?? c.req.header('X-Forwarded-For')?.split(',')[0]?.trim() ?? 'local'
    if (!limitarGeocodificacion(ip)) return c.json({ success: false, message: 'Demasiadas búsquedas; probá en un minuto.' }, 429)
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null
    const direccion = typeof body?.direccion === 'string' ? body.direccion.trim() : ''
    if (direccion.length < 5) return c.json({ success: false, message: 'Ingresá una dirección más completa.' }, 400)
    try {
        const db = drizzle(pool)
        const [local] = await db.select({ id: RestauranteTable.id, lat: RestauranteTable.direccionLat, lng: RestauranteTable.direccionLng })
            .from(RestauranteTable).where(eq(RestauranteTable.id, restauranteId)).limit(1)
        if (!local) return c.json({ success: false, message: 'Local no encontrado' }, 404)
        // Prioriza la ciudad del local: sin esto "Espora 811" puede caer en otra provincia.
        const lat = Number(local.lat)
        const lng = Number(local.lng)
        const cerca = local.lat && local.lng && Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null
        const resultado = await geocodificarDireccion(direccion, cerca)
        if (!resultado.success) return c.json({ success: false, message: resultado.error }, 200)
        return c.json({
            success: true,
            data: { lat: resultado.lat, lng: resultado.lng, direccion: resultado.direccion },
        }, 200, { 'Cache-Control': 'no-store' })
    } catch (error) {
        console.error('Error geocodificando dirección:', error)
        return c.json({ success: false, message: 'No pudimos verificar la dirección.' }, 500)
    }
})

/** Coordenadas del local para sesgar la búsqueda: sin esto "Espora 811" puede caer en otra provincia. */
async function ubicacionDelLocal(restauranteId: number) {
    const db = drizzle(pool)
    const [local] = await db.select({ id: RestauranteTable.id, lat: RestauranteTable.direccionLat, lng: RestauranteTable.direccionLng })
        .from(RestauranteTable).where(eq(RestauranteTable.id, restauranteId)).limit(1)
    if (!local) return null
    const lat = Number(local.lat)
    const lng = Number(local.lng)
    return { cerca: local.lat && local.lng && Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null }
}

// Autocompletado de dirección del checkout de Páginas: el sitio no carga Google Maps, así que
// pide las sugerencias acá mientras el cliente escribe y después elige una (como el widget de
// Places de las tiendas propias). Ver `services/direcciones.ts`.
const limitarSugerencias = crearLimitador(150, 60_000)
const limitarEleccion = crearLimitador(40, 60_000)
const ipDe = (c: { req: { header: (n: string) => string | undefined } }) =>
    c.req.header('CF-Connecting-IP') ?? c.req.header('X-Forwarded-For')?.split(',')[0]?.trim() ?? 'local'

publicRoute.get('/restaurante/:id/direcciones', async (c) => {
    const restauranteId = parseInt(c.req.param('id'), 10)
    if (isNaN(restauranteId)) return c.json({ success: false, message: 'Local inválido' }, 400)
    if (!limitarSugerencias(ipDe(c))) return c.json({ success: false, message: 'Demasiadas búsquedas; probá en un minuto.' }, 429)
    const texto = (c.req.query('q') ?? '').trim()
    if (texto.length < 3) return c.json({ success: true, data: [] }, 200)
    try {
        const local = await ubicacionDelLocal(restauranteId)
        if (!local) return c.json({ success: false, message: 'Local no encontrado' }, 404)
        const resultado = await sugerirDirecciones(texto, local.cerca, c.req.query('sesion'))
        if (!resultado.success) return c.json({ success: false, message: resultado.error }, 200)
        return c.json({ success: true, data: resultado.data }, 200, { 'Cache-Control': 'no-store' })
    } catch (error) {
        console.error('Error sugiriendo direcciones:', error)
        return c.json({ success: false, message: 'No pudimos buscar la dirección.' }, 500)
    }
})

publicRoute.post('/restaurante/:id/direcciones/elegir', async (c) => {
    const restauranteId = parseInt(c.req.param('id'), 10)
    if (isNaN(restauranteId)) return c.json({ success: false, message: 'Local inválido' }, 400)
    if (!limitarEleccion(ipDe(c))) return c.json({ success: false, message: 'Demasiadas búsquedas; probá en un minuto.' }, 429)
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null
    const id = typeof body?.id === 'string' ? body.id : ''
    const sesion = typeof body?.sesion === 'string' ? body.sesion : null
    const texto = typeof body?.texto === 'string' ? body.texto.trim().slice(0, 200) : ''
    try {
        const resultado = await elegirDireccion(id, sesion)
        if (!resultado.success) return c.json({ success: false, message: resultado.error }, 200)
        return c.json({
            success: true,
            data: { ...resultado.data, direccion: resultado.data.direccion || texto },
        }, 200, { 'Cache-Control': 'no-store' })
    } catch (error) {
        console.error('Error ubicando dirección:', error)
        return c.json({ success: false, message: 'No pudimos ubicar la dirección.' }, 500)
    }
})

// Check delivery zone for a given lat/lng (public, no auth needed)
publicRoute.get('/restaurante/:id/check-zona', async (c) => {
    const db = drizzle(pool)
    const restauranteId = parseInt(c.req.param('id'), 10)
    const lat = parseFloat(c.req.query('lat') || '')
    const lng = parseFloat(c.req.query('lng') || '')

    if (isNaN(restauranteId) || isNaN(lat) || isNaN(lng)) {
        return c.json({ success: false, message: 'Parámetros inválidos' }, 400)
    }

    try {
        const zonasDelivery = await db.select().from(ZonaDeliveryTable)
            .where(eq(ZonaDeliveryTable.restauranteId, restauranteId))

        if (zonasDelivery.length === 0) {
            // No zones configured — fallback to global deliveryFee
            const resRestaurante = await db.select({
                deliveryFee: RestauranteTable.deliveryFee
            }).from(RestauranteTable).where(eq(RestauranteTable.id, restauranteId)).limit(1)

            const fee = resRestaurante.length > 0 && resRestaurante[0].deliveryFee
                ? resRestaurante[0].deliveryFee
                : '0.00'

            return c.json({
                success: true,
                tieneZonas: false,
                deliveryFee: fee,
                zonaNombre: null
            }, 200)
        }

        // Zones exist — check if point is in any
        const zonaMatch = findZoneForPoint({ lat, lng }, zonasDelivery)

        if (!zonaMatch) {
            const [local] = await db.select({
                envioCoordinarFueraZona: RestauranteTable.envioCoordinarFueraZona,
                envioCoordinarRadioKm: RestauranteTable.envioCoordinarRadioKm,
                direccionLat: RestauranteTable.direccionLat,
                direccionLng: RestauranteTable.direccionLng,
            }).from(RestauranteTable).where(eq(RestauranteTable.id, restauranteId)).limit(1)
            if (puedeCoordinarEnvio(local, { lat, lng })) {
                // Fuera de las zonas pero en la ciudad: se puede pedir y el envío se acuerda por WhatsApp.
                return c.json({
                    success: true,
                    tieneZonas: true,
                    deliveryFee: '0.00',
                    zonaNombre: ZONA_NOMBRE_COORDINAR,
                    envioACoordinar: true,
                    sucursalId: null,
                }, 200)
            }
            return c.json({
                success: false,
                code: 'FUERA_DE_ZONA',
                message: 'Tu ubicación está fuera de nuestra área de delivery.'
            }, 200) // 200 so the frontend can handle it gracefully
        }

        if (zonaMatch.sucursalId) {
            const [sc] = await db
                .select({ activo: SucursalTable.activo })
                .from(SucursalTable)
                .where(and(eq(SucursalTable.id, zonaMatch.sucursalId), sucursalPublica(restauranteId)))
                .limit(1)
            if (!sc || !sc.activo) {
                return c.json({
                    success: false,
                    code: 'FUERA_DE_ZONA',
                    message: 'El local de esta zona no está disponible en este momento.'
                }, 200)
            }
        }

        return c.json({
            success: true,
            tieneZonas: true,
            deliveryFee: zonaMatch.precio,
            zonaNombre: zonaMatch.nombre,
            sucursalId: zonaMatch.sucursalId ?? null,
        }, 200)
    } catch (error) {
        console.error('Error checking delivery zone:', error)
        return c.json({ success: false, message: 'Error al verificar zona' }, 500)
    }
})

publicRoute.get('/restaurante/:id/mis-pedidos/:telefono', async (c) => {
    const db = drizzle(pool)
    const restauranteId = parseInt(c.req.param('id'), 10)
    const telefono = c.req.param('telefono')
    const telefonoNormalizado = normalizarTelefonoCliente(telefono)

    if (isNaN(restauranteId) || !telefonoNormalizado) {
        return c.json({ success: false, message: 'Parámetros inválidos' }, 400)
    }

    try {
        // Clientes y pedidos históricos no siempre conservaron el teléfono con
        // el mismo formato. La pantalla Clientes ya vincula el historial por
        // cliente_id; este endpoint público debe resolver la misma identidad.
        // La normalización sigue siendo deliberadamente conservadora: sólo
        // quita separadores, sin inferir 54, 9, 0 ni 15.
        const clientesCoincidentes = await db
            .select({ id: ClienteTable.id })
            .from(ClienteTable)
            .where(and(
                eq(ClienteTable.restauranteId, restauranteId),
                or(
                    eq(ClienteTable.telefonoNormalizado, telefonoNormalizado),
                    sql`REGEXP_REPLACE(COALESCE(${ClienteTable.telefono}, ''), '[^0-9]', '') = ${telefonoNormalizado}`
                )
            ))
        const clienteIds = clientesCoincidentes.map((cliente) => cliente.id)

        const matchingItemConditions = [
            sql`REGEXP_REPLACE(COALESCE(${ItemPedidoUnificadoTable.clienteTelefono}, ''), '[^0-9]', '') = ${telefonoNormalizado}`
        ]
        if (clienteIds.length > 0) {
            matchingItemConditions.push(inArray(ItemPedidoUnificadoTable.clienteId, clienteIds))
        }

        const pedidosConItemsGrupal = await db
            .selectDistinct({ pedidoId: ItemPedidoUnificadoTable.pedidoId })
            .from(ItemPedidoUnificadoTable)
            .where(or(...matchingItemConditions))

        const groupOrderIds = pedidosConItemsGrupal.map(r => r.pedidoId).filter((id): id is number => id !== null)

        let identidadPedido: any = sql`REGEXP_REPLACE(COALESCE(${PedidoUnificadoTable.telefono}, ''), '[^0-9]', '') = ${telefonoNormalizado}`
        if (clienteIds.length > 0) {
            identidadPedido = or(
                identidadPedido,
                inArray(PedidoUnificadoTable.clienteId, clienteIds),
            )
        }
        if (groupOrderIds.length > 0) {
            identidadPedido = or(
                identidadPedido,
                inArray(PedidoUnificadoTable.id, groupOrderIds),
            )
        }

        const pedidosDT = await db
            .select({
                id: PedidoUnificadoTable.id,
                tipo: PedidoUnificadoTable.tipo,
                estado: PedidoUnificadoTable.estado,
                total: PedidoUnificadoTable.total,
                nombreCliente: PedidoUnificadoTable.nombreCliente,
                telefono: PedidoUnificadoTable.telefono,
                clienteId: PedidoUnificadoTable.clienteId,
                grupal: PedidoUnificadoTable.grupal,
                direccion: PedidoUnificadoTable.direccion,
                zonaEspecialId: PedidoUnificadoTable.zonaEspecialId,
                latitud: PedidoUnificadoTable.latitud,
                longitud: PedidoUnificadoTable.longitud,
                sucursalId: PedidoUnificadoTable.sucursalId,
                notas: PedidoUnificadoTable.notas,
                metodoPago: PedidoUnificadoTable.metodoPago,
                pagado: PedidoUnificadoTable.pagado,
                createdAt: PedidoUnificadoTable.createdAt,
                deliveredAt: PedidoUnificadoTable.deliveredAt,
                rapiboyTrackingUrl: PedidoUnificadoTable.rapiboyTrackingUrl,
            })
            .from(PedidoUnificadoTable)
            .where(and(
                eq(PedidoUnificadoTable.restauranteId, restauranteId),
                identidadPedido,
                eq(PedidoUnificadoTable.pagado, true)
            ))
            .orderBy(desc(PedidoUnificadoTable.createdAt))

        const zonasEspecialesNombres = new Map<number, string>()
        const zonaEspecialIds = [...new Set(pedidosDT.map((p) => p.zonaEspecialId).filter((id): id is number => id != null))]
        if (zonaEspecialIds.length > 0) {
            const zonas = await db
                .select({ id: ZonaEspecialTable.id, nombre: ZonaEspecialTable.nombre })
                .from(ZonaEspecialTable)
                .where(and(
                    eq(ZonaEspecialTable.restauranteId, restauranteId),
                    inArray(ZonaEspecialTable.id, zonaEspecialIds),
                ))
            for (const zona of zonas) zonasEspecialesNombres.set(zona.id, zona.nombre)
        }

        const pedidosConItems = await Promise.all(
            pedidosDT.map(async (p) => {
                const items = await db
                    .select({
                        id: ItemPedidoUnificadoTable.id,
                        productoId: ItemPedidoUnificadoTable.productoId,
                        cantidad: ItemPedidoUnificadoTable.cantidad,
                        precioUnitario: ItemPedidoUnificadoTable.precioUnitario,
                        varianteId: ItemPedidoUnificadoTable.varianteId,
                        varianteNombre: ItemPedidoUnificadoTable.varianteNombre,
                        varianteSecundariaId: ItemPedidoUnificadoTable.varianteSecundariaId,
                        varianteSecundariaNombre: ItemPedidoUnificadoTable.varianteSecundariaNombre,
                        variantesExtra: ItemPedidoUnificadoTable.variantesExtra,
                        ingredientesExcluidos: ItemPedidoUnificadoTable.ingredientesExcluidos,
                        agregados: ItemPedidoUnificadoTable.agregados,
                        nota: ItemPedidoUnificadoTable.nota,
                        esCanjePuntos: ItemPedidoUnificadoTable.esCanjePuntos,
                        clienteNombre: ItemPedidoUnificadoTable.clienteNombre,
                        clienteTelefono: ItemPedidoUnificadoTable.clienteTelefono,
                        clienteId: ItemPedidoUnificadoTable.clienteId,
                        productoNombre: ProductoTable.nombre,
                    })
                    .from(ItemPedidoUnificadoTable)
                    .leftJoin(ProductoTable, eq(ItemPedidoUnificadoTable.productoId, ProductoTable.id))
                    .where(eq(ItemPedidoUnificadoTable.pedidoId, p.id))

                let itemsResultado = items
                if (p.grupal) {
                    const itemsParticipante = items.filter(i =>
                        (i.clienteId && clienteIds.includes(i.clienteId)) ||
                        (i.clienteTelefono && normalizarTelefonoCliente(i.clienteTelefono) === telefonoNormalizado)
                    )
                    if (itemsParticipante.length > 0) {
                        itemsResultado = itemsParticipante
                    }
                }

                const totalItems = itemsResultado.reduce((sum, i) => sum + (i.cantidad ?? 1), 0)
                return {
                    ...p,
                    zonaEspecialNombre: p.zonaEspecialId ? (zonasEspecialesNombres.get(p.zonaEspecialId) ?? null) : null,
                    items: itemsResultado,
                    totalItems,
                }
            })
        )

        const pedidos = pedidosConItems
            .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())

        return c.json({ success: true, data: pedidos }, 200)
    } catch (error) {
        console.error('Error fetching mis pedidos:', error)
        return c.json({ success: false, message: 'Error al obtener pedidos', error: (error as Error).message }, 500)
    }
})

publicRoute.get('/pedido/:tipo/:id/status', async (c) => {
    const tipo = c.req.param('tipo');
    const id = Number(c.req.param('id'));

    try {
        const db = drizzle(pool);
        let pagado = false;
        let estado: string | null = null;
        let rapiboyTrackingUrl: string | null = null;

        if (tipo === 'delivery' || tipo === 'takeaway') {
            const p = await db.select({ pagado: PedidoUnificadoTable.pagado, estado: PedidoUnificadoTable.estado, rapiboyTrackingUrl: PedidoUnificadoTable.rapiboyTrackingUrl }).from(PedidoUnificadoTable).where(and(eq(PedidoUnificadoTable.id, id), eq(PedidoUnificadoTable.tipo, tipo))).limit(1);
            if (p.length > 0) { pagado = p[0].pagado; estado = p[0].estado; rapiboyTrackingUrl = p[0].rapiboyTrackingUrl; }
        }

        return c.json({ success: true, pagado, estado, rapiboyTrackingUrl }, 200);
    } catch (error) {
        console.error('Error consultando estado del pedido:', error);
        return c.json({ success: false, error: 'Internal server error' }, 500);
    }
});

/**
 * Obtener información completa de un pedido unificado por ID.
 * Endpoint público usado por la pantalla /pedido/:id (post-pago MP redirect).
 * Devuelve: pedido + items + datos del restaurante necesarios para la UI.
 */
publicRoute.get('/pedido-info/:id', async (c) => {
    const db = drizzle(pool)
    const id = Number(c.req.param('id'))

    if (!id || isNaN(id)) {
        return c.json({ success: false, error: 'ID inválido' }, 400)
    }

    try {
        // 1. Obtener pedido
        const pedidos = await db.select().from(PedidoUnificadoTable).where(eq(PedidoUnificadoTable.id, id)).limit(1)
        if (pedidos.length === 0) {
            return c.json({ success: false, error: 'Pedido no encontrado' }, 404)
        }
        const pedido = pedidos[0]

        // 2. Obtener items con nombres de producto
        const items = await db
            .select({
                id: ItemPedidoUnificadoTable.id,
                productoId: ItemPedidoUnificadoTable.productoId,
                cantidad: ItemPedidoUnificadoTable.cantidad,
                precioUnitario: ItemPedidoUnificadoTable.precioUnitario,
                varianteId: ItemPedidoUnificadoTable.varianteId,
                varianteNombre: ItemPedidoUnificadoTable.varianteNombre,
                varianteSecundariaId: ItemPedidoUnificadoTable.varianteSecundariaId,
                varianteSecundariaNombre: ItemPedidoUnificadoTable.varianteSecundariaNombre,
                variantesExtra: ItemPedidoUnificadoTable.variantesExtra,
                ingredientesExcluidos: ItemPedidoUnificadoTable.ingredientesExcluidos,
                agregados: ItemPedidoUnificadoTable.agregados,
                nota: ItemPedidoUnificadoTable.nota,
                esCanjePuntos: ItemPedidoUnificadoTable.esCanjePuntos,
                nombreProducto: ProductoTable.nombre,
            })
            .from(ItemPedidoUnificadoTable)
            .leftJoin(ProductoTable, eq(ItemPedidoUnificadoTable.productoId, ProductoTable.id))
            .where(eq(ItemPedidoUnificadoTable.pedidoId, id))

        const collectExclIds = (raw: unknown): number[] => {
            if (!raw || !Array.isArray(raw)) return []
            const out: number[] = []
            for (const x of raw) {
                const n = typeof x === 'number' ? x : parseInt(String(x), 10)
                if (!Number.isNaN(n)) out.push(n)
            }
            return out
        }

        const allExclIds = [...new Set(items.flatMap((i) => collectExclIds(i.ingredientesExcluidos)))]
        let ingNombreById = new Map<number, string>()
        if (allExclIds.length > 0) {
            const ingRows = await db
                .select({ id: IngredienteTable.id, nombre: IngredienteTable.nombre })
                .from(IngredienteTable)
                .where(inArray(IngredienteTable.id, allExclIds))
            ingNombreById = new Map(ingRows.map((r) => [r.id, r.nombre]))
        }

        // 3. Obtener datos del restaurante necesarios para la UI
        const restaurantes = await db.select({
            id: RestauranteTable.id,
            nombre: RestauranteTable.nombre,
            username: RestauranteTable.username,
            direccion: RestauranteTable.direccion,
            telefono: RestauranteTable.telefono,
            deliveryFee: RestauranteTable.deliveryFee,
            envioCobraCadeteria: RestauranteTable.envioCobraCadeteria,
            transferenciaAlias: RestauranteTable.transferenciaAlias,
            mpConnected: RestauranteTable.mpConnected,
            mpPublicKey: RestauranteTable.mpPublicKey,
            colorPrimario: RestauranteTable.colorPrimario,
            colorSecundario: RestauranteTable.colorSecundario,
            usarColorUnico: RestauranteTable.usarColorUnico,
            comprobantesWhatsapp: RestauranteTable.comprobantesWhatsapp,
        }).from(RestauranteTable).where(eq(RestauranteTable.id, pedido.restauranteId)).limit(1)

        const restaurante = restaurantes[0] || null

        const extraUnitFromAgregadosJson = (raw: unknown): number => {
            if (!raw) return 0
            let arr: unknown = raw
            if (typeof raw === 'string') {
                try {
                    arr = JSON.parse(raw)
                } catch {
                    return 0
                }
            }
            if (!Array.isArray(arr)) return 0
            let s = 0
            for (const ag of arr) {
                if (ag && typeof ag === 'object' && ag !== null && 'precio' in ag) {
                    s += parseFloat(String((ag as { precio?: string }).precio ?? 0)) || 0
                }
            }
            return s
        }

        const computeDeliveryFeeCobrado = (): string => {
            if (pedido.tipo !== 'delivery') return '0.00'
            const T = parseFloat(String(pedido.total))
            const D = parseFloat(String(pedido.montoDescuento ?? 0))
            const adjusted = T + D
            const qty = (i: (typeof items)[number]) => i.cantidad ?? 1
            const unit = (i: (typeof items)[number]) => parseFloat(String(i.precioUnitario ?? 0)) || 0
            const sumPlain = items.reduce((s, i) => s + unit(i) * qty(i), 0)
            const sumWithExtras = items.reduce((s, i) => {
                const ex = extraUnitFromAgregadosJson(i.agregados)
                return s + (unit(i) + ex) * qty(i)
            }, 0)
            const F1 = adjusted - sumPlain
            const F2 = adjusted - sumWithExtras
            const tol = 0.05
            let F = F1
            if (F2 >= -tol && F2 < F1 - tol) F = F2
            return Math.max(0, F).toFixed(2)
        }

        const deliveryFeeCobrado = computeDeliveryFeeCobrado()

        return c.json({
            success: true,
            data: {
                deliveryFeeCobrado,
                pedido: {
                    id: pedido.id,
                    tipo: pedido.tipo,
                    estado: pedido.estado,
                    total: pedido.total,
                    pagado: pedido.pagado,
                    metodoPago: pedido.metodoPago,
                    nombreCliente: pedido.nombreCliente,
                    telefono: pedido.telefono,
                    direccion: pedido.direccion,
                    notas: pedido.notas,
                    montoDescuento: pedido.montoDescuento,
                    rapiboyTrackingUrl: pedido.rapiboyTrackingUrl,
                    latitud: pedido.latitud,
                    longitud: pedido.longitud,
                    createdAt: pedido.createdAt,
                },
                items: items.map((i) => {
                    const exIds = collectExclIds(i.ingredientesExcluidos)
                    const ingredientesExcluidosNombres = exIds
                        .map((id) => ingNombreById.get(id))
                        .filter((n): n is string => n != null && n.length > 0)
                    return {
                        id: i.id,
                        productoId: i.productoId,
                        cantidad: i.cantidad,
                        precio: i.precioUnitario,
                        varianteId: i.varianteId,
                        varianteNombre: i.varianteNombre,
                        varianteSecundariaId: i.varianteSecundariaId,
                        varianteSecundariaNombre: i.varianteSecundariaNombre,
                        variantesExtra: leerVariantesExtra(i.variantesExtra),
                        nombreProducto: i.nombreProducto,
                        ingredientesExcluidos: i.ingredientesExcluidos,
                        ingredientesExcluidosNombres,
                        agregados: i.agregados,
                        nota: i.nota,
                        esCanjePuntos: i.esCanjePuntos,
                    }
                }),
                restaurante,
            }
        })
    } catch (error) {
        console.error('Error obteniendo info del pedido:', error)
        return c.json({ success: false, error: 'Internal server error' }, 500)
    }
})

export { publicRoute }
