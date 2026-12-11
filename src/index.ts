import 'dotenv/config';
import { createSign } from 'node:crypto';
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { authRoute } from './routes/auth'
import { restauranteRoute } from './routes/restaruante'
import { mesaRoute } from './routes/mesa';
import { mesasLocalesRoute } from './routes/mesas-locales';
import { productoRoute } from './routes/producto';
import { pedidoRoute } from './routes/pedido';
import { categoriaRoute } from './routes/categoria';
import { ingredienteRoute } from './routes/ingrediente';
import { agregadoRoute } from './routes/agregado';
import { mercadopagoRoute } from './routes/mercadopago';
import { notificacionRoute } from './routes/notificacion';
import { publicRoute } from './routes/public';
import { clientesRoute } from './routes/clientes';
import { wsManager } from './websocket/manager';
import type { WebSocketMessage } from './types/websocket';
import { drizzle } from 'drizzle-orm/mysql2';
import { pool } from './db';
import { mesa as MesaTable, sala as SalaTable, pedido as PedidoTable } from './db/schema';
import { eq, desc } from 'drizzle-orm';
import { createBunWebSocket } from "hono/bun";
import type { ServerWebSocket } from "bun";
import { verifyToken } from './libs/jwt';
import { webhookRoute } from './routes/webhook';
import { cucuruRoute } from './routes/cucuru';
import { ropaRoute } from './routes/ropa';
import { zonaDeliveryRoute } from './routes/zona-delivery';
import { zonaEspecialRoute } from './routes/zonas-especiales';
import { codigoDescuentoRoute } from './routes/codigo-descuento';
import { migrationRoute } from './routes/migration';
import { pedidoUnificadoRoute } from './routes/pedido-unificado';
import { mpQrCallbackRoute, posQrRoute } from './routes/pos-qr';
import { metricasRoute } from './routes/metricas';
import { onboardingRoute } from './routes/onboarding';
import { sucursalesRoute } from './routes/sucursales'
import { repartidoresRoute } from './routes/repartidores';
import { facturacionRoute } from './routes/facturacion'
import { whatsappOauthRoute } from './routes/whatsapp-oauth';
import { cartaIaRoute } from './routes/carta-ia';
import { planesRoute, suscripcionRoute } from './routes/planes';
import { mensajesRoute } from './routes/mensajes';
import { modulosRoute } from './routes/modulos';
import { planesTiendaRoute } from './routes/planes-tienda';
import { stockRoute } from './routes/stock';
import { kdsRoute } from './routes/kds';
import { puntosRoute } from './routes/puntos';
import { pagoRoute } from './routes/pago';
import { internoRoute } from './routes/interno';
import { marketingLocalRoute } from './routes/marketing-local';
import { recompraTandasRoute, reanudarEnviosVinculados } from './routes/recompra-tandas';
import { whatsappVinculadoRoute } from './routes/whatsapp-vinculado';
import { demoPanelRoute } from './routes/demo-panel';
import { datosEjemploRoute } from './routes/datos-ejemplo';
import { prospeccionRoute } from './routes/prospeccion';
import { operadorRoute } from './routes/operador';
import { demoSigueAbierta } from './lib/demo-panel';
import { puedeSocketAdmin } from './lib/sesiones-app';
import { claimRoute } from './routes/claim';
import { staffLoginRoute, staffRoute } from './routes/staff';
import { mozosRoute } from './routes/mozos';
import { marketingCampanasRoute, marketingPublicRoute } from './routes/marketing';
import { resolverSesionStaff } from './lib/staff';
import { MODULE_KEYS, tieneModuloActivo } from './lib/modulos';
import { serveStatic } from 'hono/bun';
import { readFileSync } from 'node:fs';
import { publicStoreApiPath, publicStoreOrigin, storeSlugFromHostname } from './lib/public-store-origin';
import { esSitioDePaginas, iniciarCacheSitios, paginasApiPath, restauranteDeOrigenPaginas } from './lib/sitios-publicados';
import { sitiosRoute } from './routes/sitios';
import { carritosPublicosRoute, limpiarCarritosVencidos } from './routes/carritos-publicos';

// Destructure upgradeWebSocket and websocket from the helper function's return
const { upgradeWebSocket, websocket } = createBunWebSocket<ServerWebSocket>();

// Usar Map normal con ID único por conexión en lugar de WeakMap
interface WsConnectionData {
  mesaId: number;
  pedidoId: number;
  qrToken: string;
  clienteId?: string;
}
const wsConnections = new Map<string, WsConnectionData>();
let connectionCounter = 0;

