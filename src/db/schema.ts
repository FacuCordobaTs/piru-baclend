// schema.ts
import {
  mysqlTable,
  primaryKey,
  text,
  char,
  varchar,
  int,
  tinyint,
  bigint,
  smallint,
  timestamp,
  datetime,
  boolean,
  decimal,
  date,
  mysqlEnum,
  json,
  index,
  uniqueIndex,
  check,
  foreignKey,
} from "drizzle-orm/mysql-core";
import { sql } from "drizzle-orm";
import type { TiendaConfig } from "../lib/tienda-config";

export const restaurante = mysqlTable("restaurante", {
  id: int("id").primaryKey().autoincrement(),
  // Nullable: las cuentas registradas por WhatsApp (self-serve) sólo tienen el teléfono al crearse;
  // el nombre, email y password se completan después en el onboarding.
  email: varchar("email", { length: 255 }).unique(),
  nombre: varchar("nombre", { length: 255 }),
  password: varchar("password", { length: 255 }),
  // true si el número fue verificado por código de WhatsApp (registro self-serve)
  telefonoVerificado: boolean("telefono_verificado").default(false).notNull(),
  direccion: varchar("direccion", { length: 255 }),
  direccionTexto: varchar("direccion_texto", { length: 512 }),
  direccionLat: decimal("direccion_lat", { precision: 10, scale: 7 }),
  direccionLng: decimal("direccion_lng", { precision: 10, scale: 7 }),
  telefono: varchar("telefono", { length: 255 }),
  imagenUrl: varchar("imagen_url", { length: 255 }),
  imagenLightUrl: varchar("imagen_light_url", { length: 255 }),
  username: varchar("username", { length: 255 }).unique(),
  // Dominio propio de la tienda, sin protocolo (ej. 'alfajorconpapas.com'). NULL = el local
  // vive en my.piru.app/<username>. Cambia el link que se copia y se comparte, no el routing.
  dominioTienda: varchar("dominio_tienda", { length: 255 }),
  // Base ya aprobada en las plantillas de Meta DE ESTE local. NULL = plantillas genéricas
  // (base https://my.piru.app/ y el username como primer segmento del path).
  // Ver docs/PLANTILLAS_RECOMPRA_ALFAJOR.md.
  dominioPlantillas: varchar("dominio_plantillas", { length: 255 }),
  // ID público del contenedor Google Tag Manager del local. No es una credencial:
  // el storefront lo necesita para poder cargar el contenedor configurado por el dueño.
  gtmContainerId: varchar("gtm_container_id", { length: 64 }),
  // ID público del pixel de Meta del local. Tampoco es una credencial: el storefront
  // lo necesita para cargar el pixel con el que el dueño mide conversiones.
  metaPixelId: varchar("meta_pixel_id", { length: 32 }),

  mpAccessToken: varchar("mp_access_token", { length: 512 }),
  mpPublicKey: varchar("mp_public_key", { length: 255 }),
  mpRefreshToken: varchar("mp_refresh_token", { length: 512 }),
  mpUserId: varchar("mp_user_id", { length: 50 }),
  mpConnected: boolean("mp_connected").default(false),



  deliveryFee: decimal("delivery_fee", { precision: 10, scale: 2 })
    .default("0.00")
    .notNull(),

  cucuruApiKey: varchar("cucuru_api_key", { length: 255 }),
  cucuruCollectorId: varchar("cucuru_collector_id", { length: 255 }),
  cucuruConfigurado: boolean("cucuru_configurado").default(false).notNull(),
  cucuruEnabled: boolean("cucuru_enabled").default(true).notNull(),
  cardsPaymentsEnabled: boolean("cards_payments_enabled").default(true).notNull(),

  whatsappEnabled: boolean("whatsapp_enabled").default(false).notNull(),
  whatsappNumber: varchar("whatsapp_number", { length: 50 }),
  whatsappPhoneId: varchar("whatsapp_phone_id", { length: 50 }),
  whatsappWabaId: varchar("whatsapp_waba_id", { length: 100 }),
  whatsappAccessToken: varchar("whatsapp_access_token", { length: 512 }),
  whatsappTokenExpiry: timestamp("whatsapp_token_expiry"),
  /** WhatsApp al que los clientes envían comprobantes (transferencia manual); independiente de la API de notificaciones al local. */
  comprobantesWhatsapp: varchar("comprobantes_whatsapp", { length: 50 }),

  transferenciaAlias: varchar("transferencia_alias", { length: 255 }),

  /** Overrides for enabled payment methods; merged in app with legacy columns (see resolveMetodosPagoConfig). */
  metodosPagoConfig: json("metodos_pago_config"),

  /** Identidad y contenido opcionales de las tres plantillas públicas. NULL = diseño por defecto. */
  tienda: json("tienda_config").$type<TiendaConfig>(),
  colorPrimario: varchar("color_primario", { length: 50 }),
  colorSecundario: varchar("color_secundario", { length: 50 }),
  // Si está activo, se ignora el secundario y todos los acentos usan el primario.
  // Cada plantilla conserva su paleta salvo overrides explícitos en tienda.colores.
  usarColorUnico: boolean("usar_color_unico").default(false).notNull(),
  // Diseño de las cartas de producto. El glassmorphism quedó discontinuado: las cartas
  // usan siempre el diseño sólido (no-glass). La columna se mantiene por retrocompat con
  // clientes viejos, pero el frontend la ignora y el backend siempre responde `true`.
  disenoAlternativo: boolean("diseno_alternativo").default(true).notNull(),
  codigoDescuentoEnabled: boolean("codigo_descuento_enabled").default(true).notNull(),

  orderGroupEnabled: boolean("order_group_enabled").default(true).notNull(),
  deliveryEnabled: boolean("delivery_enabled").default(true).notNull(),
  // Por defecto el checkout valida la ubicación con Google Maps. Algunos locales
  // prefieren recibir la dirección escrita y resolver la zona manualmente.
  direccionSoloTexto: boolean("direccion_solo_texto").default(false).notNull(),
  // El envío lo cobra una cadetería externa directamente al cliente: la tienda no suma envío
  // al total y muestra "Lo cobra el cadete" en vez de "Gratis". Va siempre con dirección escrita.
  envioCobraCadeteria: boolean("envio_cobra_cadeteria").default(false).notNull(),
  // «Coordinar el envío»: una dirección fuera de todas las zonas pero a menos de
  // `envioCoordinarRadioKm` del local se acepta con envío $0 y el precio se acuerda por
  // WhatsApp (lib/envio-coordinar.ts). Apagado por defecto.
  envioCoordinarFueraZona: boolean("envio_coordinar_fuera_zona").default(false).notNull(),
  envioCoordinarRadioKm: int("envio_coordinar_radio_km").default(15).notNull(),
  takeawayEnabled: boolean("takeaway_enabled").default(true).notNull(),
  // Rapiboy - integración logística delivery
  rapiboyToken: varchar("rapiboy_token", { length: 512 }),
  rapiboyMode: mysqlEnum("rapiboy_mode", ["on_demand", "food"]),

  // Pedidos programados para después del horario
  permitirPedidosProgramados: boolean("permitir_pedidos_programados").default(false).notNull(),
  usarFranjasHorario: boolean("usar_franjas_horario").default(false).notNull(),
  // Si está activo, el cliente está obligado a elegir una franja de horario (no puede pedir "para ahora")
  soloPedidosProgramados: boolean("solo_pedidos_programados").default(false).notNull(),
  // Zonas especiales (countries/barrios cerrados): interruptor maestro. Apagado
  // por defecto: la tienda no muestra ni consulta nada de countries hasta que el
  // local lo active. La capacidad sigue exigiendo el módulo de avisos automáticos
  // de WhatsApp (ver routes/zonas-especiales.ts).
  zonasEspecialesHabilitadas: boolean("zonas_especiales_habilitadas").default(false).notNull(),
  // Permite armar el pedido fuera del horario de entrega de la zona para la
  // próxima ventana (o con el local cerrado).
  permitirPrePedidosZonasEspeciales: boolean("permitir_pre_pedidos_zonas_especiales").default(false).notNull(),

  createdAt: timestamp("created_at").defaultNow().notNull(),

  // ----- Agregar mas adelante cuando ya tenga talo configurado ------

  proveedorPago: mysqlEnum("proveedor_pago", [
    "cucuru",
    "talo",
    "mercadopago",
    "manual",
  ]).default("manual"),
  taloClientId: varchar("talo_client_id", { length: 255 }),
  taloClientSecret: varchar("talo_client_secret", { length: 255 }),
  taloUserId: varchar("talo_user_id", { length: 255 }),

  notificarClientesWhatsapp: boolean("notificar_clientes_whatsapp").default(false),
  modoConfirmacionManual: boolean("modo_confirmacion_manual").default(false),
  completedOnboarding: boolean("completed_onboarding").default(false).notNull(),
  // Hard paywall: los locales nuevos pueden requerir la suscripción única para usar el panel.
  // default=false conserva grandfathered a las cuentas anteriores. Ver lib/suscripcion.ts
  // (tieneAccesoAlPanelSuscripcion) y el gate del admin (ProtectedLayout → /suscribir).
  requiereSuscripcion: boolean("requiere_suscripcion").default(false).notNull(),
  // Plan de tienda contratado (`plan_tienda.codigo`). DEFAULT 'evolucion': los locales existentes y
  // los que arma interno conservan la suscripción y los módulos de siempre, sin restricciones. Sólo
  // el registro self-serve crea locales en 'inicial'. Ver lib/planes-tienda.ts y docs/PLANES_TIENDA.md.
  planTienda: varchar("plan_tienda", { length: 32 }).default("evolucion").notNull(),
  // Rubro que el dueño eligió al configurar su tienda self-serve (cafeteria, rotiseria,
  // hamburgueseria, pizzeria, otro). NULL = todavía no respondió las preguntas iniciales.
  // Ver lib/productos-ejemplo.ts y migración `add_productos_ejemplo.sql`.
  rubro: varchar("rubro", { length: 30 }),

  // ── Claim flow (onboarding outbound) — ver docs/AUTH_AND_ONBOARDING.md ──
  // Cómo nació la cuenta. 'self_serve' = registro/onboarding normal (default, no cambia nada del
  // flujo actual). 'outbound' = tienda demo que arma el fundador y el dueño "reclama" por link.
  origen: mysqlEnum("origen", ["self_serve", "outbound"]).default("self_serve").notNull(),
  // Clave idempotente de las tiendas que crea Piru Bot para la prospección (`/api/prospeccion/*`).
  // NULL en el resto de los locales. Migración `add_restaurante_prospecto_ref.sql`.
  prospectoRef: varchar("prospecto_ref", { length: 64 }).unique(),
  // Token único del link de reclamo (admin.piru.app/mi-tienda/{claimToken}). Nullable: sólo las
  // tiendas outbound a las que se les generó link lo tienen. Se limpia (o expira) al reclamarse.
  claimToken: varchar("claim_token", { length: 64 }).unique(),
  claimTokenExpira: timestamp("claim_token_expira"),
  // Cuándo el dueño reclamó la tienda (verificó su WhatsApp). null = todavía es prospecto.
  claimedAt: timestamp("claimed_at"),

  // AFIP / ARCA - facturación electrónica
  afipHabilitado: boolean("afip_habilitado").default(false).notNull(),
  afipCuit: varchar("afip_cuit", { length: 11 }),
  afipClaveFiscal: varchar("afip_clave_fiscal", { length: 2048 }),
  afipCert: varchar("afip_cert", { length: 8192 }),
  afipKeyPrivada: varchar("afip_key_privada", { length: 8192 }),
  afipPuntoDeVenta: int("afip_punto_de_venta"),
  afipCondicionIva: mysqlEnum("afip_condicion_iva", ["RI", "MO"]).default("RI"),

  // ── Tienda de indumentaria (alfajor) — ver docs/ORDERS.md ──
  // Deliberadamente separado de deliveryEnabled/deliveryFee: esos gobiernan el envío de comida
  // (con zonas y Google Maps) y no deben cambiar de comportamiento. Acá es retiro o envío a
  // domicilio con costo fijo.
  ropaEnvioEnabled: boolean("ropa_envio_enabled").default(true).notNull(),
  ropaCostoEnvio: decimal("ropa_costo_envio", { precision: 10, scale: 2 })
    .default("0.00")
    .notNull(),
});

export const sucursal = mysqlTable("sucursal", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id").references(() => restaurante.id).notNull(),
  nombre: varchar("nombre", { length: 255 }).notNull(),
  // Sede interna de eventos: nunca se ofrece en la tienda ni se mezcla con el local.
  soloPos: boolean("solo_pos").default(false).notNull(),
  direccion: varchar("direccion", { length: 512 }),
  direccionLat: decimal("direccion_lat", { precision: 10, scale: 7 }),
  direccionLng: decimal("direccion_lng", { precision: 10, scale: 7 }),
  direccionCiudad: varchar("direccion_ciudad", { length: 255 }),
  transferenciaAlias: varchar("transferencia_alias", { length: 255 }),
  whatsappEnabled: boolean("whatsapp_enabled").default(false).notNull(),
  whatsappNumber: varchar("whatsapp_number", { length: 50 }),
  rapiboyToken: varchar("rapiboy_token", { length: 512 }),
  activo: boolean("activo").default(true).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// Mesas operativas del local. No reutiliza `mesa`: esa tabla sigue sosteniendo
// el flujo legacy de QR y `sala` el pedido grupal vigente.
export const mesaLocal = mysqlTable("mesa_local", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id").references(() => restaurante.id).notNull(),
  sucursalId: int("sucursal_id").references(() => sucursal.id, { onDelete: "set null" }),
  nombre: varchar("nombre", { length: 255 }).notNull(),
  // Coordenadas y tamaño en unidades del grid del editor (T33), no píxeles.
  posicionX: int("posicion_x").default(0).notNull(),
  posicionY: int("posicion_y").default(0).notNull(),
  ancho: int("ancho").default(1).notNull(),
  alto: int("alto").default(1).notNull(),
  capacidad: int("capacidad").default(1).notNull(),
  // Es una marca manual opcional. T34 siempre deriva la ocupación de pedidos abiertos.
  estadoManual: varchar("estado_manual", { length: 50 }),
  activo: boolean("activo").default(true).notNull(),
  orden: int("orden").default(0).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => [
  index("idx_mesa_local_restaurante_activo_orden").on(table.restauranteId, table.activo, table.orden),
  index("idx_mesa_local_sucursal_activo").on(table.sucursalId, table.activo),
]);

export const repartidor = mysqlTable("repartidor", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id").references(() => restaurante.id).notNull(),
  nombre: varchar("nombre", { length: 255 }).notNull(),
  estado: mysqlEnum("estado", ["activo", "inactivo"]).default("activo").notNull(),
  // Liquidación del cadete: importe por envío asignado y fijo por día trabajado.
  // Un feriado tiene prioridad sobre fin de semana. Ver lib/repartidor-pagos.ts.
  precioEnvio: decimal("precio_envio", { precision: 10, scale: 2 }).default("0.00").notNull(),
  pagoDiaHabil: decimal("pago_dia_habil", { precision: 10, scale: 2 }).default("0.00").notNull(),
  pagoFinDeSemana: decimal("pago_fin_de_semana", { precision: 10, scale: 2 }).default("0.00").notNull(),
  pagoFeriado: decimal("pago_feriado", { precision: 10, scale: 2 }).default("0.00").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// Feriados propios del local (puentes turísticos, feriados locales). Los
// nacionales se calculan por ley en lib/feriados-ar.ts y no se duplican acá.
export const feriado = mysqlTable("feriado", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id").references(() => restaurante.id, { onDelete: "cascade" }).notNull(),
  fecha: date("fecha", { mode: "string" }).notNull(),
  nombre: varchar("nombre", { length: 255 }).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("uq_feriado_restaurante_fecha").on(table.restauranteId, table.fecha),
]);

// Zonas especiales: countries, barrios cerrados o puntos de entrega con una
// ventana horaria fija (por ejemplo 17:00–20:00). No son polígonos: el cliente
// elige la zona en el checkout y el pedido se entrega en su puerta. El precio
// sale de acá, nunca de una constante del frontend.
export const zonaEspecial = mysqlTable("zona_especial", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id")
    .references(() => restaurante.id, { onDelete: "cascade" })
    .notNull(),
  nombre: varchar("nombre", { length: 255 }).notNull(),
  precio: decimal("precio", { precision: 10, scale: 2 }).default("0.00").notNull(),
  horaInicio: varchar("hora_inicio", { length: 5 }).notNull(), // "HH:mm"
  horaFin: varchar("hora_fin", { length: 5 }).notNull(), // "HH:mm"
  // Días de reparto como "0,3" (0 = domingo). La zona sólo se ofrece esos días y
  // hora_inicio/hora_fin delimitan cuándo se aceptan pre-pedidos.
  diasReparto: varchar("dias_reparto", { length: 20 }).default("0,1,2,3,4,5,6").notNull(),
  activa: boolean("activa").default(true).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  index("idx_zona_especial_restaurante_activa").on(table.restauranteId, table.activa, table.nombre),
]);

// Identidades operativas del restaurante. No reutilizan la contraseña ni el
// JWT del dueño: los mozos usan OTP y una sesion revocable. PIN/codigo quedan
// como columnas de compatibilidad para PWAs instaladas antes de este flujo.
export const usuarioRestaurante = mysqlTable("usuario_restaurante", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id").references(() => restaurante.id, { onDelete: "cascade" }).notNull(),
  sucursalId: int("sucursal_id").references(() => sucursal.id, { onDelete: "set null" }),
  nombre: varchar("nombre", { length: 255 }).notNull(),
  // El nombre físico es `rol` (ver add_staff_restaurante.sql). El primer
  // schema de Drizzle usó por error el nombre del tipo enum de MySQL como si
  // fuera una columna, haciendo fallar cualquier consulta de staff/POS.
  rol: mysqlEnum("rol", ["owner", "admin", "mozo"]).notNull(),
  // Credenciales del login legacy; el owner nunca copia aqui su contraseña.
  pinHash: varchar("pin_hash", { length: 255 }),
  codigoAcceso: varchar("codigo_acceso", { length: 64 }).unique(),
  // Identificador corto y humano dentro del local. El login nuevo de mozos usa
  // este numero + un OTP enviado al WhatsApp verificado del restaurante.
  numeroMozo: int("numero_mozo"),
  activo: boolean("activo").default(true).notNull(),
  intentosPinFallidos: int("intentos_pin_fallidos").default(0).notNull(),
  bloqueadoHasta: timestamp("bloqueado_hasta"),
  ultimoAccesoAt: timestamp("ultimo_acceso_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => [
  index("idx_usuario_restaurante_restaurante_activo").on(table.restauranteId, table.activo),
  index("idx_usuario_restaurante_sucursal_activo").on(table.sucursalId, table.activo),
  uniqueIndex("uq_usuario_restaurante_numero_mozo").on(table.restauranteId, table.numeroMozo),
]);