// Validate required environment variables
const requiredEnvVars = [
  'DB_USER',
  'DB_PASSWORD',
  'DB_NAME',
  'JWT_SECRET'
];

for (const envVar of requiredEnvVars) {
  if (!process.env[envVar]) {
    console.error(`❌ Missing required environment variable: ${envVar}`);
    process.exit(1);
  }
}

console.log('✅ All required environment variables are present');

const app = new Hono()

// Configure CORS
const ORIGENES_CONOCIDOS = [
    'http://localhost:4321',
    'http://localhost:3000',
    'http://localhost:5173',
    'http://localhost:5174', // panel interno (Vite dev, puerto siguiente al del admin)
    'http://localhost:5175', // PWA de mozos (Vite dev)
    'https://piru.app',
    'https://admin.piru.app',
    'https://interno.piru.app',      // panel interno del fundador (Cloudflare Pages)
    'https://piru-interno.pages.dev', // preview/deploy por defecto de Cloudflare Pages
    'https://my.piru.app',
    'https://mozos.piru.app',
    'https://www.piru.app',
    'https://pages.piru.app',        // Páginas: editor de sitios propios (docs/PAGINAS_PROPIAS.md)
    'http://localhost:5177',         // Páginas (Vite dev)
    // 👇 AGREGA ESTOS PARA TAURI DESKTOP 👇
    'tauri://localhost',        // Protocolo estándar de Tauri en Windows/Linux (antiguo/custom)
    'https://tauri.localhost',  // Protocolo estándar de Tauri v2 en Windows
    'http://tauri.localhost',   // Variación posible
    'https://alfajor.pages.dev',
    'https://alfajorconpapas.com',
    'https://che-milanesa.pages.dev',
    'https://che-milanesa.com',
    'https://juanchosandwicheria.com',
    'https://www.juanchosandwicheria.com',
    'https://panther-d5w.pages.dev',
    'https://pantherburger.com',
    'https://www.pantherburger.com',
    'https://burgersdelsur.pages.dev',
    'https://burgersdelsur.com',
    'https://www.burgersdelsur.com'
]

/** Slug de un sitio de Páginas publicado si el origen es uno, o `null`. */
const origenDePaginas = (origin: string | undefined): string | null => {
  if (!origin || !publicStoreOrigin(origin)) return null
  const slug = storeSlugFromHostname(new URL(origin).hostname)
  return esSitioDePaginas(slug) ? slug : null
}

// Un sitio de Páginas corre código de terceros: el CORS solo no alcanza, porque un `sendBeacon` o un
// `fetch` no-cors igual ejecuta el handler. Fuera de su lista cerrada, 403 antes de cualquier ruta.
// Sin `Origin` (curl, jobs) no cambia nada. Ver docs/PAGINAS_PROPIAS.md, 10.5.
app.use('*', async (c, next) => {
  if (origenDePaginas(c.req.header('Origin')) && !paginasApiPath(c.req.path) && c.req.method !== 'OPTIONS')
    return c.json({ error: 'No disponible desde un sitio propio', code: 'sitio_sin_permiso' }, 403)
  await next()
})

app.use('*', cors({
  origin: (origin, c) => {
    // Sitios de Páginas: sólo su lista cerrada (leer la tienda, campañas, eventos y el carrito).
    if (origenDePaginas(origin)) return paginasApiPath(c.req.path) ? origin : null
    // Tiendas propias (`<tienda>.piru.app`): sólo los caminos públicos y de pago. La autorización
    // sigue en cada endpoint; habilitar CORS no da acceso a rutas privadas.
    if (publicStoreApiPath(c.req.path) && publicStoreOrigin(origin)) return origin
    return ORIGENES_CONOCIDOS.includes(origin) ? origin : null
  },
  allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowHeaders: ['Content-Type', 'Authorization', 'Upgrade-Insecure-Requests', 'Idempotency-Key'],
  credentials: true,
}))

app.get('/public/updates/latest.json', (c) => {
  try {
    const filePath = './public/updates/latest.json'
    const fileContent = readFileSync(filePath, 'utf8')
    const data = JSON.parse(fileContent)

    return c.json(data, 200, {
      'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
      'Pragma': 'no-cache',
      'Expires': '0',
      'Access-Control-Allow-Origin': '*', // Crucial para Tauri
    })
  } catch (err) {
    return c.json({ error: 'Update file not found' }, 404)
  }
})

app.use('/public/updates/*', serveStatic({
  root: './',
  rewriteRequestPath: (path) => path // Esto mapea /public/updates -> ./public/updates
}))

app.get('/', (c) => {
  return c.text('Piru API - Servidor corriendo correctamente')
})

// index.ts

app.get('/qz/certificate', async (c) => {
  try {
    // Leemos el archivo y lo devolvemos tal cual, sin trim ni modificaciones
    const cert = await Bun.file('digital-certificate.txt').text();
    return c.text(cert);
  } catch (error) {
    console.error("Error leyendo certificado:", error);
    return c.text("Error reading certificate", 500);
  }
});

app.post('/qz/sign', async (c) => {
  try {
    // 1. Leemos el mensaje que envía QZ Tray
    const requestData = (await c.req.text()).trim(); // TRIM es vital

    // 2. Leemos la clave privada del archivo
    // Asegúrate que 'private-key.pem' esté en la misma carpeta donde corres el comando bun
    const privateKey = (await Bun.file('private-key.pem').text()).trim();

    if (!requestData) {
      return c.text("Error: Empty body", 400);
    }

    // 3. Firmamos usando SHA512
    const signer = createSign('SHA512');
    signer.update(requestData);
    signer.end();

    // 4. Generamos la firma en Base64
    const signature = signer.sign(privateKey, 'base64');

    // 5. Devolvemos la firma como texto plano
    return c.text(signature);

  } catch (error) {
    console.error("Error firmando QZ:", error);
    return c.text("Error signing message", 500);
  }
});

// API Routes
app.basePath('/api')
  .route('/auth', authRoute)
  .route('/restaurante', restauranteRoute)
  .route('/mesa', mesaRoute)
  .route('/mesas-locales', mesasLocalesRoute)
  .route('/producto', productoRoute)
  .route('/pedido', pedidoRoute)
  .route('/categoria', categoriaRoute)
  .route('/ingrediente', ingredienteRoute)
  .route('/agregado', agregadoRoute)
  .route('/mp', mercadopagoRoute)
  .route('/notificacion', notificacionRoute)
  .route('/public', publicRoute)
  .route('/public', marketingPublicRoute)
  .route('/public/carritos', carritosPublicosRoute)
  .route('/sitios', sitiosRoute)
  .route('/ropa', ropaRoute)
  .route('/marketing', marketingCampanasRoute)
  .route('/public/claim', claimRoute)
  .route('/clientes', clientesRoute)
  .route('/webhook', webhookRoute)
  .route('/cucuru', cucuruRoute)
  .route('/zona-delivery', zonaDeliveryRoute)
  .route('/zonas-especiales', zonaEspecialRoute)
  .route('/codigo-descuento', codigoDescuentoRoute)
  .route('/migrate-pedidos', migrationRoute)
  .route('/pedido-unificado', pedidoUnificadoRoute)
  .route('/pos-qr', posQrRoute)
  .route('/mp-qr', mpQrCallbackRoute)
  .route('/metricas', metricasRoute)
  .route('/onboarding', onboardingRoute)
  .route('/sucursales', sucursalesRoute)
  .route('/repartidores', repartidoresRoute)
  .route('/facturacion', facturacionRoute)
  .route('/whatsapp-oauth', whatsappOauthRoute)
  .route('/carta-ia', cartaIaRoute)
  .route('/suscripcion', suscripcionRoute)
  .route('/planes', planesRoute)
  .route('/modulos', modulosRoute)
  .route('/planes-tienda', planesTiendaRoute)
  .route('/stock', stockRoute)
  .route('/kds', kdsRoute)
  .route('/puntos', puntosRoute)
  .route('/staff', staffLoginRoute)
  .route('/staff', staffRoute)
  .route('/mozos', mozosRoute)
  .route('/mensajes', mensajesRoute)
  .route('/pago', pagoRoute)
  .route('/interno', internoRoute)
  .route('/marketing-local', marketingLocalRoute)
  .route('/recompra-tandas', recompraTandasRoute)
  .route('/whatsapp-vinculado', whatsappVinculadoRoute)
  .route('/demo-panel', demoPanelRoute)
  .route('/datos-ejemplo', datosEjemploRoute)
  .route('/prospeccion', prospeccionRoute)
  .route('/operador', operadorRoute)