// El JWT de staff contiene el id de esta sesión; persistir su hash permite
// revocarlo sin tener que aceptar ni invalidar el JWT del dueño.
export const sesionStaff = mysqlTable("sesion_staff", {
  id: int("id").primaryKey().autoincrement(),
  usuarioRestauranteId: int("usuario_restaurante_id").references(() => usuarioRestaurante.id, { onDelete: "cascade" }).notNull(),
  tokenHash: varchar("token_hash", { length: 64 }).notNull().unique(),
  // NULL representa una sesión sin vencimiento. La revocación explícita sigue
  // siendo obligatoria para invalidarla.
  expiraAt: timestamp("expira_at"),
  revocadaAt: timestamp("revocada_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  index("idx_sesion_staff_usuario_activa").on(table.usuarioRestauranteId, table.revocadaAt, table.expiraAt),
]);

// OTP exclusivo para la app de mozos. Esta tabla separada evita que un codigo
// solicitado para staff pueda consumirse en el login de la cuenta dueña.
export const verificacionStaff = mysqlTable("verificacion_staff", {
  id: varchar("id", { length: 36 }).primaryKey(),
  usuarioRestauranteId: int("usuario_restaurante_id").references(() => usuarioRestaurante.id, { onDelete: "cascade" }).notNull(),
  telefono: varchar("telefono", { length: 50 }).notNull(),
  codigoHash: varchar("codigo_hash", { length: 255 }).notNull(),
  intentos: int("intentos").default(0).notNull(),
  verificado: boolean("verificado").default(false).notNull(),
  expiraEn: timestamp("expira_en").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  index("idx_verificacion_staff_telefono_fecha").on(table.telefono, table.createdAt),
  index("idx_verificacion_staff_usuario_fecha").on(table.usuarioRestauranteId, table.createdAt),
]);

export const pedidoUnificado = mysqlTable("pedido_unificado", {
  clientRequestId: char("client_request_id", { length: 36 }),
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id").references(() => restaurante.id).notNull(),
  sucursalId: int("sucursal_id").references(() => sucursal.id),
  // Los pedidos de mesa usan el discriminador `mesa`. `consumoEnLocal` se
  // conserva para compatibilidad con clientes desplegados durante la transición.
  mesaLocalId: int("mesa_local_id").references(() => mesaLocal.id, { onDelete: "set null" }),
  consumoEnLocal: boolean("consumo_en_local").default(false).notNull(),
  // Nullable: pedidos públicos, IA y el historial anterior no tienen actor de staff.
  creadoPorUsuarioId: int("creado_por_usuario_id").references(() => usuarioRestaurante.id, { onDelete: "set null" }),
  clienteId: int("cliente_id").references(() => cliente.id), // Nullable si no se registró
  // Fuente operativa de atribución. Se escribe junto con el pedido para que
  // una venta de campaña nunca dependa de una segunda inserción analítica.
  marketingCampanaId: int("marketing_campana_id"),

  // Discriminador principal
  tipo: mysqlEnum("tipo", ["delivery", "takeaway", "mesa"]).notNull(),

  // Datos comunes (compatible con delivery/takeaway legacy)
  estado: mysqlEnum("estado", [
    "pending",
    "preparing",
    "ready",
    "received",
    "dispatched",   // En camino (delivery)
    "delivered",    // Entregado/Retirado
    "cancelled",
    "archived",
  ]).default("pending").notNull(),

  nombreCliente: varchar("nombre_cliente", { length: 255 }),
  telefono: varchar("telefono", { length: 50 }),
  notas: varchar("notas", { length: 500 }),

  // Totales y Pagos
  total: decimal("total", { precision: 10, scale: 2 }).default("0.00").notNull(),
  pagado: boolean("pagado").default(false).notNull(),
  /** Canonical: mercadopago_checkout, mercadopago_bricks, transferencia_automatica_*, manual_transfer, cash; legacy: mercadopago, transferencia, efectivo */
  metodoPago: varchar("metodo_pago", { length: 64 }),

  // Datos exclusivos de Delivery (pueden ser nulos si es takeaway)
  direccion: varchar("direccion", { length: 255 }),
  latitud: varchar("latitud", { length: 50 }),
  longitud: varchar("longitud", { length: 50 }),
  rapiboyTrackingUrl: varchar("rapiboy_tracking_url", { length: 512 }),
  rapiboyTripId: varchar("rapiboy_trip_id", { length: 100 }),

  // Puntos y Descuentos
  codigoDescuentoId: int("codigo_descuento_id").references(() => codigoDescuento.id),
  montoDescuento: decimal("monto_descuento", { precision: 10, scale: 2 }).default("0.00"),
  puntosGanados: int("puntos_ganados").default(0).notNull(),
  puntosUsados: int("puntos_usados").default(0).notNull(),
  puntosCanjeTipo: varchar("puntos_canje_tipo", { length: 50 }),
  descuentoPuntos: decimal("descuento_puntos", { precision: 10, scale: 2 }).default("0.00").notNull(),
  // Bonus de puntos resuelto y validado al crear el pedido (campaña o link personal). Se
  // acredita recién al confirmarse el pago, junto con los puntos de la compra.
  puntosBonus: int("puntos_bonus").default(0).notNull(),
  // 'campana' | 'recompra' — trazabilidad del incentivo, sin datos del link.
  puntosBonusOrigen: varchar("puntos_bonus_origen", { length: 20 }),
  // Clave idempotente del bonus. Un link personal trae un nonce firmado: dos pedidos desde el
  // mismo link no duplican los puntos. NULL = clave derivada del pedido (campaña).
  puntosBonusClave: varchar("puntos_bonus_clave", { length: 128 }),

  // Trazabilidad
  impreso: boolean("impreso").default(false).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  // Edición optimista de comandas POS. Las apps antiguas pueden ignorarlos.
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
  version: int("version").default(1).notNull(),
  deliveredAt: timestamp("delivered_at"),

  // ─── NUEVO: Notificar a whatsapp ─────────
  notificarWhatsapp: boolean("notificar_whatsapp").default(false),
  // Cuándo llegó el mensaje "Pedido #N" al WhatsApp vinculado del local (wa-vinculado). NULL = no
  // llegó, o el local no tiene el WhatsApp vinculado.
  whatsappConfirmadoAt: timestamp("whatsapp_confirmado_at"),

  // Demora informada al cliente por el admin (modo confirmación manual)
  demoraMinutos: int("demora_minutos"),
  // Horario solicitado por el cliente para recibir el pedido (ej: "21:30")
  horarioProgramado: varchar("horario_programado", { length: 20 }),

  // Repartidor asignado al pedido de delivery
  repartidorId: int("repartidor_id").references(() => repartidor.id),
  // Fee de delivery exacto cobrado al cliente (calculado por zona)
  deliveryFee: decimal("delivery_fee", { precision: 10, scale: 2 }),
  // Zona especial elegida en el checkout (country/barrio cerrado). Cuando existe,
  // `direccion` guarda el nombre de la zona y el fee sale de `zona_especial.precio`.
  zonaEspecialId: int("zona_especial_id").references(() => zonaEspecial.id, { onDelete: "set null" }),
  // Delivery fuera de las zonas con «Coordinar el envío»: el envío no se cobró y el local
  // acuerda el precio con el cliente por WhatsApp.
  envioACoordinar: boolean("envio_a_coordinar").default(false).notNull(),

  // Pedido grupal: items con clienteNombre individual (flujo sala/grupo)
  grupal: boolean("grupal").default(false).notNull(),

  // Pedido creado por el agente IA de WhatsApp
  creadoPorIa: boolean("creado_por_ia").default(false).notNull(),

  // Pedido anotado manualmente desde el POS del local (no se cobra comisión, a diferencia de los tomados por la web)
  anotadoManualmente: boolean("anotado_manualmente").default(false).notNull(),

  // AFIP / ARCA - facturación electrónica
  afipFacturado: boolean("afip_facturado").default(false).notNull(),
  afipCae: varchar("afip_cae", { length: 14 }),
  afipCaeFchVto: varchar("afip_cae_fch_vto", { length: 10 }),
  afipNumeroComprobante: int("afip_numero_comprobante"),
  afipPuntoDeVenta: int("afip_punto_de_venta"),
  afipPdfUrl: varchar("afip_pdf_url", { length: 512 }),
}, (table) => [
  index("idx_pedido_unificado_mesa_local_estado").on(table.mesaLocalId, table.estado),
  uniqueIndex("uq_pedido_restaurante_request").on(table.restauranteId, table.clientRequestId),
  index("idx_pedido_unificado_creado_por_usuario").on(table.creadoPorUsuarioId),
  index("idx_pedido_unificado_marketing_campana").on(table.restauranteId, table.marketingCampanaId, table.createdAt),
  index("idx_pedido_unificado_zona_especial").on(table.zonaEspecialId),
  index("idx_pedido_unificado_puntos_bonus_clave").on(table.puntosBonusClave),
  index("idx_pedido_unificado_puntos_bonus").on(table.restauranteId, table.marketingCampanaId, table.puntosBonus),
]);

export const itemPedidoUnificado = mysqlTable("item_pedido_unificado", {
  id: int("id").primaryKey().autoincrement(),
  pedidoId: int("pedido_id").references(() => pedidoUnificado.id, { onDelete: 'cascade' }).notNull(),
  productoId: int("producto_id").notNull(), // No le ponemos fk estricta por si borran el producto, no romper el historial
  varianteId: int("variante_id"),
  varianteNombre: varchar("variante_nombre", { length: 255 }),
  // Segunda elección opcional del producto (p. ej. tamaño + tipo de medallón).
  // Se conserva la variante original como precio base para retrocompatibilidad.
  varianteSecundariaId: int("variante_secundaria_id"),
  varianteSecundariaNombre: varchar("variante_secundaria_nombre", { length: 255 }),
  // Elecciones de los grupos de variantes extra (3º en adelante), copiadas al pedir:
  // [{ grupo, id, nombre, precio }] ordenado por grupo. NULL = sin grupos extra. Ver lib/variantes-extra.ts.
  variantesExtra: json("variantes_extra"),
  cantidad: int("cantidad").default(1).notNull(),
  // Cantidad de esta fila que ya fue enviada a cocina. Permite imprimir sólo
  // las unidades agregadas después de abrir una mesa, incluso tras un reload.
  cantidadImpresa: int("cantidad_impresa").default(0).notNull(),
  precioUnitario: decimal("precio_unitario", { precision: 10, scale: 2 }).notNull(),
  esCanjePuntos: boolean("es_canje_puntos").default(false),
  ingredientesExcluidos: json("ingredientes_excluidos"),
  agregados: json("agregados"),
  // Aclaración escrita por el cliente para este producto en particular.
  nota: varchar("nota", { length: 500 }),
  // Nombre del cliente que agregó este item (solo relevante en pedidos grupales)
  clienteNombre: varchar("cliente_nombre", { length: 255 }),
  // Teléfono del cliente que agregó este item (pedidos grupales / sala)
  clienteTelefono: varchar("cliente_telefono", { length: 50 }),
  // Cliente registrado en la base de clientes asociado a este item
  clienteId: int("cliente_id").references(() => cliente.id, { onDelete: 'set null' }),
});

// Pantalla de cocina (módulo `kds`): ítems que la cocina ya terminó. Tabla aparte para que la
// lista de pedidos del panel no dependa de ella. Sin fila = pendiente. Migración add_modulo_kds.sql.
export const kdsItemListo = mysqlTable("kds_item_listo", {
  itemPedidoId: int("item_pedido_id").primaryKey().references(() => itemPedidoUnificado.id, { onDelete: 'cascade' }),
  pedidoId: int("pedido_id").references(() => pedidoUnificado.id, { onDelete: 'cascade' }).notNull(),
  restauranteId: int("restaurante_id").references(() => restaurante.id, { onDelete: 'cascade' }).notNull(),
  listoAt: timestamp("listo_at").defaultNow().notNull(),
}, (table) => [
  index("idx_kds_item_listo_pedido").on(table.pedidoId),
  index("idx_kds_item_listo_restaurante").on(table.restauranteId),
]);

// Ledger de mutaciones POS. El actor se mantiene nullable para el historial previo.
export const pedidoUnificadoAuditoria = mysqlTable("pedido_unificado_auditoria", {
  id: int("id").primaryKey().autoincrement(),
  pedidoId: int("pedido_id").references(() => pedidoUnificado.id, { onDelete: 'cascade' }).notNull(),
  restauranteId: int("restaurante_id").references(() => restaurante.id).notNull(),
  itemPedidoId: int("item_pedido_id").references(() => itemPedidoUnificado.id, { onDelete: 'set null' }),
  usuarioRestauranteId: int("usuario_restaurante_id").references(() => usuarioRestaurante.id, { onDelete: 'set null' }),
  operacion: mysqlEnum("operacion", ["agregar_item", "editar_item", "eliminar_item", "editar_datos_pos"]).notNull(),
  actorTipo: varchar("actor_tipo", { length: 40 }).default("restaurante_admin").notNull(),
  antes: json("antes"),
  despues: json("despues"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  index("idx_pedido_unificado_auditoria_usuario_fecha").on(table.usuarioRestauranteId, table.createdAt),
]);

export const producto = mysqlTable("producto", {
  id: int("id").primaryKey().autoincrement(),
  // NULL conserva el catálogo habitual; asignado, sólo se vende en ese evento.
  eventoSucursalId: int("evento_sucursal_id").references(() => sucursal.id, { onDelete: "restrict" }),
  soloCanjePuntos: boolean("solo_canje_puntos").default(false).notNull(),
  restauranteId: int("restaurante_id").references(() => restaurante.id),
  categoriaId: int("categoria_id").references(() => categoria.id),
  nombre: varchar("nombre", { length: 255 }).notNull(),
  descripcion: varchar("descripcion", { length: 255 }),
  precio: decimal("precio", { precision: 10, scale: 2 }).notNull(),
  activo: boolean("activo").default(true),
  imagenUrl: varchar("imagen_url", { length: 255 }),
  // Fotos adicionales, en orden, que la tienda muestra en el detalle. `imagenUrl` sigue siendo la
  // portada. Array JSON de URLs de R2; NULL = sin galería. Ver lib/producto-imagenes.ts.
  imagenesExtra: json("imagenes_extra"),
  descuento: int("descuento").default(0),
  descuentoFechaInicio: timestamp("descuento_fecha_inicio"),
  descuentoFechaFin: timestamp("descuento_fecha_fin"),
  tieneVariantes: boolean("tiene_variantes").default(false).notNull(),
  // Textos configurables de cada paso del personalizador. Los defaults preservan
  // exactamente el copy que consumen las versiones anteriores de la tienda.
  tituloVariantesPrimarias: varchar("titulo_variantes_primarias", { length: 120 }).default("Elegí una opción").notNull(),
  tituloVariantesSecundarias: varchar("titulo_variantes_secundarias", { length: 120 }).default("Elegí también una segunda opción").notNull(),
  // Títulos de los grupos de variantes extra: índice i = `variante_producto.grupo` i + 3. NULL = sin grupos extra.
  titulosVariantesExtra: json("titulos_variantes_extra"),
  tituloExtrasPrimarios: varchar("titulo_extras_primarios", { length: 120 }).default("Extras").notNull(),
  tituloExtrasSecundarios: varchar("titulo_extras_secundarios", { length: 120 }).default("Extras").notNull(),
  permiteNota: boolean("permite_nota").default(false).notNull(),
  tituloNota: varchar("titulo_nota", { length: 120 }).default("¿Querés aclarar algo?").notNull(),
  // Orden manual de aparición dentro de su categoría (menor = primero). Configurable por el restaurante (drag & drop).
  orden: int("orden").default(0).notNull(),
  // Producto de ejemplo sembrado al configurar la tienda (lib/productos-ejemplo.ts): el panel lo
  // marca y no cuenta como carta propia; el dueño los quita todos juntos.
  esEjemplo: boolean("es_ejemplo").default(false).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  // Permite que las entidades Growth referencien producto junto con su tenant.
  uniqueIndex("uq_producto_restaurante_id").on(table.restauranteId, table.id),
  index("idx_producto_evento_sucursal").on(table.eventoSucursalId),
]);

export const varianteProducto = mysqlTable("variante_producto", {
  id: int("id").primaryKey().autoincrement(),
  productoId: int("producto_id")
    .references(() => producto.id, { onDelete: "cascade" })
    .notNull(),
  nombre: varchar("nombre", { length: 255 }).notNull(),
  precio: decimal("precio", { precision: 10, scale: 2 }).notNull(),
  // 1 = variante primaria con precio absoluto; 2 = segunda elección cuyo precio es un adicional;
  // 3+ = grupos extra, con la misma regla que el 2 y su título en `producto.titulos_variantes_extra`.
  grupo: int("grupo").default(1).notNull(),
  activo: boolean("activo").default(true).notNull(),
  // Costo de canje propio de la variante primaria (grupo 1). NULL = usa el de `producto_puntos`;
  // 0 = esta variante no se canjea. Reglas en `lib/puntos-variantes.ts`.
  puntosNecesarios: int("puntos_necesarios"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const categoria = mysqlTable("categoria", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id").references(() => restaurante.id),
  nombre: varchar("nombre", { length: 255 }).notNull(),
  // Las bebidas se destacan visualmente en las comandas de cocina.
  esBebida: boolean("es_bebida").default(false).notNull(),
  // Orden manual de aparición en la carta (menor = primero).
  orden: int("orden").default(0).notNull(),
  // Categoría creada junto con los productos de ejemplo: se borra con ellos si quedó vacía.
  esEjemplo: boolean("es_ejemplo").default(false).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  index("idx_categoria_restaurante_orden").on(table.restauranteId, table.orden, table.id),
]);

// Sala: equivalente a mesa para pedidos grupales (link in bio, sin QR físico)
export const sala = mysqlTable("sala", {
  id: int("id").primaryKey().autoincrement(),
  nombre: varchar("nombre", { length: 255 }).notNull(),
  restauranteId: int("restaurante_id").references(() => restaurante.id),
  token: varchar("token", { length: 255 }).unique().notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const ingrediente = mysqlTable("ingrediente", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id")
    .references(() => restaurante.id)
    .notNull(),
  nombre: varchar("nombre", { length: 255 }).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const productoIngrediente = mysqlTable(
  "producto_ingrediente",
  {
    id: int("id").primaryKey().autoincrement(),
    productoId: int("producto_id")
      .references(() => producto.id)
      .notNull(),
    ingredienteId: int("ingrediente_id")
      .references(() => ingrediente.id)
      .notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("uq_producto_ingrediente").on(
      table.productoId,
      table.ingredienteId,
    ),
  ],
);

export const agregado = mysqlTable("agregado", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id")
    .references(() => restaurante.id)
    .notNull(),
  nombre: varchar("nombre", { length: 255 }).notNull(),
  precio: decimal("precio", { precision: 10, scale: 2 })
    .default("0.00")
    .notNull(),
  // Si está desactivado, no se ofrece en ningún producto de la app cliente
  activo: boolean("activo").default(true).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const productoAgregado = mysqlTable(
  "producto_agregado",
  {
    id: int("id").primaryKey().autoincrement(),
    productoId: int("producto_id")
      .references(() => producto.id)
      .notNull(),
    agregadoId: int("agregado_id")
      .references(() => agregado.id)
      .notNull(),
    // 1 = extras primarios; 2 = extras secundarios (se muestran después).
    grupo: int("grupo").default(1).notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("uq_producto_agregado").on(table.productoId, table.agregadoId),
    index("idx_producto_agregado_grupo").on(table.productoId, table.grupo),
  ],
);

// Etiquetas de productos (únicas por restaurante, asociadas a un solo producto)
export const etiqueta = mysqlTable(
  "etiqueta",
  {
    id: int("id").primaryKey().autoincrement(),
    restauranteId: int("restaurante_id")
      .references(() => restaurante.id)
      .notNull(),
    productoId: int("producto_id")
      .references(() => producto.id)
      .notNull(),
    nombre: varchar("nombre", { length: 100 }).notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("unique_restaurante_nombre").on(
      table.restauranteId,
      table.nombre,
    ),
  ],
);


export const cliente = mysqlTable("cliente", {
  telefonoNormalizado: varchar("telefono_normalizado", { length: 20 }),
  updatedAt: timestamp("updated_at").defaultNow().onUpdateNow().notNull(),
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id")
    .references(() => restaurante.id)
    .notNull(),
  nombre: varchar("nombre", { length: 255 }).notNull(),
  telefono: varchar("telefono", { length: 50 }).notNull(),
  direccion: varchar("direccion", { length: 255 }),
  puntos: int("puntos").default(0).notNull(),
  // Motor de Recompra · 4.5 (protección de la base) — opt-out de mensajes de MARKETING.
  // Si el cliente pide la baja (respondió "BAJA"/"STOP" por WhatsApp), no se lo contacta más
  // con recupero/campañas. NO afecta los mensajes transaccionales (pedido/pago), que siempre salen.
  marketingOptOut: boolean("marketing_opt_out").default(false).notNull(),
  marketingOptOutAt: timestamp("marketing_opt_out_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("uq_cliente_restaurante_id").on(table.restauranteId, table.id),
  index("idx_cliente_restaurante_telefono").on(table.restauranteId, table.telefonoNormalizado),
  // Se aplica sólo en la segunda migración, después de consolidar y auditar.
  uniqueIndex("uq_cliente_restaurante_telefono").on(table.restauranteId, table.telefonoNormalizado),
]);

// Verificación de registro por WhatsApp (onboarding self-serve por código OTP).
// Cada fila es una "sesión de espera de código" única, identificada por un UUID.
export const registroTelefono = mysqlTable("registro_telefono", {
  // UUID que identifica esta sesión de verificación; es lo que ve el frontend en la URL de espera.
  id: varchar("id", { length: 36 }).primaryKey(),
  telefono: varchar("telefono", { length: 50 }).notNull(),
  // Hash bcrypt del código de 6 dígitos. Nunca se guarda el código en texto plano.
  codigoHash: varchar("codigo_hash", { length: 255 }).notNull(),
  // Intentos fallidos de ingreso del código (para bloquear fuerza bruta).
  intentos: int("intentos").default(0).notNull(),
  verificado: boolean("verificado").default(false).notNull(),
  // Se completa una vez que la verificación crea la cuenta.
  restauranteId: int("restaurante_id").references(() => restaurante.id),
  expiraEn: timestamp("expira_en").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// Códigos de descuento con cupos limitados
export const codigoDescuento = mysqlTable(
  "codigo_descuento",
  {
    id: int("id").primaryKey().autoincrement(),
    restauranteId: int("restaurante_id")
      .references(() => restaurante.id)
      .notNull(),
    codigo: varchar("codigo", { length: 50 }).notNull(),
    tipo: mysqlEnum("tipo", ["porcentaje", "monto_fijo", "envio_gratis"]).notNull(),
    valor: decimal("valor", { precision: 10, scale: 2 }).notNull(),
    limiteUsos: int("limite_usos"),
    usosActuales: int("usos_actuales").default(0).notNull(),
    montoMinimo: decimal("monto_minimo", { precision: 10, scale: 2 }).default("0.00"),
    fechaInicio: timestamp("fecha_inicio"),
    fechaFin: timestamp("fecha_fin"),
    activo: boolean("activo").default(true).notNull(),
    // Distingue los cupones que el sistema emite solo (un Smart Link `GROWTH-*`,
    // una micro-campaña `CRECE-*` o un toque del Motor de Recompra `VOLVE*`) de
    // los que el dueño creó a propósito en Clientes/Cupones. Un cupón por
    // destinatario inunda esa pantalla, así que la lista los excluye por defecto.
    generadoAutomaticamente: boolean("generado_automaticamente").default(false).notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("uq_restaurante_codigo").on(table.restauranteId, table.codigo),
    uniqueIndex("uq_codigo_descuento_restaurante_id").on(table.restauranteId, table.id),
    index("idx_codigo_descuento_rest_auto").on(table.restauranteId, table.generadoAutomaticamente),
  ]
);

export const CATEGORIAS_CAMPANA = [
  "historias_instagram",
  "reels_tiktok",
  "pauta_digital",
  "qr_salon_mostrador",
  "volantes_packaging",
  "whatsapp_difusion",
  "influencers_colaboraciones",
] as const;
export type CategoriaCampana = (typeof CATEGORIAS_CAMPANA)[number];

// Crecimiento · campañas y Smart Links. Los enlaces personalizados viven en
// `marketing_enlace` (T06); esta tabla contiene la definición durable de la
// campaña y sus parámetros de adquisición/recompra.
export const marketingCampana = mysqlTable("marketing_campana", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id").references(() => restaurante.id).notNull(),
  nombre: varchar("nombre", { length: 255 }).notNull(),
  // Estable después de publicar: editar el nombre nunca regenera el slug.
  diaSemana: tinyint("dia_semana"),
  slug: varchar("slug", { length: 191 }).notNull(),
  tipo: mysqlEnum("tipo", ["adquisicion", "recompra", "retencion", "lo_mismo", "reactivacion"]).notNull(),
  categoria: mysqlEnum("categoria", [
    "historias_instagram",
    "reels_tiktok",
    "pauta_digital",
    "qr_salon_mostrador",
    "volantes_packaging",
    "whatsapp_difusion",
    "influencers_colaboraciones",
  ]),
  recetaCodigo: varchar("receta_codigo", { length: 64 }),
  estado: mysqlEnum("estado", ["borrador", "activa", "inactiva"])
    .default("borrador")
    .notNull(),
  destinoTipo: mysqlEnum("destino_tipo", ["tienda", "producto", "carrito"])
    .default("tienda")
    .notNull(),
  productoId: int("producto_id").references(() => producto.id, { onDelete: "set null" }),
  carritoRep: varchar("carrito_rep", { length: 2048 }),
  codigoDescuentoId: int("codigo_descuento_id").references(() => codigoDescuento.id, { onDelete: "set null" }),
  // Oferta simple de producto. Es independiente de codigo_descuento porque el
  // beneficio se aplica únicamente al producto de la campaña, no al carrito.
  descuentoProductoPorcentaje: int("descuento_producto_porcentaje").default(0).notNull(),
  // Beneficio del link: descuento (oferta de producto) o puntos extra acreditados al despachar.
  // Son excluyentes: un link nunca promete las dos cosas.
  beneficioTipo: mysqlEnum("beneficio_tipo", ["descuento", "puntos"]).default("descuento").notNull(),
  puntosBeneficio: int("puntos_beneficio").default(0).notNull(),
  puntosMontoMinimo: decimal("puntos_monto_minimo", { precision: 10, scale: 2 }).default("0.00").notNull(),
  // Presupuesto de la campaña de puntos: cuántos pedidos pueden otorgar el bonus y cuántas
  // veces lo puede recibir un mismo cliente. NULL en el total = sin límite explícito (igual
  // queda el cupo por cliente de la configuración del club).
  puntosLimiteOtorgamientos: int("puntos_limite_otorgamientos"),
  puntosLimitePorCliente: int("puntos_limite_por_cliente").default(1).notNull(),
  limiteUsos: int("limite_usos"),
  usosActuales: int("usos_actuales").default(0).notNull(),
  fechaInicio: timestamp("fecha_inicio"),
  fechaFin: timestamp("fecha_fin"),
  // Contador compacto: una visita atribuible por sesión/campaña. No se crea
  // una fila marketing_evento por cada apertura del Smart Link.
  visitas: int("visitas").default(0).notNull(),
  utmSource: varchar("utm_source", { length: 255 }),
  utmMedium: varchar("utm_medium", { length: 255 }),
  utmCampaign: varchar("utm_campaign", { length: 255 }),
  utmTerm: varchar("utm_term", { length: 255 }),
  utmContent: varchar("utm_content", { length: 255 }),
  inversionManual: decimal("inversion_manual", { precision: 14, scale: 2 })
    .default("0.00")
    .notNull(),
  usaGrupoControl: boolean("usa_grupo_control").default(false).notNull(),
  activadaAt: timestamp("activada_at"),
  desactivadaAt: timestamp("desactivada_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("uq_marketing_campana_restaurante_slug").on(table.restauranteId, table.slug),
  uniqueIndex("uq_marketing_campana_restaurante_id").on(table.restauranteId, table.id),
  index("idx_marketing_campana_restaurante_estado").on(table.restauranteId, table.estado, table.createdAt),
  index("idx_marketing_campana_producto").on(table.productoId),
  index("idx_marketing_campana_codigo_descuento").on(table.codigoDescuentoId),
  check("chk_marketing_campana_inversion", sql`${table.inversionManual} >= 0`),
  check("chk_marketing_campana_descuento_producto", sql`${table.descuentoProductoPorcentaje} BETWEEN 0 AND 100`),
  check("chk_marketing_campana_limite_usos", sql`${table.limiteUsos} IS NULL OR ${table.limiteUsos} > 0`),
  check("chk_marketing_campana_usos_actuales", sql`${table.usosActuales} >= 0`),
  check("chk_marketing_campana_visitas", sql`${table.visitas} >= 0`),
]);

// Una sesión de storefront dura 30 minutos desde la última actividad (la
// política se implementa en T07). Se guardan first/last touch por separado para
// que el modelo de atribución sea explícito y no dependa del orden de eventos.
export const marketingSesion = mysqlTable("marketing_sesion", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id").references(() => restaurante.id).notNull(),
  sesionUuid: varchar("sesion_uuid", { length: 64 }).notNull(),
  visitorId: varchar("visitor_id", { length: 64 }).notNull(),
  firstTouchTipo: mysqlEnum("first_touch_tipo", ["directo", "campana", "receta"])
    .default("directo")
    .notNull(),
  firstTouchCampanaId: int("first_touch_campana_id").references(() => marketingCampana.id),
  firstTouchRecetaCodigo: varchar("first_touch_receta_codigo", { length: 64 }),
  firstTouchAt: timestamp("first_touch_at").notNull(),
  lastTouchTipo: mysqlEnum("last_touch_tipo", ["directo", "campana", "receta"])
    .default("directo")
    .notNull(),
  lastTouchCampanaId: int("last_touch_campana_id").references(() => marketingCampana.id),
  lastTouchRecetaCodigo: varchar("last_touch_receta_codigo", { length: 64 }),
  lastTouchAt: timestamp("last_touch_at").notNull(),
  expiraAt: timestamp("expira_at").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("uq_marketing_sesion_restaurante_uuid").on(table.restauranteId, table.sesionUuid),
  index("idx_marketing_sesion_restaurante_visitor").on(table.restauranteId, table.visitorId, table.lastTouchAt),
  index("idx_marketing_sesion_restaurante_expira").on(table.restauranteId, table.expiraAt),
  index("idx_marketing_sesion_first_campana").on(table.firstTouchCampanaId),
  index("idx_marketing_sesion_last_campana").on(table.lastTouchCampanaId),
  check("chk_marketing_sesion_touch", sql`${table.lastTouchAt} >= ${table.firstTouchAt}`),
  check("chk_marketing_sesion_expira", sql`${table.expiraAt} >= ${table.lastTouchAt}`),
]);

// Eventos analíticos recibidos desde storefront. `evento_uuid` es generado por
// el cliente y su unicidad por restaurante vuelve seguros los reintentos/batches.
export const marketingEvento = mysqlTable("marketing_evento", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id").references(() => restaurante.id).notNull(),
  // La sesión mejora el análisis, pero los eventos con touch explícito deben
  // sobrevivir aunque storage/sesión fallen en el navegador.
  marketingSesionId: int("marketing_sesion_id").references(() => marketingSesion.id),
  sesionUuid: varchar("sesion_uuid", { length: 64 }),
  campanaId: int("campana_id").references(() => marketingCampana.id),
  eventoUuid: varchar("evento_uuid", { length: 64 }).notNull(),
  tipo: mysqlEnum("tipo", [
    "session_start",
    "product_view",
    "add_to_cart",
    "checkout_start",
    "purchase",
  ]).notNull(),
  productoId: int("producto_id").references(() => producto.id, { onDelete: "set null" }),
  pedidoUnificadoId: int("pedido_unificado_id").references(() => pedidoUnificado.id, { onDelete: "set null" }),
  cantidad: int("cantidad"),
  valor: decimal("valor", { precision: 14, scale: 2 }),
  metadata: json("metadata"),
  ocurridoAt: timestamp("ocurrido_at").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("uq_marketing_evento_restaurante_uuid").on(table.restauranteId, table.eventoUuid),
  index("idx_marketing_evento_sesion_fecha").on(table.marketingSesionId, table.ocurridoAt),
  index("idx_marketing_evento_campana_fecha").on(table.restauranteId, table.campanaId, table.ocurridoAt),
  index("idx_marketing_evento_sesion_uuid").on(table.restauranteId, table.sesionUuid),
  index("idx_marketing_evento_restaurante_tipo_fecha").on(table.restauranteId, table.tipo, table.ocurridoAt),
  index("idx_marketing_evento_pedido").on(table.pedidoUnificadoId),
  index("idx_marketing_evento_producto").on(table.productoId),
  check("chk_marketing_evento_cantidad", sql`${table.cantidad} IS NULL OR ${table.cantidad} > 0`),
  check("chk_marketing_evento_valor", sql`${table.valor} IS NULL OR ${table.valor} >= 0`),
]);

// Atribución auditable y separada del pedido operativo. Los importes son
// snapshots: los reportes pueden conciliar qué se atribuyó aunque luego cambie
// el pedido. Un pedido sólo puede atribuirse una vez dentro de cada tenant.
export const pedidoMarketingAtribucion = mysqlTable("pedido_marketing_atribucion", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id").references(() => restaurante.id).notNull(),
  pedidoUnificadoId: int("pedido_unificado_id").references(() => pedidoUnificado.id).notNull(),
  // La sesión es contexto analítico best-effort. Una compra con slug de
  // campaña explícito debe poder atribuirse aunque el navegador haya bloqueado
  // storage/tracking o la sesión haya expirado.
  marketingSesionId: int("marketing_sesion_id").references(() => marketingSesion.id),
  campanaId: int("campana_id").references(() => marketingCampana.id),
  origen: mysqlEnum("origen", ["campana", "receta"]).notNull(),
  recetaCodigo: varchar("receta_codigo", { length: 64 }),
  modelo: mysqlEnum("modelo", ["first_touch", "last_touch"])
    .default("last_touch")
    .notNull(),
  revenueAtribuido: decimal("revenue_atribuido", { precision: 14, scale: 2 })
    .default("0.00")
    .notNull(),
  descuentoAtribuido: decimal("descuento_atribuido", { precision: 14, scale: 2 })
    .default("0.00")
    .notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("uq_pedido_marketing_atrib_rest_pedido").on(table.restauranteId, table.pedidoUnificadoId),
  index("idx_pedido_marketing_atrib_sesion").on(table.marketingSesionId),
  index("idx_pedido_marketing_atrib_campana_fecha").on(table.restauranteId, table.campanaId, table.createdAt),
  check("chk_pedido_marketing_atrib_revenue", sql`${table.revenueAtribuido} >= 0`),
  check("chk_pedido_marketing_atrib_descuento", sql`${table.descuentoAtribuido} >= 0`),
]);

// Acción comercial durable. El token público nunca se persiste: sólo queda su
// SHA-256, globalmente único. Las FKs compuestas impiden relacionar por error
// una campaña, cliente, producto o cupón perteneciente a otro restaurante.
export const marketingEnlace = mysqlTable("marketing_enlace", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id").references(() => restaurante.id).notNull(),
  campanaId: int("campana_id"),
  clienteId: int("cliente_id"),
  recetaCodigo: varchar("receta_codigo", { length: 64 }),
  tokenHash: varchar("token_hash", { length: 64 }).notNull(),
  idempotenciaClave: varchar("idempotencia_clave", { length: 128 }).notNull(),
  destinoTipo: mysqlEnum("destino_tipo", ["tienda", "producto", "carrito"])
    .default("tienda")
    .notNull(),
  productoId: int("producto_id"),
  carritoRep: varchar("carrito_rep", { length: 2048 }),
  codigoDescuentoId: int("codigo_descuento_id"),
  textoSugerido: varchar("texto_sugerido", { length: 4096 }),
  expiraAt: timestamp("expira_at"),
  activo: boolean("activo").default(true).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("uq_marketing_enlace_token_hash").on(table.tokenHash),
  uniqueIndex("uq_marketing_enlace_rest_idempotencia").on(table.restauranteId, table.idempotenciaClave),
  uniqueIndex("uq_marketing_enlace_restaurante_id").on(table.restauranteId, table.id),
  index("idx_marketing_enlace_rest_campana").on(table.restauranteId, table.campanaId, table.createdAt),
  index("idx_marketing_enlace_rest_cliente").on(table.restauranteId, table.clienteId, table.createdAt),
  index("idx_marketing_enlace_rest_vigencia").on(table.restauranteId, table.activo, table.expiraAt),
  foreignKey({
    name: "fk_marketing_enlace_campana_tenant",
    columns: [table.restauranteId, table.campanaId],
    foreignColumns: [marketingCampana.restauranteId, marketingCampana.id],
  }),
  foreignKey({
    name: "fk_marketing_enlace_cliente_tenant",
    columns: [table.restauranteId, table.clienteId],
    foreignColumns: [cliente.restauranteId, cliente.id],
  }),
  foreignKey({
    name: "fk_marketing_enlace_producto_tenant",
    columns: [table.restauranteId, table.productoId],
    foreignColumns: [producto.restauranteId, producto.id],
  }),
  foreignKey({
    name: "fk_marketing_enlace_descuento_tenant",
    columns: [table.restauranteId, table.codigoDescuentoId],
    foreignColumns: [codigoDescuento.restauranteId, codigoDescuento.id],
  }),
  check("chk_marketing_enlace_expira", sql`${table.expiraAt} IS NULL OR ${table.expiraAt} >= ${table.createdAt}`),
]);

// Ledger de preparación y entrega. `copiado` y `wa_me` sólo pueden registrar
// preparación/apertura; la semántica de transición se implementará en T14/T16.
export const marketingContacto = mysqlTable("marketing_contacto", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id").references(() => restaurante.id).notNull(),
  enlaceId: int("enlace_id").notNull(),
  clienteId: int("cliente_id"),
  canal: mysqlEnum("canal", ["copiado", "wa_me", "piru_whatsapp", "otro"]).notNull(),
  estado: mysqlEnum("estado", ["preparado", "abierto", "reservado", "enviado", "fallido", "revertido"])
    .default("preparado")
    .notNull(),
  idempotenciaClave: varchar("idempotencia_clave", { length: 128 }).notNull(),
  proveedor: varchar("proveedor", { length: 64 }),
  proveedorMessageId: varchar("proveedor_message_id", { length: 255 }),
  costoMensajes: decimal("costo_mensajes", { precision: 14, scale: 2 })
    .default("0.00")
    .notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
  enviadoAt: timestamp("enviado_at"),
}, (table) => [
  uniqueIndex("uq_marketing_contacto_rest_idempotencia").on(table.restauranteId, table.idempotenciaClave),
  uniqueIndex("uq_marketing_contacto_proveedor_mensaje").on(table.proveedor, table.proveedorMessageId),
  index("idx_marketing_contacto_rest_enlace").on(table.restauranteId, table.enlaceId, table.canal, table.estado),
  index("idx_marketing_contacto_rest_cliente").on(table.restauranteId, table.clienteId, table.createdAt),
  index("idx_marketing_contacto_rest_estado").on(table.restauranteId, table.estado, table.createdAt),
  foreignKey({
    name: "fk_marketing_contacto_enlace_tenant",
    columns: [table.restauranteId, table.enlaceId],
    foreignColumns: [marketingEnlace.restauranteId, marketingEnlace.id],
  }),
  foreignKey({
    name: "fk_marketing_contacto_cliente_tenant",
    columns: [table.restauranteId, table.clienteId],
    foreignColumns: [cliente.restauranteId, cliente.id],
  }),
  check("chk_marketing_contacto_costo", sql`${table.costoMensajes} >= 0`),
  check("chk_marketing_contacto_enviado", sql`${table.enviadoAt} IS NULL OR ${table.enviadoAt} >= ${table.createdAt}`),
]);

// Horarios de atención del restaurante (múltiples turnos por día)
export const horarioRestaurante = mysqlTable("horario_restaurante", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id")
    .references(() => restaurante.id)
    .notNull(),
  diaSemana: int("dia_semana").notNull(), // 0=Domingo, 1=Lunes ... 6=Sábado
  horaApertura: varchar("hora_apertura", { length: 5 }).notNull(), // "HH:mm"
  horaCierre: varchar("hora_cierre", { length: 5 }).notNull(), // "HH:mm"
});

export const franjaHorarioPedido = mysqlTable("franja_horario_pedido", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id")
    .references(() => restaurante.id)
    .notNull(),
  nombre: varchar("nombre", { length: 255 }).notNull(), // ej: "Almuerzo", "Cena"
  horaInicio: varchar("hora_inicio", { length: 5 }).notNull(), // "HH:mm"
  horaFin: varchar("hora_fin", { length: 5 }).notNull(), // "HH:mm"
  activo: boolean("activo").default(true).notNull(),
  // Cupo de pedidos pagados que admite la franja por día. null = sin límite.
  // Cuando la cantidad de pedidos pagados de hoy en esta franja alcanza el cupo,
  // la franja deja de ofrecerse en la app cliente (no bloquea creación de pedidos ni pagos).
  cupo: int("cupo"),
  // Momento del último reseteo manual del cupo. Al contar los pedidos pagados de la franja,
  // solo se cuentan los creados a partir de este instante (permite "liberar" la franja a mano).
  cupoReseteadoAt: timestamp("cupo_reseteado_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// Zonas de delivery con polígonos y precios dinámicos
export const zonaDelivery = mysqlTable("zona_delivery", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id")
    .references(() => restaurante.id)
    .notNull(),
  sucursalId: int("sucursal_id").references(() => sucursal.id),
  nombre: varchar("nombre", { length: 255 }).notNull(),
  precio: decimal("precio", { precision: 10, scale: 2 }).notNull(),
  poligono: json("poligono").notNull(), // Array de {lat: number, lng: number}
  color: varchar("color", { length: 50 }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// Historial de mensajes WhatsApp enviados a clientes
export const mensajeWhatsapp = mysqlTable("mensaje_whatsapp", {
  id: int("id").primaryKey().autoincrement(),
  pedidoUnificadoId: int("pedido_unificado_id").references(() => pedidoUnificado.id),
  restauranteId: int("restaurante_id").references(() => restaurante.id).notNull(),
  telefono: varchar("telefono", { length: 50 }).notNull(),
  tipo: mysqlEnum("tipo_mensaje", ["pedido_confirmado", "pedido_despachado", "zona_especial_llegada"]),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// Claim durable de idempotencia para los envíos automáticos a clientes. Se separa
// del historial porque el claim debe existir ANTES de llamar a Meta: de ese modo
// dos webhooks concurrentes no pueden enviar dos veces el mismo aviso.
export const envioWhatsappIdempotencia = mysqlTable("envio_whatsapp_idempotencia", {
  id: int("id").primaryKey().autoincrement(),
  pedidoUnificadoId: int("pedido_unificado_id")
    .references(() => pedidoUnificado.id)
    .notNull(),
  restauranteId: int("restaurante_id")
    .references(() => restaurante.id)
    .notNull(),
  tipo: varchar("tipo", { length: 50 }).notNull(),
  estado: mysqlEnum("estado", ["procesando", "enviado", "fallido"])
    .default("procesando")
    .notNull(),
  metaMessageId: varchar("meta_message_id", { length: 255 }),
  error: varchar("error", { length: 1000 }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("uq_envio_whatsapp_pedido_tipo").on(table.pedidoUnificadoId, table.tipo),
  index("idx_envio_whatsapp_restaurante_fecha").on(table.restauranteId, table.createdAt),
]);

// Motor de Recompra · playbook de recupero de dormidos (tarea 4.2).
// Un registro por cada "toque" de recupero enviado a un cliente. Sostiene la
// escalera de incentivos (nivel 1 sin descuento → 2 con 10% → 3 con 20% + vencimiento):
// el próximo nivel se deriva de cuántos toques se enviaron DESPUÉS de su último pedido
// (si el cliente volvió a pedir, la escalera se reinicia sola). Es, además, la base de
// la futura atribución honesta (4.4): quién fue contactado, cuándo y con qué incentivo.
export const recuperoCliente = mysqlTable("recupero_cliente", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id").references(() => restaurante.id).notNull(),
  clienteId: int("cliente_id").references(() => cliente.id).notNull(),
  telefono: varchar("telefono", { length: 50 }).notNull(),
  // Escalón de la escalera de incentivos (1, 2 o 3).
  nivel: int("nivel").notNull(),
  // Tramo del goteo que se mandó (1º, 2º o 3º). `nivel` es la escalera y manda el avance; `toque`
  // es el copy que el operador eligió. Difieren sólo en el envío manual forzado (elegir el 3º
  // cuando la escalera va por el 2º), y esa divergencia es lo que hay que poder auditar.
  toque: tinyint("toque"),
  descuentoPorcentaje: int("descuento_porcentaje").default(0).notNull(),
  // Puntos extra prometidos/otorgados por este toque (0 = ninguno). `beneficio_tipo` distingue
  // el descuento de los puntos: los dos ejes nunca se suman en el mismo envío.
  puntosOtorgados: int("puntos_otorgados").default(0).notNull(),
  beneficioTipo: varchar("beneficio_tipo", { length: 20 }),
  // Código de descuento generado para este toque (null en el nivel 1, que no lleva descuento).
  codigoDescuento: varchar("codigo_descuento", { length: 50 }),
  // Segmento del cliente al momento del envío (para atribución posterior).
  segmento: varchar("segmento", { length: 20 }),
  // 'lo_mismo' | 'reactivacion' — con qué modalidad de link salió (lo_mismo nunca lleva descuento).
  modalidad: varchar("modalidad", { length: 20 }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});


// Motor de Recompra · configuración DEL LOCAL (una fila por restaurante).
// El cupo diario y el modo dejan de vivir en la campaña: con varias tandas corriendo a la vez, el
// cupo protege el número de WhatsApp del local, no una tanda puntual. Sin fila, el código devuelve
// los defaults (misma convención que `configuracion_puntos`), así que ningún local necesita backfill.
export const configMotorRecompra = mysqlTable("config_motor_recompra", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id")
    .references(() => restaurante.id, { onDelete: "cascade" })
    .unique()
    .notNull(),
  // 'activa' | 'pausada_manual' | 'pausada_sin_saldo' — la pausa es del LOCAL: pausa todo su goteo.
  estado: varchar("estado", { length: 20 }).default("activa").notNull(),
  // 'automatico' (drena con Meta Cloud API, consume 1 crédito marketing) | 'manual' (el operador copia).
  modo: varchar("modo", { length: 20 }).default("manual").notNull(),
  // Techo de envíos por día del local. No es una promesa: cada cliente cae en su día y horario.
  cupoDiario: int("cupo_diario").default(30).notNull(),
  // Días entre el 1º y el 2º toque, y entre el 2º y el 3º. El piso de 48 hs es un invariante anti-spam:
  // la configuración sólo puede estirarlo, nunca acortarlo (lo aplica `recompra-goteo.ts`).
  toqueHasta: tinyint("toque_hasta").default(3).notNull(),
  diasToque2: int("dias_toque_2").default(2).notNull(),
  diasToque3: int("dias_toque_3").default(2).notNull(),
  // % del lote que se aparta como grupo de control (atribución honesta). No recibe toques ni gasta cupo.
  porcentajeControl: int("porcentaje_control").default(10).notNull(),
  // Día de Argentina "YYYY-MM-DD" del último drenaje: idempotencia diaria del tick.
  ultimoDrenajeDia: varchar("ultimo_drenaje_dia", { length: 10 }),
  // Aviso al dueño cuando el motor se pausa por saldo (uno solo, después 1 recordatorio por semana).
  avisoSinSaldoAt: timestamp("aviso_sin_saldo_at"),
  updatedAt: timestamp("updated_at").defaultNow().onUpdateNow().notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// Motor de Recompra · 4.4 — Campaña de recompra (envío batch) + grupo de control.
// Cada "encendido del motor" es una campaña: se detecta la cohorte recuperable, se aparta al azar
// un 10% de cada segmento como GRUPO DE CONTROL (no se contacta) y al resto se le envía el toque.
// Guardar quién quedó en control es lo que hace posible la atribución honesta ("los contactados
// volvieron al X% vs Y% los de control"). Imposible de reconstruir después: por eso va desde el día 1.
export const campanaRecompra = mysqlTable("campana_recompra", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id").references(() => restaurante.id).notNull(),
  totalDetectados: int("total_detectados").default(0).notNull(),
  totalContactados: int("total_contactados").default(0).notNull(),
  totalControl: int("total_control").default(0).notNull(),
  totalFallidos: int("total_fallidos").default(0).notNull(),
  // ── Motor de Recompra · goteo (piloto automático) — campos aditivos ──────────
  // El modelo dejó de ser "batch masivo por click" para ser una CAMPAÑA PERSISTENTE
  // que gotea a ritmo diario. Con las programaciones explícitas pueden convivir VARIAS por local
  // (una por tanda programada); `origen` distingue las tanda nuevas del goteo persistente legacy.
  // 'activa' | 'pausada_sin_saldo' | 'pausada_manual' | 'completada'
  estado: varchar("estado", { length: 20 }),
  // 'automatico' | 'manual' — en manual el admin copia y envía él mismo; en automático drena con Meta API.
  // LEGACY: el modo vigente es el de `config_motor_recompra` (es del local, no de la tanda).
  modo: varchar("modo", { length: 20 }).default("automatico").notNull(),
  // Cupo diario de envíos (warm-up del número + cocina sin picos). Configurable por local, con tope duro de sistema.
  // LEGACY: el cupo vigente es el de `config_motor_recompra` (protege el número del local, no una tanda).
  cupoDiario: int("cupo_diario").default(30).notNull(),
  // ── Programaciones (el modelo explícito) — campos aditivos ──────────────────
  // Cada "programación" es una fila de esta tabla con su especificación. 'goteo' son las campañas
  // persistentes legacy (sus filas ya agendadas se drenan, pero no generan toques nuevos);
  // 'programada' es una tanda que el dueño programó desde la pantalla del motor.
  origen: varchar("origen", { length: 20 }).default("goteo").notNull(),
  // Segmento elegido en la tanda. NULL = "en general" (todos los segmentos recuperables).
  segmento: varchar("segmento", { length: 20 }),
  // N que pidió el dueño: mensajes ENVIADOS. El control se aparta de los siguientes de la lista.
  cantidadObjetivo: int("cantidad_objetivo"),
  // Hasta qué toque llega la tanda (1 = sólo primeros toques, 2 = 1º y 2º, 3 = los tres).
  toqueHasta: tinyint("toque_hasta").default(1).notNull(),
  // Overrides de espaciado de ESTA tanda. NULL = usa los días de `config_motor_recompra`.
  diasToque2: int("dias_toque_2"),
  diasToque3: int("dias_toque_3"),
  // Override del % de control de ESTA tanda. NULL = usa el del local.
  porcentajeControl: int("porcentaje_control"),
  fechaObjetivo: varchar("fecha_objetivo", { length: 10 }),
  horaObjetivo: tinyint("hora_objetivo"),
  mensajePersonalizado: text("mensaje_personalizado"),
  descuentoPorcentaje: tinyint("descuento_porcentaje"),
  programadaAt: timestamp("programada_at"),
  // Contador del día en curso (día de Argentina "YYYY-MM-DD") y cuántos se enviaron ese día.
  diaContador: varchar("dia_contador", { length: 10 }),
  enviadosHoy: int("enviados_hoy").default(0).notNull(),
  // Total acumulado de mensajes enviados por esta campaña (para el marcador diario).
  totalEnviados: int("total_enviados").default(0).notNull(),
  // Protección contra la súplica: se avisa una sola vez al pausar por saldo, luego 1 recordatorio/semana.
  avisoSinSaldoAt: timestamp("aviso_sin_saldo_at"),
  activadaAt: timestamp("activada_at"),
  pausadaAt: timestamp("pausada_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const campanaRecompraCliente = mysqlTable("campana_recompra_cliente", {
  id: int("id").primaryKey().autoincrement(),
  campanaId: int("campana_id").references(() => campanaRecompra.id).notNull(),
  restauranteId: int("restaurante_id").references(() => restaurante.id).notNull(),
  clienteId: int("cliente_id").references(() => cliente.id).notNull(),
  // 'contactado' | 'control' — el control es el 10% apartado al azar (atribución honesta).
  rol: varchar("rol", { length: 20 }).notNull(),
  segmento: varchar("segmento", { length: 20 }),
  // Escalón de la escalera enviado (null en control).
  nivel: int("nivel"),
  codigoDescuento: varchar("codigo_descuento", { length: 50 }),
  envioOk: boolean("envio_ok").default(false).notNull(),
  // Snapshots al momento de la campaña, para medir la atribución después (¿volvió a pedir?).
  totalGastadoSnapshot: decimal("total_gastado_snapshot", { precision: 12, scale: 2 }).default("0.00"),
  ultimoPedidoAtSnapshot: timestamp("ultimo_pedido_at_snapshot"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});


// Motor de Recompra · goteo — COLA DE ENVÍOS (piloto automático).
// El corazón del rediseño: en vez de mandar todo de una, la campaña deja pendientes en esta cola y
// un job diario los gotea al ritmo del cupo. Dos poblaciones:
//   - 'flujo'  → clientes que cruzan HOY su umbral personal (máxima prioridad, nunca se posponen).
//   - 'stock'  → el backlog de ya-fríos al encender (se drena por prioridad: segmento × ticket).
// Regla sagrada: si el cliente hace un pedido, su fila pendiente pasa a 'salido' (no se lo contacta).
export const colaRecompra = mysqlTable("cola_recompra", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id").references(() => restaurante.id).notNull(),
  campanaId: int("campana_id").references(() => campanaRecompra.id).notNull(),
  clienteId: int("cliente_id").references(() => cliente.id).notNull(),
  telefono: varchar("telefono", { length: 50 }),
  segmento: varchar("segmento", { length: 20 }),
  // Prioridad para drenar el stock: peso del segmento × ticket histórico (más alto = antes).
  prioridad: decimal("prioridad", { precision: 14, scale: 2 }).default("0.00"),
  // 'flujo' | 'stock'
  poblacion: varchar("poblacion", { length: 10 }).notNull(),
  // 'contactado' | 'control' (el 10% apartado para la atribución honesta).
  rol: varchar("rol", { length: 20 }).default("contactado").notNull(),
  // Cuándo debería salir: flujo → hoy; stock → lo antes posible ajustado a su mejor día/franja.
  // Día y minuto locales de Argentina; dueDate es el piso del ciclo, no una cita vencida.
  diaSemana: tinyint("dia_semana"),
  minutoDia: int("minuto_dia"),
  ciclo: varchar("ciclo", { length: 40 }).default("inicial").notNull(),
  tipoMensaje: varchar("tipo_mensaje", { length: 20 }).default("recompra").notNull(),
  mensajePersonalizado: text("mensaje_personalizado"),
  dueDate: timestamp("due_date"),
  // Indicador de cuándo enviar: ej. "Viernes 21:00 hs (habitual)" o "Martes 20:00 hs (día valle)".
  horarioSugerido: varchar("horario_sugerido", { length: 100 }),
  // 'pendiente' | 'enviado' | 'salido' | 'fallido' | 'control'
  estado: varchar("estado", { length: 20 }).default("pendiente").notNull(),
  // Escalón de la escalera que se le mandó (se resuelve al enviar).
  nivel: int("nivel"),
  // Tramo del goteo: 1º, 2º o 3º. Mientras la fila está `pendiente` es el ÚNICO lugar donde vive
  // el toque (no hay `nivel` ni fila en `recupero_cliente`), así que no se puede reconstruir.
  // NULL sólo en el grupo de control, que nunca recibe toques.
  // Posición de la secuencia y copy efectivamente enviado se auditan por separado.
  toqueEnviado: tinyint("toque_enviado"),
  toque: tinyint("toque"),
  // 'lo_mismo' | 'reactivacion' — con qué modalidad de link salió. `lo_mismo` nunca lleva descuento.
  linkModalidad: varchar("link_modalidad", { length: 20 }),
  // % efectivamente aplicado en ese envío (0 = sin descuento). Puede diferir del escalón si el
  // operador forzó otro a mano.
  descuentoEnviado: int("descuento_enviado"),
  // Puntos extra del envío (`beneficio_tipo='puntos'`) y recordatorio de saldo (`usar_puntos`).
  puntosOtorgados: int("puntos_otorgados").default(0).notNull(),
  beneficioTipo: varchar("beneficio_tipo", { length: 20 }),
  codigoDescuento: varchar("codigo_descuento", { length: 50 }),
  enviadoAt: timestamp("enviado_at"),
  // Metadatos auditables del último intento. `origen_contacto` distingue el
  // scheduler de la acción explícita del operador sin crear un historial paralelo.
  plantillaWhatsapp: varchar("plantilla_whatsapp", { length: 100 }),
  origenContacto: varchar("origen_contacto", { length: 20 }).default("automatico").notNull(),
  ultimoIntentoAt: timestamp("ultimo_intento_at"),
  errorEnvio: varchar("error_envio", { length: 500 }),
  // Snapshots al encolar, para medir la atribución después (¿volvió a pedir tras el toque?).
  totalGastadoSnapshot: decimal("total_gastado_snapshot", { precision: 12, scale: 2 }).default("0.00"),
  ultimoPedidoAtSnapshot: timestamp("ultimo_pedido_at_snapshot"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  // Un cliente no puede tener dos filas del MISMO toque en la misma campaña. Es lo que hace
  // imposible el bucle del reencolado. Cada recompra inicia otro ciclo; la agenda se sincroniza
  // desde el job o un POST explícito, bajo bloqueo por local. El control queda con `toque`
  // NULL y MySQL admite múltiples NULL en un índice único, así que no colisiona.
  uniqueIndex("uq_cola_recompra_toque").on(table.campanaId, table.clienteId, table.ciclo, table.toque),
  index("idx_cola_recompra_semana").on(table.restauranteId, table.estado, table.diaSemana),
]);



// ------- Quitar esto una vez que ya esta resuelto lo de TALO -------

export const accountPool = mysqlTable("account_pool", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id").references(() => restaurante.id),
  accountNumber: varchar("account_number", { length: 255 }),
  alias: varchar("alias", { length: 255 }),
  estado: mysqlEnum("estado", ["disponible", "asignado"]).default("disponible"),
  pedidoIdAsignado: int("pedido_id_asignado"),
  tipoPedido: mysqlEnum("tipo_pedido", ["delivery", "takeaway"]),
  updatedAt: timestamp("updated_at").defaultNow(),
});


export const productoPuntos = mysqlTable("producto_puntos", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id")
    .references(() => restaurante.id)
    .notNull(),
  productoId: int("producto_id")
    .references(() => producto.id)
    .notNull(),
  puntosNecesarios: int("puntos_necesarios").notNull(),
  puntosGanados: int("puntos_ganados").default(0).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const configuracionPuntos = mysqlTable("configuracion_puntos", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id")
    .references(() => restaurante.id, { onDelete: "cascade" })
    .unique()
    .notNull(),
  activo: boolean("activo").default(true).notNull(),
  modoAcumulacion: mysqlEnum("modo_acumulacion", ["monto", "producto", "ambos"]).default("monto").notNull(),
  pesosPorPunto: int("pesos_por_punto").default(100).notNull(),
  puntosPrimerPedido: int("puntos_primer_pedido").default(0).notNull(),
  puntosMinimosCanje: int("puntos_minimos_canje").default(0).notNull(),
  permitirCanjeEnvioGratis: boolean("permitir_canje_envio_gratis").default(false).notNull(),
  puntosEnvioGratis: int("puntos_envio_gratis").default(300).notNull(),
  permitirCanjeDescuento: boolean("permitir_canje_descuento").default(false).notNull(),
  descuentoTipo: mysqlEnum("descuento_tipo", ["fijo", "porcentaje"]).default("fijo").notNull(),
  descuentoValor: decimal("descuento_valor", { precision: 10, scale: 2 }).default("0.00").notNull(),
  descuentoPuntosCosto: int("descuento_puntos_costo").default(0).notNull(),
  descuentoMontoMinimo: decimal("descuento_monto_minimo", { precision: 10, scale: 2 }).default("0.00").notNull(),
  descuentoTope: decimal("descuento_tope", { precision: 10, scale: 2 }).default("0.00").notNull(),
  vencimientoDias: int("vencimiento_dias"),
  // Guardarraíles de los puntos como incentivo de campañas y recompra. El techo de valor
  // evita que un bonus de puntos valga más que una fracción acotada del ticket.
  puntosBonusTopePorcentaje: int("puntos_bonus_tope_porcentaje").default(12).notNull(),
  puntosBonusMaximo: int("puntos_bonus_maximo").default(500).notNull(),
  puntosBonusPorCliente30Dias: int("puntos_bonus_por_cliente_30_dias").default(2).notNull(),
  updatedAt: timestamp("updated_at").defaultNow().onUpdateNow().notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const transaccionPuntos = mysqlTable("transaccion_puntos", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id")
    .references(() => restaurante.id, { onDelete: "cascade" })
    .notNull(),
  clienteId: int("cliente_id")
    .references(() => cliente.id, { onDelete: "cascade" })
    .notNull(),
  pedidoUnificadoId: int("pedido_unificado_id")
    .references(() => pedidoUnificado.id, { onDelete: "set null" }),
  tipo: mysqlEnum("tipo", [
    "suma_compra",
    "canje_producto",
    "canje_envio",
    "canje_descuento",
    "bonus_bienvenida",
    "bonus_promocion",
    "ajuste_manual",
    "devolucion_cancelacion",
    "expiracion",
  ]).notNull(),
  // Bonus de campaña / link personal: se guarda la campaña para poder medir y limitar el
  // presupuesto sin reconstruirlo desde el pedido.
  marketingCampanaId: int("marketing_campana_id"),
  // Idempotencia del asiento. Para un bonus de pedido es `pedido-bonus:<id>`; NULL en los
  // asientos históricos, que no participan del índice único.
  claveIdempotencia: varchar("clave_idempotencia", { length: 128 }),
  puntos: int("puntos").notNull(),
  saldoResultante: int("saldo_resultante").notNull(),
  motivo: varchar("motivo", { length: 255 }).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  index("idx_transaccion_puntos_cliente").on(table.restauranteId, table.clienteId, table.createdAt),
  index("idx_transaccion_puntos_pedido").on(table.pedidoUnificadoId),
  index("idx_transaccion_puntos_campana").on(table.restauranteId, table.marketingCampanaId, table.createdAt),
  uniqueIndex("uq_transaccion_puntos_idempotencia").on(table.restauranteId, table.claveIdempotencia),
]);


export const whatsappConversacion = mysqlTable("whatsapp_conversacion", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id")
    .references(() => restaurante.id)
    .notNull(),
  telefono: varchar("telefono", { length: 50 }).notNull(),
  nombreCliente: varchar("nombre_cliente", { length: 255 }),
  mensajes: json("mensajes").notNull(),
  pedidoDraft: json("pedido_draft"),
  estado: mysqlEnum("estado_conversacion", [
    "conversando",
    "esperando_pago",
    "pagado",
    "finalizado",
  ]).default("conversando").notNull(),
  pedidoUnificadoId: int("pedido_unificado_id").references(() => pedidoUnificado.id),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// ============================================================================
// SUSCRIPCIÓN ÚNICA Y MÓDULOS
//
// El catálogo de módulos es la fuente de verdad nueva. `plan` y `planFeature`
// permanecen más abajo sólo como compatibilidad temporal para admins antiguos;
// no deben usarse para capacidades nuevas.
// ============================================================================

export const configuracionSuscripcion = mysqlTable("configuracion_suscripcion", {
  id: int("id").primaryKey().autoincrement(),
  codigo: varchar("codigo", { length: 50 }).unique().notNull(),
  nombre: varchar("nombre", { length: 255 }).notNull(),
  descripcion: varchar("descripcion", { length: 500 }),
  precioMensual: decimal("precio_mensual", { precision: 10, scale: 2 }).notNull(),
  descuentoAnual: int("descuento_anual").default(20).notNull(),
  activo: boolean("activo").default(true).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const categoriaModulo = mysqlTable("categoria_modulo", {
  id: int("id").primaryKey().autoincrement(),
  codigo: varchar("codigo", { length: 50 }).unique().notNull(),
  nombre: varchar("nombre", { length: 255 }).notNull(),
  descripcion: varchar("descripcion", { length: 500 }),
  orden: int("orden").default(0).notNull(),
  activo: boolean("activo").default(true).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const modulo = mysqlTable("modulo", {
  id: int("id").primaryKey().autoincrement(),
  codigo: varchar("codigo", { length: 100 }).unique().notNull(),
  categoriaId: int("categoria_id").references(() => categoriaModulo.id).notNull(),
  nombre: varchar("nombre", { length: 255 }).notNull(),
  descripcion: varchar("descripcion", { length: 500 }),
  tipo: mysqlEnum("tipo_modulo", ["incluido", "pago"]).notNull(),
  precioMensual: decimal("precio_mensual", { precision: 10, scale: 2 }).default("0.00").notNull(),
  mensajesUtilityIncluidos: int("mensajes_utility_incluidos").default(0).notNull(),
  mensajesMarketingIncluidos: int("mensajes_marketing_incluidos").default(0).notNull(),
  estadoProducto: mysqlEnum("estado_producto", ["disponible", "beta", "proximamente"])
    .default("disponible")
    .notNull(),
  activable: boolean("activable").default(true).notNull(),
  icono: varchar("icono", { length: 100 }),
  orden: int("orden").default(0).notNull(),
  activo: boolean("activo").default(true).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => [index("idx_modulo_categoria_orden").on(table.categoriaId, table.orden)]);

/**
 * Catálogo de planes de tienda (Inicial, Esencial, Impulso, Escala, Evolución). Un plan es un
 * paquete de códigos de `modulo`; los gates siguen siendo `requireModulo`. Migración
 * `add_planes_tienda.sql`. `precioMensual` NULL = a medida (Evolución).
 */
export const planTienda = mysqlTable("plan_tienda", {
  id: int("id").primaryKey().autoincrement(),
  codigo: varchar("codigo", { length: 32 }).unique().notNull(),
  nombre: varchar("nombre", { length: 100 }).notNull(),
  descripcion: varchar("descripcion", { length: 500 }),
  precioMensual: decimal("precio_mensual", { precision: 10, scale: 2 }),
  descuentoAnual: int("descuento_anual").default(20).notNull(),
  orden: int("orden").default(0).notNull(),
  destacado: boolean("destacado").default(false).notNull(),
  modulos: json("modulos").$type<string[]>().notNull(),
  beneficios: json("beneficios").$type<string[]>().notNull(),
  activo: boolean("activo").default(true).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const restauranteModulo = mysqlTable(
  "restaurante_modulo",
  {
    id: int("id").primaryKey().autoincrement(),
    restauranteId: int("restaurante_id").references(() => restaurante.id).notNull(),
    moduloId: int("modulo_id").references(() => modulo.id).notNull(),
    estado: mysqlEnum("estado_restaurante_modulo", [
      "inactivo",
      "pendiente_pago",
      "activo",
      "cancelacion_programada",
      "suspendido",
    ]).default("inactivo").notNull(),
    activadoAt: timestamp("activado_at"),
    desactivadoAt: timestamp("desactivado_at"),
    vigenteHasta: timestamp("vigente_hasta"),
    precioMensualCongelado: decimal("precio_mensual_congelado", { precision: 10, scale: 2 }),
    origen: mysqlEnum("origen_restaurante_modulo", ["usuario", "interno", "migracion", "trial", "legacy"])
      .default("usuario")
      .notNull(),
    cancelarAlFinPeriodo: boolean("cancelar_al_fin_periodo").default(false).notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("uq_restaurante_modulo").on(table.restauranteId, table.moduloId),
    index("idx_restaurante_modulo_estado").on(table.restauranteId, table.estado),
  ],
);

// Intervalos operativos definidos por el restaurante. Los pedidos se relacionan
// por su created_at dentro de [aperturaAt, cierreAt), lo que mantiene intactos
// los pedidos y clientes anteriores al despliegue del módulo.
export const turnoCaja = mysqlTable("turno_caja", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id").references(() => restaurante.id, { onDelete: "cascade" }).notNull(),
  aperturaAt: timestamp("apertura_at").notNull(),
  cierreAt: timestamp("cierre_at"),
  // true sólo para el turno actual; NULL para históricos. El índice unique
  // aprovecha que MySQL permite múltiples NULL y evita dos turnos abiertos.
  abierto: boolean("abierto").default(true),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => [
  index("idx_turno_caja_restaurante_apertura").on(table.restauranteId, table.aperturaAt),
  index("idx_turno_caja_restaurante_cierre").on(table.restauranteId, table.cierreAt),
  uniqueIndex("uq_turno_caja_un_abierto").on(table.restauranteId, table.abierto),
]);

// ============================================================================
// COMPATIBILIDAD LEGACY DE PLANES
// ============================================================================

// LEGACY/COMPATIBILIDAD: catálogo de planes conservado para admins instalados.
// El modelo comercial vigente es suscripción única + módulos (ver docs/BILLING_AND_MODULES.md).
export const plan = mysqlTable("plan", {
  id: int("id").primaryKey().autoincrement(),
  // Código estable usado sólo por compatibilidad. Ver PLAN_CODES en lib/planes.ts.
  codigo: varchar("codigo", { length: 50 }).unique().notNull(), // "basico" | "intermedio" | "avanzado"
  nombre: varchar("nombre", { length: 255 }).notNull(),
  descripcion: varchar("descripcion", { length: 500 }),
  // Precio mensual en ARS. Editable sin deploy.
  precioMensual: decimal("precio_mensual", { precision: 10, scale: 2 }).notNull(),
  // Snapshot legacy de mensajes utility incluidos por plan.
  mensajesIncluidos: int("mensajes_incluidos").default(0).notNull(),
  // Snapshot legacy de mensajes marketing por plan; los cupos vigentes salen de módulos.
  mensajesMarketingIncluidos: int("mensajes_marketing_incluidos").default(0).notNull(),
  // LEGACY (Modelo 2): antes el Avanzado daba mensajes sin tope. En el Modelo 3 NINGÚN plan
  // es ilimitado (el "ilimitado" era insostenible: cada mensaje tiene costo real en Meta).
  // La columna se conserva por retrocompat; debe quedar en false en todos los planes.
  mensajesIlimitados: boolean("mensajes_ilimitados").default(false).notNull(),
  // Descuento anual legacy; la configuración vigente está en configuracion_suscripcion.
  descuentoAnual: int("descuento_anual").default(20).notNull(),
  // Orden de aparición en la UI de pricing (menor = primero).
  orden: int("orden").default(0).notNull(),
  // Permite conservar filas históricas sin borrarlas.
  activo: boolean("activo").default(true).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// LEGACY/COMPATIBILIDAD: features de planes para respuestas y admins antiguos.
// Código nuevo usa MODULE_KEYS + restaurante_modulo; no extender esta tabla.
export const planFeature = mysqlTable(
  "plan_feature",
  {
    id: int("id").primaryKey().autoincrement(),
    planId: int("plan_id")
      .references(() => plan.id, { onDelete: "cascade" })
      .notNull(),
    // Clave estable de la feature. Ej: "avisos_whatsapp_cliente", "facturacion_arca",
    // "rapiboy", "multisucursal", "estadisticas_avanzadas", "dominio_propio", "motor_recompra".
    featureKey: varchar("feature_key", { length: 100 }).notNull(),
    habilitado: boolean("habilitado").default(true).notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("uq_plan_feature").on(table.planId, table.featureKey),
  ],
);

// Suscripción única de un restaurante. `plan_id` queda como compatibilidad temporal.
export const suscripcion = mysqlTable("suscripcion", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id")
    .references(() => restaurante.id)
    .notNull()
    .unique(),
  // Compatibilidad temporal para endpoints/admins anteriores. La fuente nueva es
  // configuracionSuscripcionId; T05 retirará la dependencia de este campo.
  planId: int("plan_id")
    .references(() => plan.id)
    .notNull(),
  configuracionSuscripcionId: int("configuracion_suscripcion_id")
    .references(() => configuracionSuscripcion.id),
  // Estado de la suscripción. Define qué puede hacer el local:
  //  - trial:          período de prueba; acceso a la base, nunca a módulos pagos.
  //  - activa:         al día; acceso completo.
  //  - pago_pendiente: venció el cobro pero está en PERÍODO DE GRACIA (ver graciaHasta);
  //                    sigue operando con normalidad. NUNCA se corta en seco por un pago fallido.
  //  - suspendida:     se agotó el período de gracia sin pagar; el panel se limita (módulos
  //                    de pago bloqueadas), pero los pedidos/avisos en curso NO se cortan.
  //  - cancelada:      baja voluntaria; sin acceso a módulos.
  estado: mysqlEnum("estado_suscripcion", [
    "trial",
    "activa",
    "pago_pendiente",
    "suspendida",
    "cancelada",
  ])
    .default("trial")
    .notNull(),
  // Ciclo de facturación.
  ciclo: mysqlEnum("ciclo", ["mensual", "anual"]).default("mensual").notNull(),
  fechaInicio: timestamp("fecha_inicio").defaultNow().notNull(),
  // Fin del período de prueba (si aplica).
  trialFin: timestamp("trial_fin"),
  // Próximo cobro programado.
  fechaProximoCobro: timestamp("fecha_proximo_cobro"),
  // Hasta cuándo dura el período de gracia tras un pago fallido (estado pago_pendiente).
  // Pasada esta fecha sin registrarse el pago, recién ahí se pasa a suspendida.
  graciaHasta: timestamp("gracia_hasta"),
  // Fecha de baja voluntaria.
  fechaCancelacion: timestamp("fecha_cancelacion"),
  // Cuándo se envió el aviso "tu prueba está por vencer" (día ~3) por WhatsApp. Sirve de flag
  // anti-reenvío del scheduler: mientras no sea null, el aviso ya salió y no se repite en cada tick.
  // Se resetea a null al arrancar un trial nuevo (iniciarTrial) para que un re-trial vuelva a avisar.
  avisoTrialVencimientoAt: timestamp("aviso_trial_vencimiento_at"),
  // Precio congelado de compatibilidad; los ítems/snapshots nuevos separan base y módulos.
  precioMensual: decimal("precio_mensual", { precision: 10, scale: 2 }),
  // Snapshots de lectura rápida; el importe autoritativo se resuelve desde los
  // módulos activos y sus precios congelados.
  precioBaseMensual: decimal("precio_base_mensual", { precision: 10, scale: 2 }),
  montoModulosMensual: decimal("monto_modulos_mensual", { precision: 10, scale: 2 })
    .default("0.00")
    .notNull(),
  montoTotalMensual: decimal("monto_total_mensual", { precision: 10, scale: 2 }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// ─── Wallet de mensajes de WhatsApp al cliente (único costo variable de Piru) ───
// Meta cobra distinto según la categoría del mensaje, por eso se llevan DOS saldos:
//  - utility  → avisos de pedido. Los módulos pueden aportar cupo; nunca se bloquea el aviso.
//  - marketing → campañas/retención. Growth nuevo reserva saldo; algunos callers legacy aún consumen directo.
// Utility puede quedar negativo para no perder avisos; las reservas Growth nunca generan deuda.

// Saldo actual por local (una fila por restaurante). Es un snapshot para lectura rápida;
// la verdad auditable es el ledger transaccion_mensajes.
export const saldoMensajes = mysqlTable("saldo_mensajes", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id")
    .references(() => restaurante.id)
    .notNull()
    .unique(),

  // Ventana del ciclo actual. Al renovar se acreditan los cupos de módulos activos.
  cicloInicio: timestamp("ciclo_inicio").defaultNow().notNull(),
  cicloRenuevaEn: timestamp("ciclo_renueva_en"),

  // UTILITY — cupo de módulos para ESTE ciclo. Se acredita al inicio del ciclo y el
  // SOBRANTE SE PIERDE en la renovación (no se acumula: mantiene la contabilidad simple
  // y preserva el driver de recarga).
  utilityIncluidosRestantes: int("utility_incluidos_restantes").default(0).notNull(),
  // UTILITY — saldo de packs de recarga prepagos. SE ACUMULA entre ciclos. Puede ser NEGATIVO.
  utilityRecargaSaldo: int("utility_recarga_saldo").default(0).notNull(),

  // MARKETING — cupo aportado por módulos para ESTE ciclo. Se acredita al inicio del
  // ciclo y el SOBRANTE SE PIERDE en la renovación (mismo criterio que utility).
  marketingIncluidosRestantes: int("marketing_incluidos_restantes").default(0).notNull(),
  // MARKETING — saldo de packs de recarga prepagos. SE ACUMULA. Las reservas
  // de Growth nunca lo llevan a negativo.
  marketingRecargaSaldo: int("marketing_recarga_saldo").default(0).notNull(),

  // Avisos de consumo del cupo utility (una sola vez por ciclo; se resetean al renovar).
  aviso80Enviado: boolean("aviso_80_enviado").default(false).notNull(),
  aviso95Enviado: boolean("aviso_95_enviado").default(false).notNull(),

  // Auto-recarga opcional: cuando el saldo utility disponible cae por debajo del umbral,
  // se dispara la compra de un pack (el que no quiere pensar, la activa y listo).
  autoRecargaHabilitada: boolean("auto_recarga_habilitada").default(false).notNull(),
  autoRecargaUmbral: int("auto_recarga_umbral"),     // dispara cuando disponible <= umbral
  autoRecargaCantidad: int("auto_recarga_cantidad"), // tamaño del pack a comprar (ej: 500)

  // Aviso por WhatsApp al DUEÑO cuando el saldo utility está bajo (plantilla `saldo_bajo_v1`,
  // con link de pago de selección de pack). Nivel del último aviso enviado este ciclo:
  // null = no se avisó · 1 = 80% del cupo consumido · 2 = 95% · 3 = saldo agotado (<= 0).
  // Se resetea a null al renovar el ciclo (mismo criterio que aviso80Enviado/aviso95Enviado).
  // La progresión 1→2→3 acota el spam a un máximo de 3 mensajes por ciclo.
  avisoSaldoBajoNivel: int("aviso_saldo_bajo_nivel"),

  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// Ledger de TODOS los movimientos de mensajes. Sin este log no se puede auditar ni
// resolver un reclamo. Un movimiento = una fila; saldo_mensajes es su acumulado.
export const transaccionMensajes = mysqlTable("transaccion_mensajes", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id")
    .references(() => restaurante.id)
    .notNull(),
  // Tipo de movimiento.
  tipo: mysqlEnum("tipo_transaccion", [
    "consumo",         // envío de un mensaje (cantidad negativa)
    "recarga",         // compra de un pack (cantidad positiva)
    "renovacion_plan", // nombre legacy: acreditación del cupo de módulos al iniciar ciclo
    "expiracion",      // sobrante del cupo que se pierde al renovar (negativa)
    "ajuste",          // corrección manual (soporte)
    "reserva",         // crédito marketing retenido antes de llamar al proveedor
    "compensacion",    // devolución idempotente de una reserva no enviada
  ]).notNull(),
  // Categoría / bucket afectado (Meta cobra distinto).
  categoria: mysqlEnum("categoria_mensaje", ["utility", "marketing"]).notNull(),
  // Cantidad con signo: negativa (consumo/expiracion), positiva (recarga/renovacion).
  cantidad: int("cantidad").notNull(),
  // Saldo total disponible de la categoría luego de aplicar este movimiento (auditoría).
  saldoResultante: int("saldo_resultante"),
  // Motivo legible (ej: "aviso_pedido_despachado", "pack_500", "renovacion_mensual").
  motivo: varchar("motivo", { length: 255 }),
  // Tipo de mensaje que originó el consumo (alineado con mensaje_whatsapp.tipo_mensaje).
  tipoMensaje: varchar("tipo_mensaje", { length: 64 }),
  // Trazabilidad. Sin FK estricta para no romper el ledger si se borra el pedido/recarga.
  pedidoUnificadoId: int("pedido_unificado_id"),
  recargaMensajesId: int("recarga_mensajes_id"),
  // Operación durable para reservar/confirmar/compensar un envío Growth. Es
  // nullable para no imponer una clave a movimientos legacy.
  operacionId: varchar("operacion_id", { length: 128 }),
  // Bucket exacto de donde salió una reserva; permite compensarla sin convertir
  // cupos del ciclo en saldo de recarga acumulable.
  reservaOrigen: mysqlEnum("reserva_origen", ["incluido", "recarga"]),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("uq_transaccion_mensajes_rest_operacion").on(table.restauranteId, table.operacionId),
]);

// Packs de recarga comprables (prepago, modelo SUBE). Editable sin deploy: el
// precio es la variable a calibrar (por encima del costo real por mensaje y un
// orden de magnitud por debajo del salto de plan).
export const packRecarga = mysqlTable("pack_recarga", {
  id: int("id").primaryKey().autoincrement(),
  // Bucket que recarga el pack (Meta cobra distinto → precio distinto).
  categoria: mysqlEnum("categoria_pack", ["utility", "marketing"]).default("utility").notNull(),
  nombre: varchar("nombre", { length: 255 }).notNull(),
  // Mensajes que suma el pack (ej: 500).
  cantidad: int("cantidad").notNull(),
  // Precio del pack en ARS. Autoritativo del servidor (nunca confiar en el cliente).
  precio: decimal("precio", { precision: 10, scale: 2 }).notNull(),
  orden: int("orden").default(0).notNull(),
  activo: boolean("activo").default(true).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// Registro de compras de packs de recarga ("recargar crédito"). Es el comprobante
// financiero (monto en ARS); el crédito en sí queda asentado en transaccion_mensajes.
export const recargaMensajes = mysqlTable("recarga_mensajes", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id")
    .references(() => restaurante.id)
    .notNull(),
  // Bucket que recarga este pack (Meta cobra distinto → precio distinto).
  categoria: mysqlEnum("categoria_recarga", ["utility", "marketing"]).default("utility").notNull(),
  // Pack comprado (null para créditos manuales/ajustes que no salen de un pack).
  packRecargaId: int("pack_recarga_id"),
  // Cantidad de mensajes que suma el pack (ej: 500).
  cantidad: int("cantidad").notNull(),
  // Monto pagado por el pack en ARS.
  monto: decimal("monto", { precision: 10, scale: 2 }).notNull(),
  // Si la compra la disparó la auto-recarga o fue manual (botón de recarga).
  origen: mysqlEnum("origen_recarga", ["manual", "auto"]).default("manual").notNull(),
  // Estado del pago. 'paid' por default: los créditos directos (ajuste/auto) nacen acreditados;
  // las compras vía MercadoPago nacen 'pending' y pasan a 'paid' recién con el webhook.
  estado: mysqlEnum("estado_recarga", ["pending", "paid", "failed"]).default("paid").notNull(),
  // Link ABIERTO (sin pack definido): la recarga nace con packRecargaId/cantidad/monto en 0 y la
  // página pública `/pago/:token` muestra los packs; recién al elegir uno se fijan
  // packRecargaId/cantidad/monto y se crea la preferencia MP. Lo usa el aviso de saldo bajo por
  // WhatsApp (`saldo_bajo_v1`), donde no sabemos qué pack va a querer el dueño.
  seleccionPack: boolean("seleccion_pack").default(false).notNull(),
  // Referencias de MercadoPago (pago a la cuenta de la plataforma Piru).
  mpPreferenceId: varchar("mp_preference_id", { length: 255 }),
  mpPaymentId: varchar("mp_payment_id", { length: 255 }),
  // Link de pago por QR (`/pago/:token`): token de un solo uso para pagar la recarga
  // desde otro dispositivo (el celular) SIN login. `tokenExpiraEn` acota su validez.
  token: varchar("token", { length: 64 }).unique(),
  tokenExpiraEn: timestamp("token_expira_en"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// Facturas de la suscripción única y sus módulos. NO usamos suscripciones
// recurrentes de MercadoPago: cada cobro es un pago único vía Checkout Pro que
// paga a la cuenta de la plataforma (Piru) y EXTIENDE la suscripción un ciclo.
// Es el comprobante financiero; el efecto sobre el acceso queda en `suscripcion`.
export const pagoSuscripcion = mysqlTable("pago_suscripcion", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id")
    .references(() => restaurante.id)
    .notNull(),
  // Compatibilidad temporal: los pagos nuevos se describen mediante sus ítems.
  planId: int("plan_id")
    .references(() => plan.id)
    .notNull(),
  configuracionSuscripcionId: int("configuracion_suscripcion_id")
    .references(() => configuracionSuscripcion.id),
  // Ciclo cubierto por este pago.
  ciclo: mysqlEnum("ciclo_pago", ["mensual", "anual"]).default("mensual").notNull(),
  // Monto pagado en ARS (autoritativo del servidor, sale de base + ítems).
  monto: decimal("monto", { precision: 10, scale: 2 }).notNull(),
  montoBase: decimal("monto_base", { precision: 10, scale: 2 }),
  montoModulos: decimal("monto_modulos", { precision: 10, scale: 2 }).default("0.00").notNull(),
  // Recarga prepaga opcional cobrada dentro de la misma preferencia de MP.
  // La fila vinculada conserva el comprobante y acredita el wallet en el webhook.
  montoRecarga: decimal("monto_recarga", { precision: 10, scale: 2 }).default("0.00").notNull(),
  recargaMensajesId: int("recarga_mensajes_id")
    .references(() => recargaMensajes.id),
  montoTotal: decimal("monto_total", { precision: 10, scale: 2 }),
  // Período de cobertura que otorga este pago (se setea al confirmar).
  periodoDesde: timestamp("periodo_desde"),
  periodoHasta: timestamp("periodo_hasta"),
  // Estado del pago. Nace 'pending' (Checkout Pro) y pasa a 'paid' con el webhook.
  estado: mysqlEnum("estado_pago_suscripcion", ["pending", "paid", "failed"]).default("pending").notNull(),
  // Referencias de MercadoPago (pago a la cuenta de la plataforma Piru).
  mpPreferenceId: varchar("mp_preference_id", { length: 255 }),
  mpPaymentId: varchar("mp_payment_id", { length: 255 }),
  // Link de pago (`/pago/:token`): token de un solo uso para pagar la factura desde
  // otro dispositivo (el celular) SIN login — se envía por WhatsApp al dueño. `tokenExpiraEn`
  // acota su validez. Comparte el espacio de tokens con `recargaMensajes.token`.
  token: varchar("token", { length: 64 }).unique(),
  tokenExpiraEn: timestamp("token_expira_en"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  index("idx_pago_suscripcion_recarga").on(table.recargaMensajesId),
]);

export const pagoSuscripcionItem = mysqlTable("pago_suscripcion_item", {
  id: int("id").primaryKey().autoincrement(),
  pagoSuscripcionId: int("pago_suscripcion_id")
    .references(() => pagoSuscripcion.id, { onDelete: "cascade" })
    .notNull(),
  tipo: mysqlEnum("tipo_item_pago_suscripcion", ["base", "modulo", "pack_mensajes"]).notNull(),
  moduloId: int("modulo_id").references(() => modulo.id),
  codigo: varchar("codigo", { length: 100 }).notNull(),
  descripcion: varchar("descripcion", { length: 500 }).notNull(),
  cantidad: int("cantidad").default(1).notNull(),
  precioUnitario: decimal("precio_unitario", { precision: 10, scale: 2 }).notNull(),
  monto: decimal("monto", { precision: 10, scale: 2 }).notNull(),
  desde: timestamp("desde"),
  hasta: timestamp("hasta"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  index("idx_pago_suscripcion_item_pago").on(table.pagoSuscripcionId),
  index("idx_pago_suscripcion_item_modulo").on(table.moduloId),
]);

// ----------- DEBAJO ESTA LA ARQUITECTURA VIEJA QUE YA NO QUIERO USAR -----------------
export const mesa = mysqlTable("mesa", {
  id: int("id").primaryKey().autoincrement(),
  nombre: varchar("nombre", { length: 255 }).notNull(),
  restauranteId: int("restaurante_id").references(() => restaurante.id),
  qrToken: varchar("qr_token", { length: 255 }).unique().notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});


export const pago = mysqlTable("pago", {
  id: int("id").primaryKey().autoincrement(),
  pedidoId: int("pedido_id"), // Ya no es .notNull()
  pedidoDeliveryId: int("pedido_delivery_id"), // Nuevo
  pedidoTakeawayId: int("pedido_takeaway_id"), // Nuevo
  pedidoUnificadoId: int("pedido_unificado_id"), // Migración: pedidos unificados
  metodo: mysqlEnum("metodo", [
    "efectivo",
    "mercadopago",
    "transferencia",
  ]).notNull(),
  estado: mysqlEnum("estado", ["pending", "paid", "failed"]).default("pending"),
  monto: decimal("monto", { precision: 10, scale: 2 }).notNull(),
  mpPaymentId: varchar("mp_payment_id", { length: 255 }),
  createdAt: timestamp("created_at").defaultNow(),
});

export const pedido = mysqlTable("pedido", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id").references(() => restaurante.id),
  mesaId: int("mesa_id").references(() => mesa.id),
  salaId: int("sala_id").references(() => sala.id),
  nombrePedido: varchar("nombre_pedido", { length: 255 }),
  estado: mysqlEnum("estado", [
    "pending",
    "preparing",
    "delivered",
    "served",
    "closed",
    "archived",
  ]).default("pending"),
  total: decimal("total", { precision: 10, scale: 2 }).default("0.00"),
  pagado: boolean("pagado").default(false).notNull(),
  /** Canonical: mercadopago_checkout, mercadopago_bricks, transferencia_automatica_*, manual_transfer, cash; legacy: mercadopago, transferencia, efectivo */
  metodoPago: varchar("metodo_pago", { length: 64 }),
  impreso: boolean("impreso").default(false).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  closedAt: timestamp("closed_at"),
});

export const itemPedido = mysqlTable("item_pedido", {
  id: int("id").primaryKey().autoincrement(),
  pedidoId: int("pedido_id").notNull(),
  productoId: int("producto_id").notNull(),
  clienteNombre: varchar("cliente_nombre", { length: 100 }).notNull(),
  clienteTelefono: varchar("cliente_telefono", { length: 50 }),
  cantidad: int("cantidad").default(1),
  precioUnitario: decimal("precio_unitario", {
    precision: 10,
    scale: 2,
  }).notNull(),
  ingredientesExcluidos: json("ingredientes_excluidos"), // Array de IDs de ingredientes excluidos
  agregados: json("agregados"), // Array de { id: number, nombre: string, precio: string } de agregados sumados
  estado: mysqlEnum("estado", [
    "pending",
    "preparing",
    "delivered",
    "served",
    "cancelled",
  ]).default("pending"),
  postConfirmacion: boolean("post_confirmacion").default(false), // true si se agregó después de confirmar el pedido
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// Tabla para trackear pagos de subtotales individuales (split payment)
export const pagoSubtotal = mysqlTable("pago_subtotal", {
  id: int("id").primaryKey().autoincrement(),
  pedidoId: int("pedido_id").notNull(),
  pagoId: int("pago_id"), // Referencia al pago principal (puede ser null si es pago en efectivo)
  clienteNombre: varchar("cliente_nombre", { length: 100 }).notNull(),
  monto: decimal("monto", { precision: 10, scale: 2 }).notNull(),
  estado: mysqlEnum("estado", [
    "pending",
    "pending_cash",
    "paid",
    "failed",
  ]).default("pending"),
  metodo: mysqlEnum("metodo", [
    "efectivo",
    "mercadopago",
    "transferencia",
  ]).notNull(),
  mpPaymentId: varchar("mp_payment_id", { length: 255 }), // Para identificar el pago en webhook
  mpPreferenceId: varchar("mp_preference_id", { length: 255 }), // ID de la preferencia creada
  createdAt: timestamp("created_at").defaultNow(),
});

export const notificacion = mysqlTable("notificacion", {
  id: varchar("id", { length: 50 }).primaryKey(), // Format: notif-timestamp-random
  restauranteId: int("restaurante_id")
    .references(() => restaurante.id)
    .notNull(),
  tipo: mysqlEnum("tipo", [
    "NUEVO_PEDIDO",
    "NUEVO_PEDIDO_PENDIENTE_PAGO",
    "PEDIDO_CONFIRMADO",
    "PEDIDO_CERRADO",
    "LLAMADA_MOZO",
    "PAGO_RECIBIDO",
    "PRODUCTO_AGREGADO",
  ]).notNull(),
  mesaId: int("mesa_id").references(() => mesa.id),
  salaId: int("sala_id").references(() => sala.id),
  mesaNombre: varchar("mesa_nombre", { length: 255 }),
  pedidoId: int("pedido_id"),
  mensaje: varchar("mensaje", { length: 500 }).notNull(),
  detalles: varchar("detalles", { length: 500 }),
  timestamp: timestamp("timestamp").defaultNow().notNull(),
  leida: boolean("leida").default(false).notNull(),
});

// Pedido de delivery (sin mesa, con dirección)
export const pedidoDelivery = mysqlTable("pedido_delivery", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id").references(() => restaurante.id),
  clienteId: int("cliente_id").references(() => cliente.id),
  direccion: varchar("direccion", { length: 255 }).notNull(),
  latitud: varchar("latitud", { length: 50 }),
  longitud: varchar("longitud", { length: 50 }),
  nombreCliente: varchar("nombre_cliente", { length: 255 }),
  telefono: varchar("telefono", { length: 50 }),
  estado: mysqlEnum("estado", [
    "pending",
    "preparing",
    "ready",
    "dispatched",
    "delivered",
    "cancelled",
    "archived",
  ]).default("pending"),
  total: decimal("total", { precision: 10, scale: 2 }).default("0.00"),
  pagado: boolean("pagado").default(false).notNull(),
  /** Canonical: mercadopago_checkout, mercadopago_bricks, transferencia_automatica_*, manual_transfer, cash; legacy: mercadopago, transferencia, efectivo */
  metodoPago: varchar("metodo_pago", { length: 64 }),
  notas: varchar("notas", { length: 500 }),
  puntosGanados: int("puntos_ganados").default(0),
  puntosUsados: int("puntos_usados").default(0),
  impreso: boolean("impreso").default(false).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  deliveredAt: timestamp("delivered_at"),
  // Rapiboy - tracking de envío
  rapiboyTrackingUrl: varchar("rapiboy_tracking_url", { length: 512 }),
  rapiboyTripId: varchar("rapiboy_trip_id", { length: 100 }),
  // Descuento aplicado
  codigoDescuentoId: int("codigo_descuento_id").references(() => codigoDescuento.id),
  montoDescuento: decimal("monto_descuento", { precision: 10, scale: 2 }).default("0.00"),
});

// Items del pedido de delivery
export const itemPedidoDelivery = mysqlTable("item_pedido_delivery", {
  id: int("id").primaryKey().autoincrement(),
  pedidoDeliveryId: int("pedido_delivery_id").notNull(),
  productoId: int("producto_id").notNull(),
  varianteId: int("variante_id"),
  varianteNombre: varchar("variante_nombre", { length: 255 }),
  cantidad: int("cantidad").default(1),
  precioUnitario: decimal("precio_unitario", {
    precision: 10,
    scale: 2,
  }).notNull(),
  ingredientesExcluidos: json("ingredientes_excluidos"),
  agregados: json("agregados"),
  esCanjePuntos: boolean("es_canje_puntos").default(false),
});

// Pedido Take Away (sin mesa, sin dirección)
export const pedidoTakeaway = mysqlTable("pedido_takeaway", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id").references(() => restaurante.id),
  clienteId: int("cliente_id").references(() => cliente.id),
  nombreCliente: varchar("nombre_cliente", { length: 255 }),
  telefono: varchar("telefono", { length: 50 }),
  estado: mysqlEnum("estado", [
    "pending",
    "preparing",
    "ready",
    "dispatched",
    "delivered",
    "cancelled",
    "archived",
  ]).default("pending"),
  total: decimal("total", { precision: 10, scale: 2 }).default("0.00"),
  pagado: boolean("pagado").default(false).notNull(),
  /** Canonical: mercadopago_checkout, mercadopago_bricks, transferencia_automatica_*, manual_transfer, cash; legacy: mercadopago, transferencia, efectivo */
  metodoPago: varchar("metodo_pago", { length: 64 }),
  notas: varchar("notas", { length: 500 }),
  puntosGanados: int("puntos_ganados").default(0),
  puntosUsados: int("puntos_usados").default(0),
  impreso: boolean("impreso").default(false).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  deliveredAt: timestamp("delivered_at"),
  // Descuento aplicado
  codigoDescuentoId: int("codigo_descuento_id").references(() => codigoDescuento.id),
  montoDescuento: decimal("monto_descuento", { precision: 10, scale: 2 }).default("0.00"),
});

// Items del pedido take away
export const itemPedidoTakeaway = mysqlTable("item_pedido_takeaway", {
  id: int("id").primaryKey().autoincrement(),
  pedidoTakeawayId: int("pedido_takeaway_id").notNull(),
  productoId: int("producto_id").notNull(),
  varianteId: int("variante_id"),
  varianteNombre: varchar("variante_nombre", { length: 255 }),
  cantidad: int("cantidad").default(1),
  precioUnitario: decimal("precio_unitario", {
    precision: 10,
    scale: 2,
  }).notNull(),
  ingredientesExcluidos: json("ingredientes_excluidos"),
  agregados: json("agregados"),
  esCanjePuntos: boolean("es_canje_puntos").default(false),
});

// ═══════════════════════════════════════════════════════════════════════════════
// Tienda de indumentaria (ropa) — ver docs/ORDERS.md
//
// Vive completamente aparte de pedido_unificado a propósito: la ropa no tiene mesa, mozos,
// cocina, puntos ni reparto, y meterla en el agregado de comida obligaría a tocar el flujo
// de pedidos de comida, que no debe cambiar de comportamiento.
// ═══════════════════════════════════════════════════════════════════════════════

export const ropaProducto = mysqlTable("ropa_producto", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id").references(() => restaurante.id).notNull(),
  nombre: varchar("nombre", { length: 255 }).notNull(),
  subtitulo: varchar("subtitulo", { length: 255 }),
  descripcion: varchar("descripcion", { length: 500 }),
  composicion: varchar("composicion", { length: 255 }),
  fit: varchar("fit", { length: 100 }),
  precio: decimal("precio", { precision: 10, scale: 2 }).notNull(),
  // Precio "tachado" para mostrar el descuento. null = sin descuento.
  precioAnterior: decimal("precio_anterior", { precision: 10, scale: 2 }),
  categoria: varchar("categoria", { length: 50 }),
  /** Array de URLs de R2: la primera es la que usa la tarjeta del catálogo. */
  imagenes: json("imagenes"),
  /** Array de strings, ej. ["S","M","L","XL"]. */
  talles: json("talles"),
  /** Array de { nombre: string, hex: string } — sin stock por variante (decisión de producto). */
  colores: json("colores"),
  // null = sin control de stock. Si tiene valor, se descuenta al confirmar cada pedido.
  stock: int("stock"),
  activo: boolean("activo").default(true).notNull(),
  orden: int("orden").default(0).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().onUpdateNow().notNull(),
}, (table) => [
  index("idx_ropa_producto_restaurante_activo_orden").on(
    table.restauranteId,
    table.activo,
    table.orden,
  ),
]);

export const ropaPedido = mysqlTable("ropa_pedido", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id").references(() => restaurante.id).notNull(),
  nombreCliente: varchar("nombre_cliente", { length: 255 }).notNull(),
  telefono: varchar("telefono", { length: 50 }).notNull(),
  email: varchar("email", { length: 255 }),
  tipoEntrega: mysqlEnum("tipo_entrega", ["retiro", "envio"]).notNull(),
  direccion: varchar("direccion", { length: 512 }),
  ciudad: varchar("ciudad", { length: 255 }),
  codigoPostal: varchar("codigo_postal", { length: 20 }),
  notas: varchar("notas", { length: 500 }),
  subtotal: decimal("subtotal", { precision: 10, scale: 2 }).notNull(),
  costoEnvio: decimal("costo_envio", { precision: 10, scale: 2 }).default("0.00").notNull(),
  total: decimal("total", { precision: 10, scale: 2 }).notNull(),
  /** Canonical: mercadopago_checkout, transferencia_automatica_cucuru, manual_transfer, cash; ver lib/metodos-pago.ts */
  metodoPago: varchar("metodo_pago", { length: 64 }),
  pagado: boolean("pagado").default(false).notNull(),
  estadoPago: mysqlEnum("estado_pago", ["pendiente", "pagado", "fallido"]).default("pendiente").notNull(),
  estado: mysqlEnum("estado", [
    "pendiente",
    "preparando",
    "enviado",
    "entregado",
    "cancelado",
  ]).default("pendiente").notNull(),
  // Alias/CVU dinámico de Cucuru minteado por pedido. Se guarda acá además de en ropa_pago
  // porque es lo que la pantalla de seguimiento le muestra al comprador.
  aliasTransferencia: varchar("alias_transferencia", { length: 255 }),
  cvuTransferencia: varchar("cvu_transferencia", { length: 255 }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().onUpdateNow().notNull(),
}, (table) => [
  index("idx_ropa_pedido_restaurante_estado_fecha").on(
    table.restauranteId,
    table.estado,
    table.createdAt,
  ),
]);

export const ropaPedidoItem = mysqlTable("ropa_pedido_item", {
  id: int("id").primaryKey().autoincrement(),
  pedidoId: int("pedido_id").references(() => ropaPedido.id, { onDelete: "cascade" }).notNull(),
  // Sin FK estricta a ropa_producto, igual que item_pedido_unificado.productoId: borrar un
  // producto no debe romper el historial de pedidos ya hechos.
  productoId: int("producto_id").notNull(),
  // Snapshot comercial al momento de la compra: si el producto cambia de precio o de nombre
  // después, el pedido sigue mostrando lo que el cliente compró.
  nombreProducto: varchar("nombre_producto", { length: 255 }).notNull(),
  imagenUrl: varchar("imagen_url", { length: 512 }),
  talle: varchar("talle", { length: 50 }),
  colorNombre: varchar("color_nombre", { length: 100 }),
  colorHex: varchar("color_hex", { length: 20 }),
  cantidad: int("cantidad").default(1).notNull(),
  precioUnitario: decimal("precio_unitario", { precision: 10, scale: 2 }).notNull(),
}, (table) => [
  index("idx_ropa_pedido_item_pedido").on(table.pedidoId),
]);

export const ropaPago = mysqlTable("ropa_pago", {
  id: int("id").primaryKey().autoincrement(),
  pedidoId: int("pedido_id").references(() => ropaPedido.id, { onDelete: "cascade" }).notNull(),
  metodo: varchar("metodo", { length: 64 }).notNull(),
  estado: mysqlEnum("estado", ["pending", "paid", "failed"]).default("pending").notNull(),
  monto: decimal("monto", { precision: 10, scale: 2 }).notNull(),
  // external_reference de Mercado Pago: `piru-ropa-{pedidoId}`. Distinto del `piru-{id}` de
  // comida, que es lo que permite al webhook despachar sin ambigüedad.
  mpPaymentId: varchar("mp_payment_id", { length: 255 }),
  mpPreferenceId: varchar("mp_preference_id", { length: 255 }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  index("idx_ropa_pago_pedido").on(table.pedidoId),
]);

// ── Cobros con QR estático de Mercado Pago (POS) — ver docs/WHATSAPP_AND_PAYMENTS.md ──
// Una caja es un POS de Mercado Pago del propio vendedor (su token OAuth) con un QR fijo impreso.
// Se vincula una ya existente o se crea sobre una tienda real del vendedor; nunca se inventa una tienda.
export const mpCajaQr = mysqlTable("mp_caja_qr", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id").references(() => restaurante.id).notNull(),
  nombre: varchar("nombre", { length: 120 }).notNull(),
  // Ids del POS en Mercado Pago. `external_pos_id` es lo que viaja en cada orden (`config.qr.external_pos_id`).
  mpPosId: varchar("mp_pos_id", { length: 40 }).notNull(),
  mpStoreId: varchar("mp_store_id", { length: 40 }),
  externalPosId: varchar("external_pos_id", { length: 64 }).notNull(),
  // Imagen del QR estático que devuelve Mercado Pago al leer/crear la caja (se imprime y se pega).
  qrImagenUrl: varchar("qr_imagen_url", { length: 512 }),
  qrPlantillaUrl: varchar("qr_plantilla_url", { length: 512 }),
  activo: boolean("activo").default(true).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("uq_mp_caja_qr_restaurante_pos").on(table.restauranteId, table.mpPosId),
  index("idx_mp_caja_qr_restaurante_activo").on(table.restauranteId, table.activo),
]);

// Intento de cobro de un pedido del POS contra el QR estático de una caja. La confirmación la
// decide el servidor consultando la orden en Mercado Pago (webhook `orders` o consulta directa):
// nunca el navegador. Los instantes (`created_at`, `updated_at`, `expira_at`, `pagado_at`) los escribe
// la app y son DATETIME —no TIMESTAMP ni `CURRENT_TIMESTAMP`—: un TIMESTAMP se convierte según la zona
// de cada sesión MySQL y Drizzle asume UTC, así que el mismo instante no siempre volvería igual.
export const posCobroQr = mysqlTable("pos_cobro_qr", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id").references(() => restaurante.id).notNull(),
  pedidoId: int("pedido_id").references(() => pedidoUnificado.id, { onDelete: "cascade" }).notNull(),
  cajaId: int("caja_id").references(() => mpCajaQr.id).notNull(),
  // Siempre el `total` del pedido persistido; el cliente no manda montos.
  monto: decimal("monto", { precision: 10, scale: 2 }).notNull(),
  // `external_reference` de la orden y clave de idempotencia de su alta en Mercado Pago.
  externalReference: varchar("external_reference", { length: 64 }).notNull(),
  mpOrderId: varchar("mp_order_id", { length: 64 }),
  estado: mysqlEnum("estado", [
    "creando",
    "creado",
    "pagado",
    "cancelado",
    "vencido",
    "reembolsado",
    "error",
  ]).default("creando").notNull(),
  mpStatus: varchar("mp_status", { length: 40 }),
  mpStatusDetail: varchar("mp_status_detail", { length: 80 }),
  mpPaymentId: varchar("mp_payment_id", { length: 64 }),
  montoPagado: decimal("monto_pagado", { precision: 10, scale: 2 }),
  mensaje: varchar("mensaje", { length: 255 }),
  expiraAt: datetime("expira_at"),
  pagadoAt: datetime("pagado_at"),
  createdAt: datetime("created_at").notNull(),
  updatedAt: datetime("updated_at").notNull(),
}, (table) => [
  uniqueIndex("uq_pos_cobro_qr_referencia").on(table.externalReference),
  uniqueIndex("uq_pos_cobro_qr_mp_order").on(table.mpOrderId),
  index("idx_pos_cobro_qr_pedido").on(table.pedidoId, table.createdAt),
  index("idx_pos_cobro_qr_caja_estado").on(table.cajaId, table.estado),
]);

// Conexión OAuth de cada local con la aplicación de Mercado Pago creada para "Código QR" (pagos
// presenciales). Es distinta de la de pagos online (columnas `mp_*` de `restaurante`): Mercado Pago crea
// cada aplicación para una sola solución, y un QR para terceros usa los tokens de la aplicación de QR.
// Ver lib/mp-qr-oauth.ts. Una fila por local; `conectado=false` = hay que volver a autorizar.
export const mpConexionQr = mysqlTable("mp_conexion_qr", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id").references(() => restaurante.id).notNull(),
  mpUserId: varchar("mp_user_id", { length: 50 }).notNull(),
  accessToken: varchar("access_token", { length: 512 }).notNull(),
  refreshToken: varchar("refresh_token", { length: 512 }),
  // OAuth devuelve URNs de permisos que pueden superar ampliamente los 255 caracteres.
  scope: text("scope"),
  // El access token dura 180 días; se renueva con el refresh token antes de vencer.
  expiraAt: datetime("expira_at"),
  conectado: boolean("conectado").default(true).notNull(),
  createdAt: datetime("created_at").notNull(),
  updatedAt: datetime("updated_at").notNull(),
}, (table) => [
  uniqueIndex("uq_mp_conexion_qr_restaurante").on(table.restauranteId),
]);


// Datos de ejemplo de la demo de prospección (clientes, pedidos, campañas y un cupón marcados
// "EJEMPLO"). Una fila por local: cuándo se sembraron, si el dueño los borró (y entonces no se vuelven
// a sembrar solos) y los ids de lo sembrado, para borrar exactamente eso sin tocar nada del dueño.
// Ver lib/datos-ejemplo.ts y docs/AUTH_AND_ONBOARDING.md ("Panel de la demo").
export const datosEjemplo = mysqlTable("datos_ejemplo", {
  restauranteId: int("restaurante_id").primaryKey().references(() => restaurante.id, { onDelete: "cascade" }),
  sembradoAt: datetime("sembrado_at").notNull(),
  borradoAt: datetime("borrado_at"),
  registros: json("registros").notNull().$type<{
    clientes: number[];
    pedidos: number[];
    campanas: number[];
    cupones: number[];
  }>(),
});

// Entradas al panel de la demo de prospección (`POST /api/demo-panel/sesion`): cuándo abrió el panel
// un prospecto por primera y por última vez y cuántas veces. Es la señal para saber a quién escribirle
// y cuándo; la lee el panel interno. Ver lib/demo-panel-visitas.ts y docs/AUTH_AND_ONBOARDING.md.
export const demoPanelVisita = mysqlTable("demo_panel_visita", {
  restauranteId: int("restaurante_id").primaryKey().references(() => restaurante.id, { onDelete: "cascade" }),
  primeraEntradaAt: datetime("primera_entrada_at").notNull(),
  ultimaEntradaAt: datetime("ultima_entrada_at").notNull(),
  entradas: int("entradas").notNull().default(1),
});

// ─── Control de stock (módulo `gestion_stock`) ───────────────────────────────
// Los insumos son la unidad de inventario (medallones, gramos de carne, ml de
// salsa). La receta de cada producto vive en `producto_consumo` y puede sumar
// cantidades distintas por variante. `stock_movimiento` es el ledger: toda
// compra, ajuste o consumo queda asentado con su cantidad firmada.
export const insumo = mysqlTable("insumo", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id").references(() => restaurante.id, { onDelete: "cascade" }).notNull(),
  nombre: varchar("nombre", { length: 255 }).notNull(),
  // La receta y las compras se expresan en esta misma unidad. No se convierten
  // automáticamente: elegir "gramo" o "kilogramo" es una decisión del local.
  unidad: mysqlEnum("unidad", ["unidad", "gramo", "kilogramo", "mililitro", "litro"]).default("unidad").notNull(),
  stockActual: decimal("stock_actual", { precision: 14, scale: 3 }).default("0.000").notNull(),
  // NULL = umbral automático (20% del máximo histórico). El cálculo vive en
  // lib/stock.ts para que API y UI muestren exactamente el mismo valor.
  stockMinimo: decimal("stock_minimo", { precision: 14, scale: 3 }),
  stockMaximo: decimal("stock_maximo", { precision: 14, scale: 3 }).default("0.000").notNull(),
  costoUltimo: decimal("costo_ultimo", { precision: 12, scale: 2 }),
  activo: boolean("activo").default(true).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().onUpdateNow().notNull(),
}, (table) => [
  index("idx_insumo_restaurante_activo").on(table.restauranteId, table.activo, table.nombre),
]);

// `varianteId` NULL = receta base, que se descuenta siempre. Una fila con
// variante se suma sólo cuando el ítem eligió esa variante (primaria o
// secundaria). Ej.: base 1 medallón + variante "Doble" 1 medallón.
export const productoConsumo = mysqlTable("producto_consumo", {
  id: int("id").primaryKey().autoincrement(),
  productoId: int("producto_id").references(() => producto.id, { onDelete: "cascade" }).notNull(),
  insumoId: int("insumo_id").references(() => insumo.id, { onDelete: "cascade" }).notNull(),
  varianteId: int("variante_id").references(() => varianteProducto.id, { onDelete: "cascade" }),
  cantidad: decimal("cantidad", { precision: 14, scale: 3 }).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  index("idx_producto_consumo_producto").on(table.productoId),
  index("idx_producto_consumo_insumo").on(table.insumoId),
]);

export const stockGasto = mysqlTable("stock_gasto", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id").references(() => restaurante.id, { onDelete: "cascade" }).notNull(),
  descripcion: varchar("descripcion", { length: 255 }).notNull(),
  proveedor: varchar("proveedor", { length: 255 }),
  fecha: datetime("fecha").notNull(),
  total: decimal("total", { precision: 12, scale: 2 }).default("0.00").notNull(),
  creadoPorUsuarioId: int("creado_por_usuario_id").references(() => usuarioRestaurante.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  index("idx_stock_gasto_restaurante_fecha").on(table.restauranteId, table.fecha),
]);

export const stockGastoItem = mysqlTable("stock_gasto_item", {
  id: int("id").primaryKey().autoincrement(),
  gastoId: int("gasto_id").references(() => stockGasto.id, { onDelete: "cascade" }).notNull(),
  insumoId: int("insumo_id").references(() => insumo.id, { onDelete: "restrict" }).notNull(),
  cantidad: decimal("cantidad", { precision: 14, scale: 3 }).notNull(),
  costoUnitario: decimal("costo_unitario", { precision: 12, scale: 2 }).default("0.00").notNull(),
  subtotal: decimal("subtotal", { precision: 12, scale: 2 }).default("0.00").notNull(),
}, (table) => [
  index("idx_stock_gasto_item_gasto").on(table.gastoId),
]);

// Ledger inmutable de existencias. `cantidad` es firmada: positiva para
// compras/ajustes que suman y negativa para consumos. `item_pedido_id` es la
// clave de idempotencia del consumo (un movimiento por ítem e insumo).
export const stockMovimiento = mysqlTable("stock_movimiento", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id").references(() => restaurante.id, { onDelete: "cascade" }).notNull(),
  insumoId: int("insumo_id").references(() => insumo.id, { onDelete: "restrict" }).notNull(),
  tipo: mysqlEnum("tipo", ["compra", "consumo", "ajuste", "devolucion"]).notNull(),
  cantidad: decimal("cantidad", { precision: 14, scale: 3 }).notNull(),
  costoUnitario: decimal("costo_unitario", { precision: 12, scale: 2 }),
  // Sin FK a pedido_unificado: el ledger debe sobrevivir al borrado del pedido
  // para poder restaurar el stock y detectar consumos huérfanos.
  pedidoId: int("pedido_id"),
  itemPedidoId: int("item_pedido_id"),
  gastoId: int("gasto_id").references(() => stockGasto.id, { onDelete: "set null" }),
  nota: varchar("nota", { length: 255 }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("uq_stock_movimiento_item_insumo").on(table.itemPedidoId, table.insumoId),
  index("idx_stock_movimiento_restaurante_fecha").on(table.restauranteId, table.createdAt),
  index("idx_stock_movimiento_pedido").on(table.pedidoId),
]);

// Cursor de conciliación con pedidos. La primera sincronización toma `now` como
// base: el stock empieza a descontarse desde que el local usa el módulo, no
// desde pedidos históricos anteriores a su configuración.
export const stockSync = mysqlTable("stock_sync", {
  restauranteId: int("restaurante_id").primaryKey().references(() => restaurante.id, { onDelete: "cascade" }),
  ultimaSincronizacion: datetime("ultima_sincronizacion").notNull(),
});

// ─── Páginas propias (`pages.piru.app`) ─────────────────────────────────────
// Sitio con código React propio publicado en `<username>.piru.app` (docs/PAGINAS_PROPIAS.md).
// Un sitio por local en la v1; el slug es el `username`. El borrador vive acá; cada publicación
// deja una fila inmutable en `sitio_version` y el manifiesto en KV, que es lo que lee el Worker.
export const sitioTienda = mysqlTable("sitio_tienda", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id").references(() => restaurante.id, { onDelete: "cascade" }).notNull(),
  slug: varchar("slug", { length: 63 }).notNull(),
  username: varchar("username", { length: 255 }).notNull(),
  nombre: varchar("nombre", { length: 255 }).notNull(),
  estado: mysqlEnum("estado", ["activo", "deshabilitado"]).notNull().default("activo"),
  meta: json("meta"),
  borrador: json("borrador").notNull(),
  borradorActualizadoAt: datetime("borrador_actualizado_at", { fsp: 3 }).notNull(),
  borradorActualizadoPor: int("borrador_actualizado_por"),
  versionPublicadaId: int("version_publicada_id"),
  createdAt: datetime("created_at").notNull(),
  updatedAt: datetime("updated_at").notNull(),
}, (t) => [
  uniqueIndex("uq_sitio_tienda_restaurante").on(t.restauranteId),
  uniqueIndex("uq_sitio_tienda_slug").on(t.slug),
]);

export const sitioVersion = mysqlTable("sitio_version", {
  id: int("id").primaryKey().autoincrement(),
  sitioId: int("sitio_id").references(() => sitioTienda.id, { onDelete: "cascade" }).notNull(),
  restauranteId: int("restaurante_id").notNull(),
  numero: int("numero").notNull(),
  archivos: json("archivos").notNull(),
  runtimeVersion: varchar("runtime_version", { length: 10 }).notNull(),
  bundleKey: varchar("bundle_key", { length: 512 }).notNull(),
  cssKey: varchar("css_key", { length: 512 }),
  meta: json("meta"),
  buildLog: text("build_log"),
  creadoPor: int("creado_por"),
  createdAt: datetime("created_at").notNull(),
}, (t) => [
  uniqueIndex("uq_sitio_version_numero").on(t.sitioId, t.numero),
]);

export const sitioAsset = mysqlTable("sitio_asset", {
  id: int("id").primaryKey().autoincrement(),
  sitioId: int("sitio_id").references(() => sitioTienda.id, { onDelete: "cascade" }).notNull(),
  restauranteId: int("restaurante_id").notNull(),
  path: varchar("path", { length: 255 }).notNull(),
  sha: char("sha", { length: 64 }).notNull(),
  r2Key: varchar("r2_key", { length: 512 }).notNull(),
  contentType: varchar("content_type", { length: 100 }).notNull(),
  size: int("size").notNull(),
  createdAt: datetime("created_at").notNull(),
}, (t) => [
  uniqueIndex("uq_sitio_asset_path").on(t.sitioId, t.path),
]);

// Carrito de handoff entre un sitio de Páginas y el checkout de `my.piru.app`. Sin precios ni PII:
// sólo IDs, cantidades, opciones y notas. Vence a las 2 horas.
export const carritoPublico = mysqlTable("carrito_publico", {
  id: varchar("id", { length: 64 }).primaryKey(),
  restauranteId: int("restaurante_id").references(() => restaurante.id, { onDelete: "cascade" }).notNull(),
  sitioId: int("sitio_id"),
  items: json("items").notNull(),
  contexto: json("contexto"),
  returnUrl: varchar("return_url", { length: 512 }),
  expiraAt: datetime("expira_at").notNull(),
  createdAt: datetime("created_at").notNull(),
}, (t) => [
  index("idx_carrito_publico_expira").on(t.expiraAt),
]);

// Recompra por tandas: el dueño entra cuando quiere, elige a cuántos clientes escribirles y cuánto
// invertir en beneficios, y el sistema arma una tanda de mensajes personalizados para mandar ahora.
// Modelo y reglas: docs/CUSTOMERS_AND_GROWTH.md ("Recompra por tandas").
// Recompra en piloto automático: N mensajes por día durante D días, desde un número vinculado.
// Cada día, desde las 9, se arma sola la tanda del día (recompra_tanda.automatica_id) y sale por el
// WhatsApp vinculado. Reglas en lib/recompra-automatica.ts.
export const recompraAutomatica = mysqlTable("recompra_automatica", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id").references(() => restaurante.id).notNull(),
  // Desde qué número sale, como en recompra_tanda.
  alcance: mysqlEnum("alcance", ["todo", "local", "sucursal"]).notNull(),
  sucursalId: int("sucursal_id").references(() => sucursal.id, { onDelete: "set null" }),
  numeroEnvio: varchar("numero_envio", { length: 50 }),
  porDia: int("por_dia").notNull(),
  dias: int("dias").notNull(),
  presupuestoPorDia: decimal("presupuesto_por_dia", { precision: 12, scale: 2 }).default("0.00").notNull(),
  // Primer día del plan y último día en que se armó su tanda (fechas de Argentina, YYYY-MM-DD).
  inicio: varchar("inicio", { length: 10 }).notNull(),
  ultimoDiaArmado: varchar("ultimo_dia_armado", { length: 10 }),
  // Los mensajes que el dueño revisó antes de activar, por día (lib/recompra-automatica.ts, GuionPlan).
  guion: json("guion"),
  estado: mysqlEnum("estado", ["activa", "pausada", "terminada"]).default("activa").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().onUpdateNow().notNull(),
}, (table) => [
  index("idx_recompra_automatica_estado").on(table.estado),
  index("idx_recompra_automatica_rest").on(table.restauranteId, table.createdAt),
]);

export const recompraTanda = mysqlTable("recompra_tanda", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id").references(() => restaurante.id).notNull(),
  // `manual`: cada mensaje se abre en el WhatsApp del local. `api`: sale por la plantilla de Meta.
  canal: mysqlEnum("canal", ["manual", "api"]).default("manual").notNull(),
  cantidadPedida: int("cantidad_pedida").notNull(),
  // Lo que el dueño quiso invertir y lo que el reparto usó: el tope si todos usan su beneficio.
  presupuesto: decimal("presupuesto", { precision: 12, scale: 2 }).default("0.00").notNull(),
  presupuestoAsignado: decimal("presupuesto_asignado", { precision: 12, scale: 2 }).default("0.00").notNull(),
  conPuntos: boolean("con_puntos").default(false).notNull(),
  // Desde qué número sale la tanda. `sucursal`: sólo clientes que pidieron en esa sucursal y se
  // manda desde su WhatsApp; `local`: los pedidos sin sucursal; `todo` (o NULL en tandas viejas):
  // el local sin sucursales con número propio, toda la base. `numero_envio` queda como se mostró.
  alcance: mysqlEnum("alcance", ["todo", "local", "sucursal"]),
  sucursalId: int("sucursal_id").references(() => sucursal.id, { onDelete: "set null" }),
  numeroEnvio: varchar("numero_envio", { length: 50 }),
  // El dueño pidió que la tanda salga sola por el WhatsApp vinculado. El envío sigue cada día,
  // respetando el tope diario, hasta que no queden pendientes. NULL = se manda a mano.
  envioVinculadoAt: timestamp("envio_vinculado_at"),
  // La tanda la armó sola un plan de piloto automático (recompra_automatica). NULL = la armó el dueño.
  automaticaId: int("automatica_id"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("uq_recompra_tanda_rest_id").on(table.restauranteId, table.id),
  index("idx_recompra_tanda_automatica").on(table.automaticaId),
  index("idx_recompra_tanda_rest_fecha").on(table.restauranteId, table.createdAt),
]);

export const recompraTandaMensaje = mysqlTable("recompra_tanda_mensaje", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id").references(() => restaurante.id).notNull(),
  tandaId: int("tanda_id").notNull(),
  clienteId: int("cliente_id").notNull(),
  orden: int("orden").notNull(),
  clienteNombre: varchar("cliente_nombre", { length: 255 }).notNull(),
  telefono: varchar("telefono", { length: 20 }).notNull(),
  segmento: varchar("segmento", { length: 32 }).notNull(),
  angulo: varchar("angulo", { length: 32 }).notNull(),
  // El texto completo del modo manual (con el link al final) y la parte personal de la plantilla.
  texto: text("texto").notNull(),
  textoPlantilla: varchar("texto_plantilla", { length: 900 }).notNull(),
  // Por qué se le escribe y por qué este beneficio, en frases cortas para el dueño.
  motivos: json("motivos").notNull(),
  datos: json("datos").notNull(),
  beneficioTipo: mysqlEnum("beneficio_tipo", ["ninguno", "porcentaje", "monto_fijo", "envio_gratis", "puntos"]).default("ninguno").notNull(),
  beneficioValor: decimal("beneficio_valor", { precision: 12, scale: 2 }).default("0.00").notNull(),
  beneficioEtiqueta: varchar("beneficio_etiqueta", { length: 120 }),
  costoMaximo: decimal("costo_maximo", { precision: 12, scale: 2 }).default("0.00").notNull(),
  vigenciaHoras: int("vigencia_horas"),
  link: varchar("link", { length: 1024 }).notNull(),
  codigoDescuentoId: int("codigo_descuento_id"),
  enlaceId: int("enlace_id"),
  imagenUrl: varchar("imagen_url", { length: 512 }),
  estado: mysqlEnum("estado", ["pendiente", "enviado", "descartado"]).default("pendiente").notNull(),
  // `vinculado`: salió solo desde el WhatsApp del local vinculado como dispositivo (wa-vinculado).
  canalEnvio: mysqlEnum("canal_envio", ["wa_me", "api", "vinculado"]),
  enviadoAt: timestamp("enviado_at"),
  proveedorMessageId: varchar("proveedor_message_id", { length: 255 }),
  /** Línea vinculada desde la que salió un mensaje 'vinculado' (0 = principal). */
  vinculadoSucursalId: int("vinculado_sucursal_id"),
  errorEnvio: varchar("error_envio", { length: 255 }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("uq_recompra_tanda_mensaje_cliente").on(table.tandaId, table.clienteId),
  index("idx_recompra_tanda_mensaje_tanda").on(table.restauranteId, table.tandaId, table.orden),
  index("idx_recompra_tanda_mensaje_cliente").on(table.restauranteId, table.clienteId, table.enviadoAt),
  foreignKey({
    name: "fk_recompra_tanda_mensaje_tanda",
    columns: [table.restauranteId, table.tandaId],
    foreignColumns: [recompraTanda.restauranteId, recompraTanda.id],
  }),
  foreignKey({
    name: "fk_recompra_tanda_mensaje_cliente",
    columns: [table.restauranteId, table.clienteId],
    foreignColumns: [cliente.restauranteId, cliente.id],
  }),
]);

// Chats de WhatsApp de sólo lectura (tab Mensajes): lo que escribe el cliente al número del local,
// la respuesta automática y los mensajes de las tandas enviados por Meta. El panel no responde.
export const whatsappChatMensaje = mysqlTable("whatsapp_chat_mensaje", {
  id: int("id").primaryKey().autoincrement(),
  restauranteId: int("restaurante_id").references(() => restaurante.id).notNull(),
  telefono: varchar("telefono", { length: 20 }).notNull(),
  // Últimos 10 dígitos: junta "549341…" (lo que manda Meta) con "54341…" (lo que guardó el local).
  clave: varchar("clave", { length: 10 }).notNull(),
  direccion: mysqlEnum("direccion", ["entrante", "saliente"]).notNull(),
  origen: mysqlEnum("origen", ["cliente", "bot", "tanda"]).notNull(),
  texto: text("texto").notNull(),
  imagenUrl: varchar("imagen_url", { length: 512 }),
  waMessageId: varchar("wa_message_id", { length: 255 }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("uq_whatsapp_chat_mensaje_wa").on(table.restauranteId, table.waMessageId),
  index("idx_whatsapp_chat_mensaje_clave").on(table.restauranteId, table.clave, table.createdAt),
  index("idx_whatsapp_chat_mensaje_fecha").on(table.restauranteId, table.createdAt),
]);

// WhatsApp del local vinculado como dispositivo (servicio `wa-vinculado/`, whatsmeow). Lo escribe el
// servicio por `/api/whatsapp-vinculado/evento`; el backend lo lee sin llamarlo (tienda pública).
// Una fila por línea: sucursalId 0 = el WhatsApp principal del local; N = la sucursal N con WhatsApp
// propio (no es FK: 0 no es una sucursal).
export const whatsappVinculado = mysqlTable("whatsapp_vinculado", {
  restauranteId: int("restaurante_id").references(() => restaurante.id).notNull(),
  sucursalId: int("sucursal_id").default(0).notNull(),
  conectado: boolean("conectado").default(false).notNull(),
  telefono: varchar("telefono", { length: 32 }),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => [
  primaryKey({ columns: [table.restauranteId, table.sucursalId] }),
]);