// IMPORTANT: Admin WebSocket endpoint MUST come BEFORE /ws/:qrToken
// because :qrToken would match "admin" as a token
app.get(
  '/ws/admin',
  upgradeWebSocket(async (c: any) => {
    const token = c.req.query('token');
    let restauranteId: number | null = null;

    // Verify JWT token
    if (token) {
      try {
        const decoded = await verifyToken(token);
        if (puedeSocketAdmin(decoded)) {
          // La sesión de la demo también ve el feed, sólo mientras la tienda no tenga dueño.
          if (decoded.demo !== true || await demoSigueAbierta(drizzle(pool), decoded.id)) restauranteId = decoded.id;
        }
        console.log(`🔑 Admin token válido - Restaurante ID: ${restauranteId}`);
      } catch (error) {
        console.error('❌ Invalid admin token:', error);
      }
    }

    if (!restauranteId) {
      return {
        async onOpen(event: any, ws: any) {
          console.error('❌ Admin connection without valid token');
          ws.close(1008, 'Token inválido o no proporcionado');
        },
        async onMessage(event: any, ws: any) { },
        async onClose(event: any, ws: any) { },
        async onError(event: any, ws: any) { }
      };
    }

    const adminConnectionId = `admin-${restauranteId}-${Date.now()}`;

    return {
      async onOpen(event: any, ws: any) {
        console.log(`🔑 Admin WebSocket conectado - Restaurante: ${restauranteId}`);
        wsManager.addAdminConnection(restauranteId!, ws);

        // Send initial state of all mesas
        try {
          const estadoMesas = await wsManager.getEstadoMesasRestaurante(restauranteId!);
          ws.send(JSON.stringify({
            type: 'ADMIN_ESTADO_MESAS',
            payload: { mesas: estadoMesas }
          }));
          console.log(`📊 Estado inicial enviado: ${estadoMesas.length} mesas`);

          // Send saved notifications from database
          const notificaciones = await wsManager.getNotificacionesRestaurante(restauranteId!);
          ws.send(JSON.stringify({
            type: 'ADMIN_NOTIFICACIONES_INICIAL',
            payload: { notificaciones }
          }));
          console.log(`🔔 Notificaciones iniciales enviadas: ${notificaciones.length}`);
        } catch (error) {
          console.error('Error sending initial admin state:', error);
        }
      },

      async onMessage(event: any, ws: any) {
        try {
          const messageStr = typeof event.data === 'string' ? event.data : event.data.toString();
          const data = JSON.parse(messageStr);

          console.log(`📨 Admin [${adminConnectionId}]:`, data.type);

          switch (data.type) {
            case 'PING':
              ws.send(JSON.stringify({ type: 'PONG' }));
              break;

            case 'REFRESH_MESAS':
              const estadoMesas = await wsManager.getEstadoMesasRestaurante(restauranteId!);
              ws.send(JSON.stringify({
                type: 'ADMIN_ESTADO_MESAS',
                payload: { mesas: estadoMesas }
              }));
              break;

            case 'MARCAR_PEDIDO_LISTO':
              // Modo carrito: marcar pedido como listo para retirar
              const { pedidoId, mesaId } = data.payload;
              if (pedidoId && mesaId) {
                await wsManager.marcarPedidoListo(pedidoId, mesaId);
                ws.send(JSON.stringify({
                  type: 'PEDIDO_LISTO_CONFIRMADO',
                  payload: { pedidoId, mesaId }
                }));
              }
              break;
          }
        } catch (error) {
          console.error('Error processing admin message:', error);
        }
      },

      async onClose(event: any, ws: any) {
        console.log(`🔓 Admin WebSocket desconectado - Restaurante: ${restauranteId}`);
        wsManager.removeAdminConnection(restauranteId!, ws);
      },

      async onError(event: any, ws: any) {
        console.error('❌ Admin WebSocket error:', event);
      }
    };
  })
)

// Canal exclusivo de la PWA de mozos. La sesión se verifica antes del upgrade
// y cada conexión recibe eventos únicamente de su restaurante/sucursal.
app.get(
  '/ws/mozos',
  upgradeWebSocket(async (c: any) => {
    const token = c.req.query('token')
    const principal = token ? await resolverSesionStaff(drizzle(pool), token) : null
    const db = drizzle(pool)
    // La sucursal no es obligatoria: sin ella el mozo opera sobre todo el restaurante.
    const modulosActivos = principal ? await Promise.all([
      tieneModuloActivo(db, principal.restauranteId, MODULE_KEYS.POS),
      tieneModuloActivo(db, principal.restauranteId, MODULE_KEYS.MESAS),
    ]) : [false, false]
    if (!principal || !modulosActivos.every(Boolean)) {
      return {
        async onOpen(_event: any, ws: any) { ws.close(1008, 'Sesión de staff inválida o módulos POS/Mesas inactivos') },
        async onMessage() {}, async onClose() {}, async onError() {},
      }
    }
    return {
      async onOpen(_event: any, ws: any) {
        wsManager.addMozoConnection(principal.restauranteId, principal.sucursalId, ws)
        ws.send(JSON.stringify({ type: 'MOZO_READY', payload: { sucursalId: principal.sucursalId } }))
      },
      async onMessage(event: any, ws: any) {
        try {
          const data = JSON.parse(typeof event.data === 'string' ? event.data : event.data.toString())
          if (data.type === 'PING') ws.send(JSON.stringify({ type: 'PONG' }))
        } catch { /* mensajes inválidos no alteran el canal */ }
      },
      async onClose(_event: any, ws: any) { wsManager.removeMozoConnection(principal.restauranteId, principal.sucursalId, ws) },
      async onError(event: any) { console.error('❌ Mozo WebSocket error:', event) },
    }
  }),
)

// WebSocket endpoint for order tracking (customer-facing MisPedidos)
app.get(
  '/ws/tracking/:restauranteId/:telefono',
  upgradeWebSocket(async (c: any) => {
    const restauranteId = parseInt(c.req.param('restauranteId'), 10);
    const telefono = decodeURIComponent(c.req.param('telefono'));
    const key = `tracking-${restauranteId}-${telefono}`;

    return {
      async onOpen(event: any, ws: any) {
        if (!wsManager.trackingClients.has(key)) {
          wsManager.trackingClients.set(key, new Set());
        }
        wsManager.trackingClients.get(key)!.add(ws);
        console.log(`📱 Tracking client conectado: ${key}`);
      },
      async onMessage(event: any, ws: any) {
        try {
          const data = JSON.parse(typeof event.data === 'string' ? event.data : event.data.toString());
          if (data.type === 'PING') ws.send(JSON.stringify({ type: 'PONG' }));
        } catch { }
      },
      async onClose(event: any, ws: any) {
        if (wsManager.trackingClients.has(key)) {
          wsManager.trackingClients.get(key)!.delete(ws);
          if (wsManager.trackingClients.get(key)!.size === 0) {
            wsManager.trackingClients.delete(key);
          }
        }
        console.log(`📱 Tracking client desconectado: ${key}`);
      },
      async onError(event: any, ws: any) {
        console.error('❌ Tracking WebSocket error:', event);
      }
    };
  })
)

// WebSocket endpoint for public clients (e.g. tracking Delivery/Takeaway payment success)
app.get(
  '/ws/public/:tipo/:pedidoId',
  upgradeWebSocket(async (c: any) => {
    const tipo = c.req.param('tipo'); // delivery | takeaway
    const pedidoId = parseInt(c.req.param('pedidoId'), 10);
    const key = `${tipo}-${pedidoId}`;

    return {
      async onOpen(event: any, ws: any) {
        if (!wsManager.publicClients.has(key)) {
          wsManager.publicClients.set(key, new Set());
        }
        wsManager.publicClients.get(key)!.add(ws);
        console.log(`🔌 Cliente público conectado: ${key}`);
      },
      async onClose(event: any, ws: any) {
        if (wsManager.publicClients.has(key)) {
          wsManager.publicClients.get(key)!.delete(ws);
          if (wsManager.publicClients.get(key)!.size === 0) {
            wsManager.publicClients.delete(key);
          }
        }
        console.log(`🔌 Cliente público desconectado: ${key}`);
      }
    };
  })
)

// WebSocket endpoint for mesa clients (must come AFTER /ws/admin and others)
app.get(
  '/ws/:qrToken',
  upgradeWebSocket(async (c: any) => {
    const db = drizzle(pool);
    const qrToken = c.req.param('qrToken');
    // Un sitio de Páginas (pedido en grupo en la misma página) sólo entra a las salas de su local:
    // nunca a una mesa ni a la sala de otro local.
    const restauranteDelSitio = restauranteDeOrigenPaginas(c.req.header('Origin'));

    // Buscar mesa y pedido antes de establecer la conexión
    let mesaId: number | null = null;
    let pedidoId: number | null = null;
    let isSalaConnection = false;

    try {
      let mesa = restauranteDelSitio ? [] : await db.select()
        .from(MesaTable)
        .where(eq(MesaTable.qrToken, qrToken))
        .limit(1);

      if (!mesa || mesa.length === 0) {
        // Try with sala
        const sala = await db.select().from(SalaTable).where(eq(SalaTable.token, qrToken)).limit(1);
        if (!sala || sala.length === 0) {
          throw new Error('Mesa o Sala no encontrada');
        }
        if (restauranteDelSitio && sala[0].restauranteId !== restauranteDelSitio) {
          throw new Error('La sala no es de este sitio');
        }
        // Sala: use offset ID, pedidoId = 0 (items stored in-memory)
        isSalaConnection = true;
        mesa = [{
          ...sala[0],
          id: sala[0].id + 1000000, // Offset to avoid ID collision
          qrToken: sala[0].token
        }];
        mesaId = mesa[0].id;
        pedidoId = 0; // Sentinel: no legacy pedido for sala
      } else {
        mesaId = mesa[0].id;

        // Buscar último pedido (solo para mesas legacy)
        const ultimoPedido = await db.select()
          .from(PedidoTable)
          .where(eq(PedidoTable.mesaId, mesaId))
          .orderBy(desc(PedidoTable.createdAt))
          .limit(1);

        if (!ultimoPedido || ultimoPedido.length === 0) {
          const nuevoPedido = await db.insert(PedidoTable).values({
            mesaId,
            restauranteId: mesa[0].restauranteId!,
            estado: 'pending',
            total: '0.00'
          });
          pedidoId = Number(nuevoPedido[0].insertId);
        } else if (ultimoPedido[0].estado === 'archived') {
          const nuevoPedido = await db.insert(PedidoTable).values({
            mesaId,
            restauranteId: mesa[0].restauranteId!,
            estado: 'pending',
            total: '0.00'
          });
          pedidoId = Number(nuevoPedido[0].insertId);
        } else if (ultimoPedido[0].estado === 'closed') {
          const todosPagaron = await wsManager.verificarTodosPagaron(ultimoPedido[0].id);
          if (todosPagaron) {
            const nuevoPedido = await db.insert(PedidoTable).values({
              mesaId,
              restauranteId: mesa[0].restauranteId!,
              estado: 'pending',
              total: '0.00'
            });
            pedidoId = Number(nuevoPedido[0].insertId);
          } else {
            pedidoId = ultimoPedido[0].id;
          }
        } else {
          pedidoId = ultimoPedido[0].id;
        }
      }
    } catch (error) {
      console.error('Error al buscar mesa/pedido:', error);
    }

    // Validar que tenemos mesaId y pedidoId (0 es válido para sala)
    if (!mesaId || pedidoId === null) {
      // Retornar handlers que rechazan la conexión
      return {
        async onOpen(event: any, ws: any) {
          console.error('❌ No se pudo establecer mesaId o pedidoId');
          ws.close(1008, 'Mesa o pedido no encontrado');
        },
        async onMessage(event: any, ws: any) {
          ws.close(1008, 'Mesa o pedido no encontrado');
        },
        async onClose(event: any, ws: any) { },
        async onError(event: any, ws: any) {
          console.error('❌ WebSocket error:', event);
        }
      };
    }

    // Generar ID único para esta conexión en el closure
    const connectionId = `conn-${++connectionCounter}-${Date.now()}`;

    // Retornar los handlers de WebSocket
    return {
      async onOpen(event: any, ws: any) {
        // Guardar datos usando el ID de conexión del closure
        wsConnections.set(connectionId, {
          mesaId: mesaId!,
          pedidoId: pedidoId!,
          qrToken
        });

        console.log(`✅ Cliente conectado [${connectionId}] - QR: ${qrToken}, Mesa: ${mesaId}, Pedido: ${pedidoId}`);
      },

      async onMessage(event: any, ws: any) {
        try {
          const messageStr = typeof event.data === 'string' ? event.data : event.data.toString();
          const data: WebSocketMessage = JSON.parse(messageStr);

          // Usar el ID de conexión del closure para obtener los datos
          let wsData = wsConnections.get(connectionId);

          // Si no existe, crear con los valores del closure
          if (!wsData) {
            wsData = { mesaId: mesaId!, pedidoId: pedidoId!, qrToken };
            wsConnections.set(connectionId, wsData);
          }

          const currentMesaId = wsData.mesaId;
          const currentPedidoId = wsData.pedidoId;

          if (!currentMesaId || currentPedidoId === null || currentPedidoId === undefined) {
            console.error('❌ No se pudo obtener mesaId o pedidoId');
            ws.send(JSON.stringify({
              type: 'ERROR',
              payload: {
                message: 'Conexión no inicializada correctamente'
              }
            }));
            return;
          }

          console.log(`📨 [${connectionId}] Mesa ${currentMesaId}:`, data.type);

          switch (data.type) {
            case 'CLIENTE_CONECTADO':
              // Actualizar clienteId en los datos de conexión
              wsData.clienteId = data.payload.clienteId;
              wsConnections.set(connectionId, wsData);

              const session = await wsManager.addClient(
                currentMesaId,
                currentPedidoId,
                ws,
                data.payload.clienteId,
                data.payload.nombre,
                data.payload.telefono
              );

              // Enviar estado inicial
              const estadoInicial = await wsManager.getEstadoInicial(currentPedidoId, currentMesaId);
              const sessionWithCheckout = wsManager.getSession(currentMesaId);
              ws.send(JSON.stringify({
                type: 'ESTADO_INICIAL',
                payload: {
                  items: estadoInicial.items || [],
                  pedido: estadoInicial.pedido,
                  total: estadoInicial.pedido?.total || '0.00',
                  estado: estadoInicial.pedido?.estado || 'pending',
                  clientes: session.clientes,
                  mesaId: currentMesaId,
                  pedidoId: currentPedidoId,
                  checkoutDeliveryData: sessionWithCheckout?.checkoutDeliveryData,
                  checkoutEditSemaphore: sessionWithCheckout?.checkoutEditSemaphore
                }
              }));

              console.log(`👤 Cliente "${data.payload.nombre}" (${data.payload.telefono || 'sin tel'}) unido a mesa ${currentMesaId}`);

              // Notificar a otros clientes
              wsManager.broadcast(currentMesaId, {
                type: 'CLIENTE_UNIDO',
                payload: {
                  cliente: {
                    id: data.payload.clienteId,
                    nombre: data.payload.nombre,
                    telefono: data.payload.telefono
                  },
                  clientes: session.clientes
                }
              }, ws);
              break;

            case 'AGREGAR_ITEM':
              console.log(`➕ Agregando item - Cliente: ${data.payload.clienteNombre}`);
              await wsManager.agregarItem(currentPedidoId, currentMesaId, data.payload, ws);
              break;

            case 'ELIMINAR_ITEM':
              console.log(`➖ Eliminando item ${data.payload.itemId}`);
              await wsManager.eliminarItem(data.payload.itemId, currentPedidoId, currentMesaId);
              break;

            case 'ACTUALIZAR_CANTIDAD':
              console.log(`🔄 Actualizando cantidad - Item ${data.payload.itemId}: ${data.payload.cantidad}`);
              await wsManager.actualizarCantidad(
                data.payload.itemId,
                data.payload.cantidad,
                currentPedidoId,
                currentMesaId
              );
              break;

            case 'CONFIRMAR_PEDIDO':
              // Mantener compatibilidad: si solo hay un cliente, confirmar directamente
              const sessionForConfirm = wsManager.getSession(currentMesaId);
              if (sessionForConfirm && sessionForConfirm.clientes.length <= 1) {
                // Sala (mesaId >= 1000000): crear delivery/takeaway, no pedido de mesa
                if (currentMesaId >= 1000000) {
                  console.log(`✅ Confirmando pedido sala ${currentPedidoId} (cliente único)`);
                  await wsManager.confirmarPedidoSala(currentPedidoId, currentMesaId, sessionForConfirm);
                } else {
                  console.log(`✅ Confirmando pedido ${currentPedidoId} (cliente único)`);
                  await wsManager.confirmarPedido(currentPedidoId, currentMesaId);
                }
              } else {
                console.log(`⚠️ CONFIRMAR_PEDIDO ignorado - usar INICIAR_CONFIRMACION para múltiples clientes`);
              }
              break;

            case 'INICIAR_CONFIRMACION':
              console.log(`🔔 Iniciando confirmación grupal - Mesa ${currentMesaId}, Cliente: ${data.payload.clienteNombre}`);
              wsManager.iniciarConfirmacion(currentMesaId, data.payload.clienteId, data.payload.clienteNombre);
              break;

            case 'USUARIO_CONFIRMO':
              console.log(`✅ Usuario confirmó - Mesa ${currentMesaId}, Cliente: ${data.payload.clienteId}`);
              wsManager.usuarioConfirma(currentMesaId, data.payload.clienteId);
              break;

            case 'USUARIO_CANCELO':
              console.log(`❌ Usuario canceló - Mesa ${currentMesaId}, Cliente: ${data.payload.clienteNombre}`);
              wsManager.usuarioCancela(currentMesaId, data.payload.clienteId, data.payload.clienteNombre);
              break;

            case 'INICIAR_EDICION_CHECKOUT':
              console.log(`Checkout: 🔒 Iniciando edición - Mesa ${currentMesaId}, Cliente: ${data.payload.clienteNombre}`);
              wsManager.iniciarEdicionCheckout(currentMesaId, data.payload.clienteId, data.payload.clienteNombre);
              break;

            case 'MODIFICAR_CHECKOUT':
              // Omitimos el log por stroke para no saturar
              wsManager.modificarCheckout(currentMesaId, data.payload.clienteId, data.payload.updates);
              break;

            case 'CANCELAR_EDICION_CHECKOUT':
              console.log(`Checkout: 🔓 Cancelando edición - Mesa ${currentMesaId}, Cliente: ${data.payload.clienteNombre}`);
              wsManager.cancelarEdicionCheckout(currentMesaId, data.payload.clienteId);
              break;

            case 'ACEPTAR_EDICION_CHECKOUT':
              console.log(`Checkout: 💾 Guardando edición - Mesa ${currentMesaId}, Cliente: ${data.payload.clienteNombre}`);
              wsManager.aceptarEdicionCheckout(currentMesaId, data.payload.clienteId);
              break;

            case 'CERRAR_PEDIDO':
              console.log(`🔒 Cerrando pedido ${currentPedidoId}`);
              await wsManager.cerrarPedido(currentPedidoId, currentMesaId);
              break;

            case 'LLAMAR_MOZO':
              console.log(`🔔 Llamando al mozo - Mesa ${currentMesaId}`);
              wsManager.llamarMozo(currentMesaId, data.payload.clienteNombre || 'Cliente');
              // Responder solo al cliente que llamó
              ws.send(JSON.stringify({
                type: 'MOZO_NOTIFICADO',
                payload: { message: 'Mozo notificado' }
              }));
              break;

            case 'PAGAR_PEDIDO':
              console.log(`💳 Pagando pedido ${currentPedidoId} - Método: ${data.payload.metodo}, Total del cliente: ${data.payload.total || 'no enviado'}`);
              await wsManager.pagarPedido(currentPedidoId, currentMesaId, data.payload.metodo, data.payload.total);
              break;

            default:
              console.warn(`⚠️ Tipo de mensaje desconocido: ${data.type}`);
          }
        } catch (error) {
          console.error('❌ Error procesando mensaje WebSocket:', error);

          try {
            ws.send(JSON.stringify({
              type: 'ERROR',
              payload: {
                message: 'Error procesando solicitud',
                error: error instanceof Error ? error.message : 'Unknown error'
              }
            }));
          } catch (sendError) {
            console.error('❌ Error enviando mensaje de error:', sendError);
          }
        }
      },

      async onClose(event: any, ws: any) {
        const wsData = wsConnections.get(connectionId);

        if (wsData) {
          const { mesaId: closingMesaId, clienteId } = wsData;

          console.log(`👋 [${connectionId}] Cliente desconectado - Mesa: ${closingMesaId}, Cliente: ${clienteId || 'desconocido'}`);

          wsManager.removeClient(closingMesaId, clienteId, ws);

          // Notificar a otros clientes
          const session = wsManager.getSession(closingMesaId);
          if (session) {
            wsManager.broadcast(closingMesaId, {
              type: 'CLIENTE_DESCONECTADO',
              payload: {
                clienteId: clienteId,
                clientes: session.clientes
              }
            });
          }

          // Limpiar datos del Map
          wsConnections.delete(connectionId);
        } else {
          console.log(`👋 [${connectionId}] Conexión cerrada (sin datos de sesión)`);
        }
      },

      async onError(event: any, ws: any) {
        console.error('❌ WebSocket error:', event);
      }
    }
  })
)

// Páginas: qué subdominios son sitios publicados (CORS) y limpieza de carritos de handoff vencidos.
iniciarCacheSitios(() => drizzle(pool));
setInterval(() => {
  limpiarCarritosVencidos(drizzle(pool)).catch(() => console.error('[carritos] No se pudo limpiar'));
}, 15 * 60_000);

// Recompra trabaja por tandas que arma el dueño (routes/recompra-tandas.ts): ya no hay una agenda
// que se recalcule sola ni envíos automáticos sin confirmar, así que el tick del motor no corre.
// La excepción es una tanda que el dueño pidió mandar sola por el WhatsApp vinculado: sigue cada
// día, con tope diario, hasta terminarse.
setTimeout(() => { reanudarEnviosVinculados().catch(() => console.error('[tandas] No se pudo reanudar el envío vinculado')) }, 30_000);
setInterval(() => {
  reanudarEnviosVinculados().catch(() => console.error('[tandas] No se pudo reanudar el envío vinculado'));
}, 20 * 60_000);

export default {
  port: process.env.PORT || 3000,
  fetch: app.fetch,
  websocket, // Exportar el handler de websocket de Hono
  idleTimeout: 120, // 2 minutos para requests largos (ej: migración de pedidos)
}

console.log(`🚀 Servidor iniciado en puerto ${process.env.PORT || 3000}`);
console.log(`📡 WebSocket disponible en ws://localhost:${process.env.PORT || 3000}/ws/:qrToken`);
console.log(`🔑 Admin WebSocket disponible en ws://localhost:${process.env.PORT || 3000}/ws/admin?token=JWT_TOKEN`);
