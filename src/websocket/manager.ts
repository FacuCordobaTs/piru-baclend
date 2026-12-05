import { calcularBeneficioCupon } from '../lib/cupones'
import { MODULE_KEYS, tieneModuloActivo } from '../lib/modulos'
import { sucursalPublica } from '../lib/sucursales-operacion'
import { cantidadSala, decidirEnvioSala, resolverItemsSala } from '../lib/sala-precios'
// src/websocket/manager.ts
import { drizzle } from 'drizzle-orm/mysql2';
import { construirRosterParticipantes, normalizarNombreComensal, normalizarTelefonoCliente, resolverClienteParaPedido } from '../lib/clientes-identidad'
import { eq, desc, and, or, lt, isNull, sql } from 'drizzle-orm';
import { pool } from '../db';
import {
  pedido as PedidoTable,
  itemPedido as ItemPedidoTable,
  producto as ProductoTable,
  categoria as CategoriaTable,
  mesa as MesaTable,
  sala as SalaTable,
  restaurante as RestauranteTable,
  pedidoUnificado as PedidoUnificadoTable,
  itemPedidoUnificado as ItemPedidoUnificadoTable,
  ingrediente as IngredienteTable,
  notificacion as NotificacionTable,
  pagoSubtotal as PagoSubtotalTable,
  codigoDescuento as CodigoDescuentoTable,
  cliente as ClienteTable,
  sucursal as SucursalTable,
  zonaDelivery as ZonaDeliveryTable,
} from '../db/schema';
import { MesaSession, WebSocketMessage, ItemPedidoWS, AdminSession, AdminNotification, AdminNotificationType, CheckoutDeliveryData } from '../types/websocket';
import { asignarAliasAPedido } from '../services/cucuru';
import { atribuirPedidoMarketingBestEffort } from '../lib/marketing-atribucion';
import { salirDeColaPorPedido } from '../lib/motor-recompra';

// Definir tipo para estado de item
type ItemEstado = 'pending' | 'preparing' | 'delivered' | 'served' | 'cancelled';

// Cache para pedidos de sala recién creados (fallback polling cuando WS no llega)
export interface SalaOrderCacheEntry {
  token: string
  /** Local de la sala: un sitio de Páginas sólo puede leer los de su local. */
  restauranteId: number
  pedidoId: number
  tipoPedido: 'delivery' | 'takeaway'
  total: string
  items: any[]
  aliasDinamico?: string
  cvuDinamico?: string
  deliveryFee?: number
  zonaNombre?: string
  direccion?: string
  nombreCliente?: string
  telefono?: string
  whatsappDestino?: string | null
  transferenciaAliasDestino?: string | null
}

class WebSocketManager {
  private sessions: Map<number, MesaSession> = new Map();
  private adminSessions: Map<number, AdminSession> = new Map(); // restauranteId -> AdminSession
  // PWA de mozos: cada conexión queda aislada por restaurante y sucursal.
  // Nunca se reutiliza el canal ni el JWT de administración.
  private mozoSessions: Map<string, Set<any>> = new Map();
  private mesaToRestaurante: Map<number, number> = new Map(); // mesaId -> restauranteId
  public publicClients: Map<string, Set<any>> = new Map(); // key -> Set of ws (key = {tipo}-{pedidoId})
  public trackingClients: Map<string, Set<any>> = new Map(); // key -> Set of ws (key = tracking-{restauranteId}-{telefono})
  private salaOrderCache: Map<string, SalaOrderCacheEntry> = new Map(); // token -> order info
  private db = drizzle(pool);
  private salaItemIdCounter = 1;

  // ==================== ADMIN METHODS ====================

  // Registrar conexión de admin
  addAdminConnection(restauranteId: number, ws: any) {
    let session = this.adminSessions.get(restauranteId);

    if (!session) {
      session = {
        restauranteId,
        connections: new Set()
      };
      this.adminSessions.set(restauranteId, session);
    }

    session.connections.add(ws);
    console.log(`🔑 Admin conectado - Restaurante: ${restauranteId}, Total conexiones: ${session.connections.size}`);

    return session;
  }

  // Remover conexión de admin
  removeAdminConnection(restauranteId: number, ws: any) {
    const session = this.adminSessions.get(restauranteId);
    if (!session) return;

    session.connections.delete(ws);
    console.log(`🔓 Admin desconectado - Restaurante: ${restauranteId}, Total conexiones: ${session.connections.size}`);

    if (session.connections.size === 0) {
      this.adminSessions.delete(restauranteId);
    }
  }

  addMozoConnection(restauranteId: number, sucursalId: number | null, ws: any) {
    // Los mozos sin sucursal operan sobre todo el restaurante: se registran bajo `*`.
    const key = `${restauranteId}:${sucursalId ?? '*'}`
    const connections = this.mozoSessions.get(key) ?? new Set<any>()
    connections.add(ws)
    this.mozoSessions.set(key, connections)
  }

  removeMozoConnection(restauranteId: number, sucursalId: number | null, ws: any) {
    const key = `${restauranteId}:${sucursalId ?? '*'}`
    const connections = this.mozoSessions.get(key)
    if (!connections) return
    connections.delete(ws)
    if (connections.size === 0) this.mozoSessions.delete(key)
  }

  broadcastMozoOrderEvent(restauranteId: number, sucursalId: number | null | undefined, payload: any) {
    // Evento de sucursal: a los mozos de esa sucursal + a los que operan sobre todo
    // el restaurante (clave `*`). Evento sin sucursal: solo a los de `*`.
    const keys = sucursalId == null
      ? [`${restauranteId}:*`]
      : [`${restauranteId}:${sucursalId}`, `${restauranteId}:*`]
    const message = JSON.stringify({ type: 'MOZO_PEDIDO_EVENT', payload })
    for (const key of keys) {
      const connections = this.mozoSessions.get(key)
      if (!connections) continue
      connections.forEach((client) => {
        if (client.readyState === 1) {
          try { client.send(message) } catch (error) { console.error('Error enviando MOZO_PEDIDO_EVENT:', error) }
        }
      })
    }
  }

  // Enviar notificación a todos los admins de un restaurante y guardar en BD
  async notifyAdmins(restauranteId: number, notification: AdminNotification) {
    // Guardar notificación en la base de datos
    try {
      await this.db.insert(NotificacionTable).values({
        id: notification.id,
        restauranteId,
        tipo: notification.tipo as 'NUEVO_PEDIDO' | 'NUEVO_PEDIDO_PENDIENTE_PAGO' | 'PEDIDO_CONFIRMADO' | 'PEDIDO_CERRADO' | 'LLAMADA_MOZO' | 'PAGO_RECIBIDO' | 'PRODUCTO_AGREGADO',
        mesaId: notification.mesaId === 0 ? null : notification.mesaId,
        mesaNombre: notification.mesaNombre,
        pedidoId: notification.pedidoId,
        mensaje: notification.mensaje,
        detalles: notification.detalles,
        leida: false
      });
      console.log(`💾 Notificación guardada en BD: ${notification.id}`);
    } catch (error) {
      console.error('Error guardando notificación en BD:', error);
    }

    // Enviar a admins conectados
    const session = this.adminSessions.get(restauranteId);
    if (!session || session.connections.size === 0) return;

    const message = JSON.stringify({
      type: 'ADMIN_NOTIFICACION',
      payload: notification
    });

    console.log(`🔔 Enviando notificación a ${session.connections.size} admin(s): ${notification.tipo} - ${notification.mensaje}`);

    session.connections.forEach((client) => {
      if (client.readyState === 1) { // OPEN
        try {
          client.send(message);
        } catch (error) {
          console.error('Error enviando notificación a admin:', error);
        }
      }
    });
  }

  // Notificar actualización genérica (para delivery/takeaway)
  broadcastAdminUpdate(
    restauranteId: number,
    updateType: string,
    meta?: { sucursalId?: number | null },
  ) {
    const session = this.adminSessions.get(restauranteId);
    if (!session || session.connections.size === 0) return;

    const payload: { updateType: string; sucursalId?: number | null } = { updateType };
    if (meta !== undefined) {
      payload.sucursalId = meta.sucursalId ?? null;
    }

    const message = JSON.stringify({
      type: 'ADMIN_UPDATE',
      payload,
    });

    session.connections.forEach((client) => {
      if (client.readyState === 1) {
        try {
          client.send(message);
        } catch (error) {
          console.error(`Error enviando ADMIN_UPDATE (${updateType}) a admin:`, error);
        }
      }
    });
  }

  // Enviar evento de pedido (incremental para el dashboard admin)
  broadcastAdminOrderEvent(
    restauranteId: number,
    payload: {
      event: 'upsert' | 'remove';
      reason: string;
      tipo: 'delivery' | 'takeaway' | 'mesa';
      pedidoId: number;
      sucursalId?: number | null;
      shouldPrint?: boolean;
      /** Alta o edición hecha desde la app de mozos (sin impresora propia). */
      origenMozo?: boolean;
      pedido?: any;
    }
  ) {
    const session = this.adminSessions.get(restauranteId);
    if (!session || session.connections.size === 0) return;

    const message = JSON.stringify({
      type: 'ADMIN_ORDER_EVENT',
      payload
    });

    session.connections.forEach((client) => {
      if (client.readyState === 1) {
        try {
          client.send(message);
        } catch (error) {
          console.error(`Error enviando ADMIN_ORDER_EVENT a admin:`, error);
        }
      }
    });
  }

  // Obtener notificaciones del restaurante desde la BD
  async getNotificacionesRestaurante(restauranteId: number) {
    const notificaciones = await this.db
      .select()
      .from(NotificacionTable)
      .where(eq(NotificacionTable.restauranteId, restauranteId))
      .orderBy(desc(NotificacionTable.timestamp))
      .limit(100);

    return notificaciones;
  }

  // Crear notificación helper
  private createNotification(
    tipo: AdminNotificationType,
    mesaId: number,
    mesaNombre: string,
    mensaje: string,
    detalles?: string,
    pedidoId?: number
  ): AdminNotification {
    return {
      id: `notif-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
      tipo,
      mesaId,
      mesaNombre,
      pedidoId,
      mensaje,
      detalles,
      timestamp: new Date().toISOString(),
      leida: false
    };
  }

  // Obtener estado de todas las mesas de un restaurante
  // TEMPORAL: No retornar pedidos de mesas - solo delivery/takeaway en Dashboard
  async getEstadoMesasRestaurante(restauranteId: number) {
    const mesas = await this.db.select()
      .from(MesaTable)
      .where(eq(MesaTable.restauranteId, restauranteId));

    const mesasSinPedidos = mesas.map((mesa) => {
      this.mesaToRestaurante.set(mesa.id, restauranteId);
      const session = this.sessions.get(mesa.id);
      const clientesConectados = session?.clientes.filter(
        c => !c.id.startsWith('admin-') && !c.nombre.includes('Admin')
      ) || [];

      return {
        id: mesa.id,
        nombre: mesa.nombre,
        qrToken: mesa.qrToken,
        pedido: null,
        items: [],
        clientesConectados,
        totalItems: 0,
        todosPagaron: false
      };
    });

    return mesasSinPedidos;
  }

  // Broadcast estado actualizado a admins
  async broadcastEstadoToAdmins(mesaId: number) {
    let restauranteId = this.mesaToRestaurante.get(mesaId);

    if (!restauranteId) {
      // Buscar en BD
      const mesa = await this.db.select()
        .from(MesaTable)
        .where(eq(MesaTable.id, mesaId))
        .limit(1);

      if (mesa[0]?.restauranteId) {
        restauranteId = mesa[0].restauranteId;
        this.mesaToRestaurante.set(mesaId, restauranteId);
      }
    }

    if (!restauranteId) return;

    const session = this.adminSessions.get(restauranteId);
    if (!session || session.connections.size === 0) return;

    const estadoMesas = await this.getEstadoMesasRestaurante(restauranteId);

    const message = JSON.stringify({
      type: 'ADMIN_ESTADO_MESAS',
      payload: { mesas: estadoMesas }
    });

    session.connections.forEach((client) => {
      if (client.readyState === 1) {
        try {
          client.send(message);
        } catch (error) {
          console.error('Error enviando estado a admin:', error);
        }
      }
    });
  }

  // ==================== MESA/CLIENT METHODS ====================

  // Agregar cliente a la sesión de la mesa
  async addClient(mesaId: number, pedidoId: number, ws: any, clienteId: string, nombre: string, telefono?: string) {
    const isSala = mesaId >= 1000000;
    let session = this.sessions.get(mesaId);

    if (!session) {
      session = {
        mesaId,
        pedidoId,
        clientes: [],
        connections: new Set(),
        isSala: isSala || undefined,
        items: isSala ? [] : undefined,
      };
      this.sessions.set(mesaId, session);
    }

    // Actualizar pedidoId si es diferente (nuevo pedido creado)
    session.pedidoId = pedidoId;

    session.connections.add(ws);

    // Agregar cliente si no existe (y no es admin)
    const isAdmin = clienteId.startsWith('admin-') || nombre.includes('Admin');
    if (!isAdmin) {
      const existing = session.clientes.find(c => c.id === clienteId);
      if (!existing) {
        session.clientes.push({
          id: clienteId,
          nombre,
          telefono: telefono?.trim() || undefined,
          socketId: clienteId
        });

        // Modo carrito: solo aplica a mesas legacy, no a sala
        if (!isSala) {
          await this.asignarNombrePedidoSiCarrito(mesaId, pedidoId, nombre);
        }

        // Solo actualizar estado de mesas para admins (sin notificación)
        this.broadcastEstadoToAdmins(mesaId);
      } else {
        if (telefono?.trim() && !existing.telefono) {
          existing.telefono = telefono.trim();
        }
        if (nombre && existing.nombre !== nombre) {
          existing.nombre = nombre;
        }
      }
    }

    return session;
  }

  // Asignar nombre al pedido si es modo carrito y aún no tiene nombre
  private async asignarNombrePedidoSiCarrito(mesaId: number, pedidoId: number, nombreCliente: string) {
    try {
      // Obtener la mesa para saber el restaurante
      const mesa = await this.db.select()
        .from(MesaTable)
        .where(eq(MesaTable.id, mesaId))
        .limit(1);

      if (!mesa[0]?.restauranteId) return;

      // Importamos restaurante table
      const { restaurante: RestauranteTable } = await import('../db/schema');

      // Verificar si el restaurante está en modo carrito
      const restaurante = await this.db.select({
        esCarrito: RestauranteTable.esCarrito
      })
        .from(RestauranteTable)
        .where(eq(RestauranteTable.id, mesa[0].restauranteId))
        .limit(1);

      if (!restaurante[0]?.esCarrito) return;

      // Verificar si el pedido ya tiene nombre asignado
      const pedido = await this.db.select({
        nombrePedido: PedidoTable.nombrePedido
      })
        .from(PedidoTable)
        .where(eq(PedidoTable.id, pedidoId))
        .limit(1);

      if (pedido[0]?.nombrePedido) return; // Ya tiene nombre

      // Asignar el nombre del primer cliente al pedido
      await this.db.update(PedidoTable)
        .set({ nombrePedido: nombreCliente })
        .where(eq(PedidoTable.id, pedidoId));

      console.log(`🛒 [Carrito] Pedido ${pedidoId} asignado a "${nombreCliente}"`);

      // Notificar a todos los clientes conectados sobre el nombre del pedido
      this.broadcast(mesaId, {
        type: 'NOMBRE_PEDIDO_ASIGNADO',
        payload: {
          nombrePedido: nombreCliente,
          pedidoId
        }
      } as any);

    } catch (error) {
      console.error('Error asignando nombre de pedido en modo carrito:', error);
    }
  }

  // Marcar pedido como listo para retirar (modo carrito)
  async marcarPedidoListo(pedidoId: number, mesaId: number) {
    try {
      console.log(`🛒 [Carrito] Pedido ${pedidoId} marcado como LISTO para retirar`);

      // Broadcast a todos los clientes conectados
      this.broadcast(mesaId, {
        type: 'PEDIDO_LISTO_PARA_RETIRAR',
        payload: {
          pedidoId
        }
      } as any);

      // También notificar a los admins
      this.broadcastEstadoToAdmins(mesaId);

    } catch (error) {
      console.error('Error marcando pedido como listo:', error);
    }
  }

  // Remover cliente
  removeClient(mesaId: number, clienteId: string | undefined, ws: any) {
    const session = this.sessions.get(mesaId);
    if (!session) return;

    session.connections.delete(ws);

    // Remover cliente de la lista si existe
    const isAdmin = clienteId?.startsWith('admin-');
    if (clienteId && !isAdmin) {
      const clienteExistia = session.clientes.some(c => c.id === clienteId);
      session.clientes = session.clientes.filter(c => c.id !== clienteId);

      // Si hay una confirmación grupal activa, actualizar
      if (clienteExistia && session.confirmacionGrupal?.activa) {
        this.actualizarConfirmacionPorDesconexion(mesaId, clienteId);
      }

      // Quien se fue no puede dejar tomada la edición del checkout grupal: nadie más podría
      // completar los datos de entrega.
      if (session.checkoutEditSemaphore?.clienteId === clienteId) {
        session.checkoutEditSemaphore = undefined;
        this.broadcast(mesaId, {
          type: 'CHECKOUT_DATOS_ACTUALIZADOS',
          payload: { checkoutData: session.checkoutDeliveryData, editandoPor: null },
        }, ws);
      }

      // Solo actualizar estado de mesas para admins (sin notificación)
      if (clienteExistia) {
        this.broadcastEstadoToAdmins(mesaId);
      }
    }

    // Si no quedan conexiones, limpiar la sesión
    if (session.connections.size === 0) {
      this.sessions.delete(mesaId);
    }
  }

  // Broadcast a todos los clientes de una mesa
  broadcast(mesaId: number, message: WebSocketMessage, excludeWs?: any) {
    const session = this.sessions.get(mesaId);
    if (!session) return;

    const messageStr = JSON.stringify(message);

    session.connections.forEach((client) => {
      if (client !== excludeWs && client.readyState === 1) { // 1 = OPEN
        try {
          client.send(messageStr);
        } catch (error) {
          console.error('Error sending message:', error);
        }
      }
    });
  }

  // Obtener estado inicial del pedido
  async getEstadoInicial(pedidoId: number, mesaId?: number) {
    if (mesaId && mesaId >= 1000000) {
      const session = this.sessions.get(mesaId);
      return {
        pedido: null,
        items: (session?.items || []).map(item => ({
          ...item,
          ingredientesExcluidos: item.ingredientesExcluidos || [],
          ingredientesExcluidosNombres: item.ingredientesExcluidosNombres || [],
          agregados: item.agregados || [],
          postConfirmacion: false,
          estado: item.estado || 'pending',
        }))
      };
    }

    const items = await this.db
      .select({
        id: ItemPedidoTable.id,
        productoId: ItemPedidoTable.productoId,
        clienteNombre: ItemPedidoTable.clienteNombre,
        cantidad: ItemPedidoTable.cantidad,
        precioUnitario: ItemPedidoTable.precioUnitario,
        nombreProducto: ProductoTable.nombre,
        imagenUrl: ProductoTable.imagenUrl,
        ingredientesExcluidos: ItemPedidoTable.ingredientesExcluidos,
        agregados: ItemPedidoTable.agregados,
        postConfirmacion: ItemPedidoTable.postConfirmacion,
        estado: ItemPedidoTable.estado,
        createdAt: ItemPedidoTable.createdAt,
      })
      .from(ItemPedidoTable)
      .leftJoin(ProductoTable, eq(ItemPedidoTable.productoId, ProductoTable.id))
      .where(eq(ItemPedidoTable.pedidoId, pedidoId))
      .orderBy(desc(ItemPedidoTable.createdAt));

    // Obtener nombres de ingredientes excluidos para cada item
    const itemsConIngredientes = await Promise.all(
      (items || []).map(async (item) => {
        let ingredientesExcluidosNombres: string[] = []

        // Helper para parsear JSON si viene como string
        const parseJsonField = (value: any): number[] | null => {
          if (!value) return null
          if (Array.isArray(value)) return value
          if (typeof value === 'string') {
            try {
              const parsed = JSON.parse(value)
              return Array.isArray(parsed) ? parsed : null
            } catch {
              return null
            }
          }
          return null
        }

        const ingredientesExcluidosParsed = parseJsonField(item.ingredientesExcluidos)

        if (ingredientesExcluidosParsed && ingredientesExcluidosParsed.length > 0) {
          const { inArray } = await import('drizzle-orm')
          const ingredientes = await this.db
            .select({
              id: IngredienteTable.id,
              nombre: IngredienteTable.nombre,
            })
            .from(IngredienteTable)
            .where(inArray(IngredienteTable.id, ingredientesExcluidosParsed))

          ingredientesExcluidosNombres = ingredientes.map(ing => ing.nombre)
        }

        return {
          ...item,
          ingredientesExcluidos: ingredientesExcluidosParsed || [],
          ingredientesExcluidosNombres,
          agregados: parseJsonField(item.agregados) || [],
          postConfirmacion: item.postConfirmacion || false,
          estado: item.estado || 'pending'
        }
      })
    )

    const pedidoInfo = await this.db
      .select()
      .from(PedidoTable)
      .where(eq(PedidoTable.id, pedidoId))
      .limit(1);

    return {
      pedido: pedidoInfo[0] || null,
      items: itemsConIngredientes || []
    };
  }

  // Agregar item al pedido. `ws` es quien lo agregó: en una sala, los errores van sólo a esa persona.
  async agregarItem(pedidoId: number, mesaId: number, item: ItemPedidoWS, ws?: any) {
    // Sala (pedido grupal): ítems en memoria. Precio, nombres y opciones salen de la carta del
    // local (`lib/sala-precios.ts`), nunca de lo que manda el navegador.
    if (mesaId >= 1000000) {
      const session = this.sessions.get(mesaId);
      if (!session) return null;
      const [sala] = await this.db.select({ restauranteId: SalaTable.restauranteId }).from(SalaTable)
        .where(eq(SalaTable.id, mesaId - 1000000)).limit(1);
      if (!sala?.restauranteId) return null;
      const avisar = (message: string) => {
        const error = JSON.stringify({ type: 'ERROR', payload: { message } });
        if (ws?.readyState === 1) ws.send(error);
        else this.broadcast(mesaId, { type: 'ERROR', payload: { message } });
      };
      const resuelto = await resolverItemsSala(this.db, sala.restauranteId, [item]);
      if (!resuelto.ok) {
        avisar(resuelto.error);
        return null;
      }
      const [linea] = resuelto.items;
      if (!session.items) session.items = [];

      const clienteTelefono = item.clienteTelefono
        || session.clientes.find(c => normalizarNombreComensal(c.nombre) === normalizarNombreComensal(item.clienteNombre))?.telefono
        || undefined;

      const newItem: ItemPedidoWS = {
        id: this.salaItemIdCounter++,
        productoId: linea.productoId,
        clienteNombre: item.clienteNombre,
        clienteTelefono,
        cantidad: linea.cantidad,
        precioUnitario: linea.precioUnitario,
        nombreProducto: linea.nombreProducto,
        imagenUrl: linea.imagenUrl,
        ingredientesExcluidos: linea.ingredientesExcluidos,
        ingredientesExcluidosNombres: linea.ingredientesExcluidosNombres,
        agregados: linea.agregados,
        nota: linea.nota,
        varianteId: linea.varianteId,
        varianteNombre: linea.varianteNombre,
        varianteSecundariaId: linea.varianteSecundariaId,
        varianteSecundariaNombre: linea.varianteSecundariaNombre,
        ...(linea.variantesExtra?.length ? { variantesExtra: linea.variantesExtra, variantesExtraIds: linea.variantesExtra.map((v) => v.id) } : {}),
        postConfirmacion: false,
        estado: 'pending',
      };

      session.items.push(newItem);

      this.broadcast(mesaId, {
        type: 'PEDIDO_ACTUALIZADO',
        payload: {
          items: session.items,
          pedido: null,
          nuevoItem: newItem,
        },
      });

      this.broadcastEstadoToAdmins(mesaId);
      return newItem;
    }

    const [origen] = await this.db.select({ restauranteId: MesaTable.restauranteId }).from(MesaTable).where(eq(MesaTable.id, mesaId)).limit(1);
    if (!origen?.restauranteId) return null;
    const [disponible] = await this.db.select({ id: ProductoTable.id }).from(ProductoTable).where(and(
      eq(ProductoTable.id, item.productoId), eq(ProductoTable.restauranteId, origen.restauranteId),
      isNull(ProductoTable.eventoSucursalId), eq(ProductoTable.activo, true), eq(ProductoTable.soloCanjePuntos, false),
    )).limit(1);
    if (!disponible) {
      this.broadcast(mesaId, { type: 'ERROR', payload: { message: 'El producto no está disponible en la tienda.' } });
      return null;
    }

    // Verificar estado del pedido para determinar si es post-confirmación
    const pedidoActual = await this.db
      .select({ estado: PedidoTable.estado })
      .from(PedidoTable)
      .where(eq(PedidoTable.id, pedidoId))
      .limit(1);

    const isPostConfirmacion = ['preparing', 'delivered', 'served'].includes(pedidoActual[0]?.estado || '');

    const legacySession = this.sessions.get(mesaId);
    const clienteTelefonoLegacy = item.clienteTelefono
      || legacySession?.clientes.find(c => c.nombre === item.clienteNombre)?.telefono
      || null;

    // Insertar en la BD
    const result = await this.db.insert(ItemPedidoTable).values({
      pedidoId,
      productoId: item.productoId,
      clienteNombre: item.clienteNombre,
      clienteTelefono: clienteTelefonoLegacy,
      cantidad: item.cantidad,
      precioUnitario: item.precioUnitario,
      ingredientesExcluidos: item.ingredientesExcluidos || null,
      agregados: item.agregados || null,
      postConfirmacion: isPostConfirmacion,
      estado: isPostConfirmacion ? 'preparing' : 'pending'
    });

    // Recalcular total del pedido
    await this.recalcularTotal(pedidoId);

    // Obtener el item completo con info del producto
    const itemCompleto = await this.db
      .select({
        id: ItemPedidoTable.id,
        productoId: ItemPedidoTable.productoId,
        clienteNombre: ItemPedidoTable.clienteNombre,
        cantidad: ItemPedidoTable.cantidad,
        precioUnitario: ItemPedidoTable.precioUnitario,
        nombreProducto: ProductoTable.nombre,
        imagenUrl: ProductoTable.imagenUrl,
        ingredientesExcluidos: ItemPedidoTable.ingredientesExcluidos,
        agregados: ItemPedidoTable.agregados,
        postConfirmacion: ItemPedidoTable.postConfirmacion,
        estado: ItemPedidoTable.estado,
        createdAt: ItemPedidoTable.createdAt,
      })
      .from(ItemPedidoTable)
      .leftJoin(ProductoTable, eq(ItemPedidoTable.productoId, ProductoTable.id))
      .where(eq(ItemPedidoTable.id, Number(result[0].insertId)))
      .limit(1);

    // Helper para parsear JSON si viene como string
    const parseJsonField = (value: any): number[] | null => {
      if (!value) return null
      if (Array.isArray(value)) return value
      if (typeof value === 'string') {
        try {
          const parsed = JSON.parse(value)
          return Array.isArray(parsed) ? parsed : null
        } catch {
          return null
        }
      }
      return null
    }

    // Obtener nombres de ingredientes excluidos
    let ingredientesExcluidosNombres: string[] = []
    const ingredientesExcluidosParsed = parseJsonField(itemCompleto[0].ingredientesExcluidos)

    if (ingredientesExcluidosParsed && ingredientesExcluidosParsed.length > 0) {
      const { inArray } = await import('drizzle-orm')
      const ingredientes = await this.db
        .select({
          id: IngredienteTable.id,
          nombre: IngredienteTable.nombre,
        })
        .from(IngredienteTable)
        .where(inArray(IngredienteTable.id, ingredientesExcluidosParsed))

      ingredientesExcluidosNombres = ingredientes.map(ing => ing.nombre)
    }

    const itemCompletoConNombres = {
      ...itemCompleto[0],
      ingredientesExcluidos: ingredientesExcluidosParsed || [],
      ingredientesExcluidosNombres,
      agregados: parseJsonField(itemCompleto[0].agregados) || [],
      postConfirmacion: itemCompleto[0].postConfirmacion || false,
      estado: itemCompleto[0].estado || 'pending'
    }

    // Broadcast a toda la mesa
    const estadoActual = await this.getEstadoInicial(pedidoId);
    this.broadcast(mesaId, {
      type: 'PEDIDO_ACTUALIZADO',
      payload: {
        items: estadoActual.items,
        pedido: estadoActual.pedido,
        nuevoItem: itemCompletoConNombres
      }
    });

    // Obtener info de la mesa para notificar admins
    const mesa = await this.db.select().from(MesaTable).where(eq(MesaTable.id, mesaId)).limit(1);

    // Si el pedido está confirmado (preparing o delivered), enviar notificación push
    if (estadoActual.pedido && ['preparing', 'delivered', 'served'].includes(estadoActual.pedido.estado || '')) {
      if (mesa[0]?.restauranteId) {
        const nombreProducto = itemCompletoConNombres.nombreProducto || 'Producto';
        const cantidad = itemCompletoConNombres.cantidad || 1;
        const clienteNombre = itemCompletoConNombres.clienteNombre || 'Cliente';

        this.notifyAdmins(mesa[0].restauranteId, this.createNotification(
          'PRODUCTO_AGREGADO',
          mesaId,
          mesa[0].nombre,
          `Nuevo producto agregado`,
          `${clienteNombre} agregó ${cantidad}x ${nombreProducto}`,
          pedidoId
        ));
      }
    }

    // SIEMPRE actualizar estado de mesas para admins (incluyendo pedidos pending)
    this.broadcastEstadoToAdmins(mesaId);

    return itemCompletoConNombres;
  }

  // Eliminar item del pedido
  async eliminarItem(itemId: number, pedidoId: number, mesaId: number) {
    if (mesaId >= 1000000) {
      const session = this.sessions.get(mesaId);
      if (!session) return;
      session.items = (session.items || []).filter(i => i.id !== itemId);
      this.broadcast(mesaId, {
        type: 'PEDIDO_ACTUALIZADO',
        payload: { items: session.items, pedido: null, itemEliminadoId: itemId },
      });
      this.broadcastEstadoToAdmins(mesaId);
      return;
    }

    await this.db
      .delete(ItemPedidoTable)
      .where(eq(ItemPedidoTable.id, itemId));

    await this.recalcularTotal(pedidoId);

    const estadoActual = await this.getEstadoInicial(pedidoId);
    this.broadcast(mesaId, {
      type: 'PEDIDO_ACTUALIZADO',
      payload: {
        items: estadoActual.items,
        pedido: estadoActual.pedido,
        itemEliminadoId: itemId
      }
    });

    // Notificar a admins
    this.broadcastEstadoToAdmins(mesaId);
  }

  // Actualizar cantidad de un item
  async actualizarCantidad(itemId: number, cantidad: number, pedidoId: number, mesaId: number) {
    if (cantidad <= 0) {
      await this.eliminarItem(itemId, pedidoId, mesaId);
      return;
    }

    if (mesaId >= 1000000) {
      const session = this.sessions.get(mesaId);
      if (!session) return;
      // La cantidad multiplica el precio: sólo enteros de 1 a 99.
      const valida = cantidadSala(cantidad);
      if (!valida) return;
      const itemIdx = (session.items || []).findIndex(i => i.id === itemId);
      if (itemIdx >= 0) session.items![itemIdx].cantidad = valida;
      this.broadcast(mesaId, {
        type: 'PEDIDO_ACTUALIZADO',
        payload: { items: session.items || [], pedido: null },
      });
      this.broadcastEstadoToAdmins(mesaId);
      return;
    }

    await this.db
      .update(ItemPedidoTable)
      .set({ cantidad })
      .where(eq(ItemPedidoTable.id, itemId));

    await this.recalcularTotal(pedidoId);

    const estadoActual = await this.getEstadoInicial(pedidoId);
    this.broadcast(mesaId, {
      type: 'PEDIDO_ACTUALIZADO',
      payload: {
        items: estadoActual.items,
        pedido: estadoActual.pedido
      }
    });

    // Notificar a admins
    this.broadcastEstadoToAdmins(mesaId);
  }

  // Actualizar estado de un item
  async actualizarEstadoItem(itemId: number, estado: string, pedidoId: number, mesaId: number) {
    if (mesaId) {
      if (!this.mesaToRestaurante.has(mesaId)) {
        const restauranteId = await this.getRestauranteIdFromMesa(mesaId);
        if (restauranteId) this.mesaToRestaurante.set(mesaId, restauranteId);
      }
    }

    await this.db
      .update(ItemPedidoTable)
      .set({ estado: estado as any })
      .where(eq(ItemPedidoTable.id, itemId));

    const estadoActual = await this.getEstadoInicial(pedidoId);
    this.broadcast(mesaId, {
      type: 'PEDIDO_ACTUALIZADO',
      payload: {
        items: estadoActual.items,
        pedido: estadoActual.pedido,
        itemActualizadoId: itemId
      }
    });

    // Notificar admin
    this.broadcastEstadoToAdmins(mesaId);
  }

  // Método auxiliar para obtener restauranteId
  private async getRestauranteIdFromMesa(mesaId: number): Promise<number | null> {
    const mesa = await this.db.select().from(MesaTable).where(eq(MesaTable.id, mesaId)).limit(1);
    return mesa[0]?.restauranteId || null;
  }

  // Recalcular el total del pedido
  private async recalcularTotal(pedidoId: number) {
    const items = await this.db
      .select()
      .from(ItemPedidoTable)
      .where(eq(ItemPedidoTable.pedidoId, pedidoId));

    const total = items.reduce((sum, item) => {
      return sum + (Number(item.precioUnitario) * (item.cantidad || 1));
    }, 0);

    await this.db
      .update(PedidoTable)
      .set({ total: total.toFixed(2) })
      .where(eq(PedidoTable.id, pedidoId));
  }

  // Confirmar pedido (cambiar estado a preparing)
  async confirmarPedido(pedidoId: number, mesaId: number) {
    console.log(`✅ [confirmarPedido] INICIO - pedidoId=${pedidoId}, mesaId=${mesaId}`);

    await this.db
      .update(PedidoTable)
      .set({ estado: 'preparing' })
      .where(eq(PedidoTable.id, pedidoId));

    // También actualizar el estado de todos los items pendientes a preparing
    await this.db
      .update(ItemPedidoTable)
      .set({ estado: 'preparing' })
      .where(and(
        eq(ItemPedidoTable.pedidoId, pedidoId),
        eq(ItemPedidoTable.estado, 'pending')
      ));

    const estadoActual = await this.getEstadoInicial(pedidoId);
    console.log(`✅ [confirmarPedido] Estado actual: total=${estadoActual.pedido?.total}, items=${estadoActual.items.length}`);

    // Enviar mensaje específico de confirmación
    this.broadcast(mesaId, {
      type: 'PEDIDO_CONFIRMADO',
      payload: {
        items: estadoActual.items,
        pedido: estadoActual.pedido
      }
    });

    // Notificar a admins
    const mesa = await this.db.select().from(MesaTable).where(eq(MesaTable.id, mesaId)).limit(1);
    if (mesa[0]?.restauranteId) {
      console.log(`✅ [confirmarPedido] Enviando notificación a restaurante ${mesa[0].restauranteId}`);
      this.notifyAdmins(mesa[0].restauranteId, this.createNotification(
        'PEDIDO_CONFIRMADO',
        mesaId,
        mesa[0].nombre,
        `Nuevo pedido confirmado`,
        `Total: $${estadoActual.pedido?.total || '0.00'} - ${estadoActual.items.length} productos`,
        pedidoId
      ));
      this.broadcastEstadoToAdmins(mesaId);
    }

    console.log(`✅ [confirmarPedido] FIN`);
  }

  // Cerrar pedido (cambiar estado a closed)
  async cerrarPedido(pedidoId: number, mesaId: number) {
    console.log(`🔒 [cerrarPedido] INICIO - pedidoId=${pedidoId}, mesaId=${mesaId}`);

    const estadoAntes = await this.getEstadoInicial(pedidoId);
    console.log(`🔒 [cerrarPedido] Estado antes: total=${estadoAntes.pedido?.total}`);

    await this.db
      .update(PedidoTable)
      .set({
        estado: 'closed',
        closedAt: new Date()
      })
      .where(eq(PedidoTable.id, pedidoId));

    const estadoActual = await this.getEstadoInicial(pedidoId);

    this.broadcast(mesaId, {
      type: 'PEDIDO_CERRADO',
      payload: {
        items: estadoActual.items,
        pedido: estadoActual.pedido
      }
    });

    // Notificar a admins
    const mesa = await this.db.select().from(MesaTable).where(eq(MesaTable.id, mesaId)).limit(1);
    if (mesa[0]?.restauranteId) {
      console.log(`🔒 [cerrarPedido] Enviando notificación a restaurante ${mesa[0].restauranteId}`);
      this.notifyAdmins(mesa[0].restauranteId, this.createNotification(
        'PEDIDO_CERRADO',
        mesaId,
        mesa[0].nombre,
        `Pedido cerrado`,
        `Total: $${estadoAntes.pedido?.total || '0.00'}`,
        pedidoId
      ));
      this.broadcastEstadoToAdmins(mesaId);
    }

    console.log(`🔒 [cerrarPedido] FIN`);
  }

  // Llamar al mozo (solo notificación)
  async llamarMozo(mesaId: number, clienteNombre: string) {
    // Notificar a admins
    const mesa = await this.db.select().from(MesaTable).where(eq(MesaTable.id, mesaId)).limit(1);
    if (mesa[0]?.restauranteId) {
      this.notifyAdmins(mesa[0].restauranteId, this.createNotification(
        'LLAMADA_MOZO',
        mesaId,
        mesa[0].nombre,
        `¡Llamada de mozo!`,
        `${clienteNombre} necesita asistencia`
      ));
    }

    return { success: true, message: 'Mozo notificado' };
  }

  // Pagar pedido
  async pagarPedido(pedidoId: number, mesaId: number, metodo: 'efectivo' | 'mercadopago', totalFromClient?: string) {
    console.log(`💳 [pagarPedido] pedidoId=${pedidoId}, mesaId=${mesaId}, metodo=${metodo}, totalFromClient=${totalFromClient}`);

    // Obtener el estado actual del pedido
    const estadoActual = await this.getEstadoInicial(pedidoId);

    // Obtener el total: primero del cliente, luego del pedido en BD
    let total = totalFromClient;
    let pedidoIdParaNotificacion = pedidoId; // ID del pedido para la notificación

    if (!total || total === '0.00' || total === '0') {
      total = estadoActual.pedido?.total || '0.00';
      console.log(`💳 [pagarPedido] Total from DB: ${total}`);
    }

    // Si aún es 0, buscar el último pedido cerrado de esta mesa
    // (esto pasa cuando el cliente se reconectó y tiene el pedidoId del nuevo pedido vacío)
    if (!total || total === '0.00' || total === '0') {
      const ultimosPedidos = await this.db
        .select()
        .from(PedidoTable)
        .where(eq(PedidoTable.mesaId, mesaId))
        .orderBy(desc(PedidoTable.createdAt))
        .limit(2); // Obtener los 2 últimos (el actual vacío y el anterior cerrado)

      // Buscar el pedido cerrado con total > 0
      const pedidoConTotal = ultimosPedidos.find(p =>
        parseFloat(p.total || '0') > 0
      );
      if (pedidoConTotal) {
        total = pedidoConTotal.total || '0.00';
        pedidoIdParaNotificacion = pedidoConTotal.id; // Usar el ID del pedido correcto
        console.log(`💳 [pagarPedido] Total from last closed order ${pedidoConTotal.id}: ${total}`);
      }
    }

    console.log(`💳 [pagarPedido] Final total: ${total}, pedidoId para notificación: ${pedidoIdParaNotificacion}`);

    // Broadcast a todos los clientes de la mesa para redirigir a factura
    this.broadcast(mesaId, {
      type: 'PEDIDO_PAGADO',
      payload: {
        items: estadoActual.items,
        pedido: estadoActual.pedido,
        metodo: metodo,
        total: total
      }
    });

    // Notificar a admins
    const mesa = await this.db.select().from(MesaTable).where(eq(MesaTable.id, mesaId)).limit(1);
    if (mesa[0]?.restauranteId) {
      this.notifyAdmins(mesa[0].restauranteId, this.createNotification(
        'PAGO_RECIBIDO',
        mesaId,
        mesa[0].nombre,
        `Pago ${metodo === 'efectivo' ? 'en efectivo' : 'con MercadoPago'}`,
        `Total: $${total}`,
        pedidoIdParaNotificacion // Usar el ID del pedido correcto
      ));
      this.broadcastEstadoToAdmins(mesaId);
    }

    return { success: true, message: 'Pago registrado' };
  }

  // ==================== CONFIRMACIÓN GRUPAL ====================

  // Iniciar proceso de confirmación grupal
  iniciarConfirmacion(mesaId: number, clienteId: string, clienteNombre: string) {
    const session = this.sessions.get(mesaId);
    if (!session) {
      console.error('❌ [iniciarConfirmacion] Sesión no encontrada para mesa:', mesaId);
      return null;
    }

    // Si ya hay una confirmación activa, no iniciar otra
    if (session.confirmacionGrupal?.activa) {
      console.log('⚠️ [iniciarConfirmacion] Ya hay una confirmación activa');
      return session.confirmacionGrupal;
    }

    // Crear estado de confirmación para cada cliente conectado
    const confirmaciones = session.clientes.map(c => ({
      clienteId: c.id,
      nombre: c.nombre,
      confirmado: c.id === clienteId // El que inicia ya confirma automáticamente
    }));

    session.confirmacionGrupal = {
      activa: true,
      iniciadaPor: clienteId,
      iniciadaPorNombre: clienteNombre,
      confirmaciones,
      timestamp: new Date().toISOString()
    };

    console.log(`🔔 [iniciarConfirmacion] ${clienteNombre} inició confirmación en mesa ${mesaId}`);
    console.log(`   Clientes: ${confirmaciones.map(c => `${c.nombre}(${c.confirmado ? '✓' : '○'})`).join(', ')}`);

    // Notificar a todos los clientes
    this.broadcast(mesaId, {
      type: 'CONFIRMACION_INICIADA',
      payload: {
        confirmacionGrupal: session.confirmacionGrupal
      }
    });

    // Verificar si solo hay un cliente (confirmar automáticamente)
    this.verificarConfirmacionCompleta(mesaId);

    return session.confirmacionGrupal;
  }

  // Usuario confirma su parte
  usuarioConfirma(mesaId: number, clienteId: string) {
    const session = this.sessions.get(mesaId);
    if (!session || !session.confirmacionGrupal?.activa) {
      console.error('❌ [usuarioConfirma] No hay confirmación activa');
      return null;
    }

    const confirmacion = session.confirmacionGrupal.confirmaciones.find(c => c.clienteId === clienteId);
    if (confirmacion) {
      confirmacion.confirmado = true;
      console.log(`✅ [usuarioConfirma] ${confirmacion.nombre} confirmó en mesa ${mesaId}`);
    }

    // Notificar actualización a todos
    this.broadcast(mesaId, {
      type: 'CONFIRMACION_ACTUALIZADA',
      payload: {
        confirmacionGrupal: session.confirmacionGrupal
      }
    });

    // Verificar si todos confirmaron
    this.verificarConfirmacionCompleta(mesaId);

    return session.confirmacionGrupal;
  }

  // Usuario cancela (cancela para todos)
  usuarioCancela(mesaId: number, clienteId: string, clienteNombre: string) {
    const session = this.sessions.get(mesaId);
    if (!session || !session.confirmacionGrupal?.activa) {
      console.error('❌ [usuarioCancela] No hay confirmación activa');
      return;
    }

    console.log(`❌ [usuarioCancela] ${clienteNombre} canceló la confirmación en mesa ${mesaId}`);

    // Limpiar estado de confirmación
    session.confirmacionGrupal = undefined;

    // Notificar a todos que se canceló
    this.broadcast(mesaId, {
      type: 'CONFIRMACION_CANCELADA',
      payload: {
        canceladoPor: clienteNombre
      }
    });
  }

  // ==================== CHECKOUT GRUPAL (SALA) ====================

  iniciarEdicionCheckout(mesaId: number, clienteId: string, clienteNombre: string) {
    const session = this.sessions.get(mesaId);
    if (!session) return;

    // Si ya hay alguien editando y no es este usuario, no permitir
    if (session.checkoutEditSemaphore && session.checkoutEditSemaphore.clienteId !== clienteId) {
      this.broadcast(mesaId, {
        type: 'CHECKOUT_EDITANDO',
        payload: {
          editandoPor: session.checkoutEditSemaphore,
          checkoutData: session.checkoutDeliveryData
        }
      });
      return;
    }

    session.checkoutEditSemaphore = { clienteId, clienteNombre };
    this.broadcast(mesaId, {
      type: 'CHECKOUT_EDITANDO',
      payload: {
        editandoPor: session.checkoutEditSemaphore,
        checkoutData: session.checkoutDeliveryData
      }
    });
  }

  modificarCheckout(mesaId: number, clienteId: string, updates: Partial<{
    tipoPedido: 'delivery' | 'takeaway';
    nombre: string;
    telefono: string;
    direccion: string;
    lat: number | null;
    lng: number | null;
    notas: string;
    deliveryFee: number;
    zonaNombre: string | null;
    itemsTotal: string;
    total: string;
    codigoDescuentoId: number | null;
    cuponEnvioGratis: boolean;
    montoDescuento: number;
    metodoPago: string | null;
    horarioProgramado: string;
    sucursalId: number | null;
    tipoDomicilio: 'casa' | 'departamento' | null;
    visitorId?: string;
    sesionUuid?: string;
    campaniaSlug?: string;
    recetaToken?: string;
    trackingClienteId?: string;
  }>) {
    const session = this.sessions.get(mesaId);
    if (!session) return;

    // Solo el que tiene el semáforo puede modificar
    if (!session.checkoutEditSemaphore || session.checkoutEditSemaphore.clienteId !== clienteId) {
      return;
    }

    if (!session.checkoutDeliveryData) {
      session.checkoutDeliveryData = {
        tipoPedido: 'delivery',
        nombre: '',
        telefono: '',
        direccion: '',
        lat: null,
        lng: null,
        notas: '',
        deliveryFee: 0,
        zonaNombre: null,
        itemsTotal: '0.00',
        total: '0.00'
      };
    }

    session.checkoutDeliveryData = { ...session.checkoutDeliveryData, ...updates };

    // No broadcast en cada keystroke - solo al aceptar
  }

  cancelarEdicionCheckout(mesaId: number, clienteId: string) {
    const session = this.sessions.get(mesaId);
    if (!session) return;

    if (session.checkoutEditSemaphore?.clienteId === clienteId) {
      session.checkoutEditSemaphore = undefined;
      this.broadcast(mesaId, {
        type: 'CHECKOUT_DATOS_ACTUALIZADOS',
        payload: {
          checkoutData: session.checkoutDeliveryData,
          editandoPor: null
        }
      });
    }
  }

  aceptarEdicionCheckout(mesaId: number, clienteId: string) {
    const session = this.sessions.get(mesaId);
    if (!session) return;

    if (session.checkoutEditSemaphore?.clienteId === clienteId) {
      session.checkoutEditSemaphore = undefined;
      this.broadcast(mesaId, {
        type: 'CHECKOUT_DATOS_ACTUALIZADOS',
        payload: {
          checkoutData: session.checkoutDeliveryData,
          editandoPor: null
        }
      });
    }
  }

  // Verificar si todos confirmaron
  private async verificarConfirmacionCompleta(mesaId: number) {
    const session = this.sessions.get(mesaId);
    if (!session || !session.confirmacionGrupal?.activa) return;

    const { confirmaciones } = session.confirmacionGrupal;
    const todosConfirmaron = confirmaciones.every(c => c.confirmado);

    console.log(`🔍 [verificarConfirmacion] Mesa ${mesaId}: ${confirmaciones.filter(c => c.confirmado).length}/${confirmaciones.length} confirmaron`);

    if (todosConfirmaron) {
      console.log(`🎉 [verificarConfirmacion] ¡Todos confirmaron!`);

      // Limpiar estado de confirmación
      session.confirmacionGrupal = undefined;

      // Sala (mesaId >= 1000000): crear pedido_delivery/takeaway y redirigir a pago
      if (mesaId >= 1000000) {
        await this.confirmarPedidoSala(session.pedidoId, mesaId, session);
      } else {
        await this.confirmarPedido(session.pedidoId, mesaId);
      }
    }
  }

  /**
   * Envío de un pedido de sala, con las reglas del alta individual (`POST /public/delivery/create`):
   * con zonas y coordenadas, la zona donde cae la dirección (y su sede, que tiene que estar activa);
   * con «mismo precio para todos» (`direccionSoloTexto`) o sin zonas, el envío fijo del local.
   */
  private async envioDeSala(
    restauranteId: number,
    restaurante: { direccionSoloTexto: boolean | null; deliveryFee: string | null; envioCobraCadeteria: boolean | null },
    checkoutData: { lat: number | null; lng: number | null },
  ): Promise<{ deliveryFee: number; zonaNombre: string | null; sucursalId?: number | null } | { error: string }> {
    const usaZonas = !restaurante.direccionSoloTexto && !restaurante.envioCobraCadeteria && checkoutData.lat != null && checkoutData.lng != null;
    const zonas = usaZonas
      ? await this.db.select().from(ZonaDeliveryTable).where(eq(ZonaDeliveryTable.restauranteId, restauranteId))
      : [];
    const envio = decidirEnvioSala(restaurante, zonas, checkoutData);
    if (envio.tipo === 'fuera') return { error: 'La dirección está fuera del área de delivery. Probá Take Away.' };
    if (envio.tipo === 'fijo') return { deliveryFee: envio.deliveryFee, zonaNombre: null };
    if (envio.sucursalId) {
      const [sede] = await this.db.select({ activo: SucursalTable.activo }).from(SucursalTable)
        .where(and(eq(SucursalTable.id, envio.sucursalId), sucursalPublica(restauranteId))).limit(1);
      if (!sede?.activo) return { error: 'El local de esta zona no está disponible en este momento.' };
    }
    return { deliveryFee: envio.deliveryFee, zonaNombre: envio.zonaNombre, sucursalId: envio.sucursalId };
  }

  // Confirmar pedido de sala: crear pedidoUnificado, asignar Cucuru, broadcast SALA_PEDIDO_CREADO
  async confirmarPedidoSala(pedidoId: number, mesaId: number, session: MesaSession) {
    const salaId = mesaId - 1000000;
    const checkoutData = session.checkoutDeliveryData;

    if (!checkoutData || !checkoutData.nombre?.trim() || !checkoutData.telefono?.trim()) {
      console.error('❌ [confirmarPedidoSala] Falta checkoutData o datos incompletos');
      this.broadcast(mesaId, {
        type: 'ERROR',
        payload: { message: 'Faltan datos de envío. Completa nombre, celular y dirección.' }
      });
      return;
    }

    if (checkoutData.tipoPedido === 'delivery' && !checkoutData.direccion?.trim()) {
      console.error('❌ [confirmarPedidoSala] Delivery sin dirección válida');
      this.broadcast(mesaId, {
        type: 'ERROR',
        payload: { message: 'Falta dirección de entrega válida.' }
      });
      return;
    }

    try {
      const enMemoria = session.items || [];
      if (enMemoria.length === 0) {
        this.broadcast(mesaId, { type: 'ERROR', payload: { message: 'El pedido está vacío.' } });
        return;
      }

      const sala = await this.db.select().from(SalaTable).where(eq(SalaTable.id, salaId)).limit(1);
      if (!sala[0]) {
        this.broadcast(mesaId, { type: 'ERROR', payload: { message: 'Sala no encontrada.' } });
        return;
      }

      // Precios, opciones y disponibilidad se vuelven a resolver contra la carta actual: lo que
      // está en memoria pudo quedar viejo (o venir de un cliente que mandó otro precio).
      const resueltos = await resolverItemsSala(this.db, sala[0].restauranteId!, enMemoria);
      if (!resueltos.ok) {
        this.broadcast(mesaId, { type: 'ERROR', payload: { message: resueltos.error } });
        return;
      }
      const items = enMemoria.map((i, indice) => {
        const r = resueltos.items[indice];
        const clienteTelefono = i.clienteTelefono
          || session.clientes.find(c => c.nombre === i.clienteNombre)?.telefono
          || (i.clienteNombre === checkoutData.nombre ? checkoutData.telefono : null);
        return {
          productoId: r.productoId,
          clienteNombre: i.clienteNombre,
          clienteTelefono: clienteTelefono || null,
          cantidad: r.cantidad,
          precioUnitario: r.precioUnitario,
          ingredientesExcluidos: r.ingredientesExcluidos.length ? r.ingredientesExcluidos : null,
          ingredientesExcluidosNombres: r.ingredientesExcluidosNombres,
          agregados: r.agregados.length ? r.agregados : null,
          nombreProducto: r.nombreProducto,
          varianteId: r.varianteId ?? null,
          varianteNombre: r.varianteNombre ?? null,
          varianteSecundariaId: r.varianteSecundariaId ?? null,
          varianteSecundariaNombre: r.varianteSecundariaNombre ?? null,
          variantesExtra: r.variantesExtra?.length ? r.variantesExtra : null,
          nota: r.nota,
        };
      });

      const restaurante = await this.db.select({
        id: RestauranteTable.id,
        username: RestauranteTable.username,
        cucuruApiKey: RestauranteTable.cucuruApiKey,
        cucuruCollectorId: RestauranteTable.cucuruCollectorId,
        cucuruConfigurado: RestauranteTable.cucuruConfigurado,
        direccionSoloTexto: RestauranteTable.direccionSoloTexto,
        envioCobraCadeteria: RestauranteTable.envioCobraCadeteria,
        deliveryFee: RestauranteTable.deliveryFee,
        deliveryEnabled: RestauranteTable.deliveryEnabled,
        takeawayEnabled: RestauranteTable.takeawayEnabled,
      }).from(RestauranteTable).where(eq(RestauranteTable.id, sala[0].restauranteId!)).limit(1);

      if (!restaurante[0]) {
        this.broadcast(mesaId, { type: 'ERROR', payload: { message: 'Restaurante no encontrado.' } });
        return;
      }
      if (checkoutData.tipoPedido === 'delivery' && restaurante[0].deliveryEnabled === false) {
        this.broadcast(mesaId, { type: 'ERROR', payload: { message: 'El delivery no está disponible en este momento.' } });
        return;
      }
      if (checkoutData.tipoPedido === 'takeaway' && restaurante[0].takeawayEnabled === false) {
        this.broadcast(mesaId, { type: 'ERROR', payload: { message: 'El retiro en el local no está disponible en este momento.' } });
        return;
      }

      if (checkoutData.tipoPedido === 'delivery' && !restaurante[0].direccionSoloTexto && !restaurante[0].envioCobraCadeteria && (checkoutData.lat == null || checkoutData.lng == null)) {
        this.broadcast(mesaId, {
          type: 'ERROR',
          payload: { message: 'Falta dirección de entrega válida.' }
        });
        return;
      }

      // El envío lo decide el servidor, como el alta individual: con zonas, el precio y la sede de
      // la zona donde cae la dirección (fuera de toda zona no se toma); con dirección escrita o sin
      // zonas, el envío fijo del local. Lo que mandó el navegador no cuenta.
      if (checkoutData.tipoPedido === 'delivery') {
        const envio = await this.envioDeSala(sala[0].restauranteId!, restaurante[0], checkoutData);
        if ('error' in envio) {
          this.broadcast(mesaId, { type: 'ERROR', payload: { message: envio.error } });
          return;
        }
        checkoutData.deliveryFee = envio.deliveryFee;
        checkoutData.zonaNombre = envio.zonaNombre;
        checkoutData.sucursalId = envio.sucursalId ?? null;
      } else {
        checkoutData.deliveryFee = 0;
        checkoutData.zonaNombre = null;
      }

      // El checkout grupal escribe directamente: comparte la misma barrera que
      // la tienda HTTP para que una sede interna jamás reciba pedidos web.
      if (checkoutData.sucursalId != null) {
        const [sede] = await this.db.select({ id: SucursalTable.id }).from(SucursalTable)
          .where(and(eq(SucursalTable.id, checkoutData.sucursalId), sucursalPublica(sala[0].restauranteId!))).limit(1);
        if (!sede) {
          this.broadcast(mesaId, { type: 'ERROR', payload: { message: 'El local elegido no está disponible para pedidos web.' } });
          return;
        }
      }

      // Sala confirma un checkout real (delivery/takeaway), por lo que también
      // consolida el cliente igual que los endpoints públicos. El token de
      // receta nunca decide quién es: la identidad sale de estos datos.
      const perfilCliente = await this.db.transaction((tx) => resolverClienteParaPedido(tx, {
        restauranteId: sala[0].restauranteId!, nombre: checkoutData.nombre, telefono: checkoutData.telefono,
      }));
      const clienteId = perfilCliente?.id ?? null;
      // Igual que el alta individual: un pedido nuevo retira al comprador de la
      // cola de recompra.
      if (clienteId) salirDeColaPorPedido(this.db, sala[0].restauranteId!, clienteId).catch(() => {});

      // Cada comensal del grupo se persiste como cliente individual, igual que
      // una compra de MenuDelivery. Participan del pedido quienes tienen ítems
      // (por nombre) y el receptor; los conectados de la sala sólo prestan el
      // celular que le falte a algún ítem, salvo que ese ítem los nombre.
      const nombresConItems = new Set(
        items.map(item => normalizarNombreComensal(item.clienteNombre)).filter(Boolean),
      );
      const { participantes, porNombre: participantePorNombre } = construirRosterParticipantes([
        ...items.map(item => ({ nombre: item.clienteNombre, telefono: item.clienteTelefono })),
        { nombre: checkoutData.nombre, telefono: checkoutData.telefono },
        ...(session.clientes || []).map(conectado => ({
          nombre: conectado.nombre,
          telefono: conectado.telefono,
          delPedido: nombresConItems.has(normalizarNombreComensal(conectado.nombre)),
        })),
      ]);

      const participantClientIds = new Map<string, number>();
      const telefonoReceptor = normalizarTelefonoCliente(checkoutData.telefono);
      if (clienteId && telefonoReceptor) participantClientIds.set(telefonoReceptor, clienteId);

      for (const [telefono, participante] of participantes) {
        if (participantClientIds.has(telefono)) continue;
        try {
          const perfil = await this.db.transaction((tx) => resolverClienteParaPedido(tx, {
            restauranteId: sala[0].restauranteId!,
            nombre: participante.nombre,
            telefono: participante.telefono,
          }));
          if (perfil?.id) {
            participantClientIds.set(telefono, perfil.id);
            salirDeColaPorPedido(this.db, sala[0].restauranteId!, perfil.id).catch(() => {});
          }
        } catch (error) {
          // Un participante que no se puede resolver no debe tumbar el pedido
          // completo del grupo (mismo criterio que el delivery individual).
          console.error('❌ [confirmarPedidoSala] Error resolviendo participante:', participante.nombre, error);
        }
      }

      // `checkoutData.total` es una instantánea visual y puede quedar vieja si el grupo
      // modifica el carrito. Además ya incluía el cupón del frontend, por lo que usarla
      // aquí hacía posible descontar dos veces. El total final parte de los ítems vigentes.
      const subtotalItems = items.reduce(
        (sum, item) => sum + parseFloat(item.precioUnitario || '0') * item.cantidad,
        0,
      );
      let total = subtotalItems + (checkoutData.tipoPedido === 'delivery' ? checkoutData.deliveryFee : 0);
      let cuentaCucuru: { alias: string; accountNumber: string } | null = null;
      let montoDescuento = 0;
      let codigoDescuentoIdFinal: number | null = null;

      if (checkoutData.codigoDescuentoId) {
        const [cupon] = await this.db.select().from(CodigoDescuentoTable).where(eq(CodigoDescuentoTable.id, checkoutData.codigoDescuentoId)).limit(1);
        if (cupon && cupon.restauranteId === sala[0].restauranteId) {
          const esSistema = /^(CRECE-|GROWTH-|VOLVE)/.test(cupon.codigo);
          if (!esSistema && !await tieneModuloActivo(this.db, sala[0].restauranteId!, MODULE_KEYS.CODIGOS_DESCUENTO)) {
            this.broadcast(mesaId, { type: 'ERROR', payload: { message: 'Este local no tiene habilitados los códigos de descuento.' } });
            return;
          }
          const ahora = new Date();
          if (!cupon.activo || (cupon.fechaInicio && cupon.fechaInicio > ahora) || (cupon.fechaFin && cupon.fechaFin < ahora)) {
            this.broadcast(mesaId, { type: 'ERROR', payload: { message: 'El código de descuento no está vigente.' } });
            return;
          }
          // El envío ya lo calculó el servidor más arriba (`envioDeSala`).
          const beneficio = calcularBeneficioCupon(cupon, {
            total, tipoPedido: checkoutData.tipoPedido, costoEnvio: checkoutData.deliveryFee,
          });
          if (beneficio.error) {
            this.broadcast(mesaId, { type: 'ERROR', payload: { message: beneficio.error } });
            return;
          }
          montoDescuento = beneficio.montoDescuento!;
          const updateResult = await this.db.update(CodigoDescuentoTable)
            .set({ usosActuales: sql`${CodigoDescuentoTable.usosActuales} + 1` })
            .where(
              and(
                eq(CodigoDescuentoTable.id, checkoutData.codigoDescuentoId),
                eq(CodigoDescuentoTable.activo, true),
                or(
                  isNull(CodigoDescuentoTable.limiteUsos),
                  lt(CodigoDescuentoTable.usosActuales, CodigoDescuentoTable.limiteUsos)
                )
              )
            );
          if (updateResult[0].affectedRows === 0) {
            this.broadcast(mesaId, { type: 'ERROR', payload: { message: 'El cupón ya no es válido o alcanzó su límite de usos.' } });
            return;
          }
          total = Math.max(0, total - montoDescuento);
          codigoDescuentoIdFinal = checkoutData.codigoDescuentoId;
        } else {
          this.broadcast(mesaId, { type: 'ERROR', payload: { message: 'Código de descuento inválido.' } });
          return;
        }
      }

      // Crear pedidoUnificado (reemplaza PedidoDeliveryTable / PedidoTakeawayTable)
      const nuevoPedido = await this.db.insert(PedidoUnificadoTable).values({
        restauranteId: sala[0].restauranteId!,
        clienteId,
        tipo: checkoutData.tipoPedido,
        nombreCliente: checkoutData.nombre,
        telefono: checkoutData.telefono,
        notas: checkoutData.notas || null,
        metodoPago: checkoutData.metodoPago || 'transferencia',
        estado: 'pending',
        total: total.toFixed(2),
        deliveryFee: checkoutData.tipoPedido === 'delivery' ? checkoutData.deliveryFee.toFixed(2) : '0.00',
        direccion: checkoutData.tipoPedido === 'delivery' ? checkoutData.direccion : null,
        latitud: checkoutData.tipoPedido === 'delivery' && checkoutData.lat != null ? String(checkoutData.lat) : null,
        longitud: checkoutData.tipoPedido === 'delivery' && checkoutData.lng != null ? String(checkoutData.lng) : null,
        codigoDescuentoId: codigoDescuentoIdFinal,
        montoDescuento: montoDescuento.toFixed(2),
        sucursalId: checkoutData.sucursalId ?? undefined,
        horarioProgramado: checkoutData.horarioProgramado || undefined,
        pagado: false,
        grupal: true,
      });

      const pedidoUnificadoId = Number(nuevoPedido[0].insertId);

      await atribuirPedidoMarketingBestEffort(this.db, {
        restauranteId: sala[0].restauranteId!,
        pedidoUnificadoId,
        clienteId,
        visitorId: checkoutData.visitorId,
        sesionUuid: checkoutData.sesionUuid,
        campaniaSlug: checkoutData.campaniaSlug,
        recetaToken: checkoutData.recetaToken,
      });

      for (const item of items) {
        // El ítem se atribuye por su celular; si no lo trajo, se busca su
        // participante por nombre normalizado y, si tampoco, por el receptor.
        const telefonoItem = normalizarTelefonoCliente(item.clienteTelefono)
          || participantePorNombre.get(
            normalizarNombreComensal(item.clienteNombre) || normalizarNombreComensal(checkoutData.nombre),
          )
          || null;
        const itemClienteId = telefonoItem ? participantClientIds.get(telefonoItem) ?? null : null;
        // Guardar el celular resuelto (aunque venga del registro de conectados)
        // permite que el historial de Clientes atribuya el ítem del grupo.
        const itemTelefonoVisible = (telefonoItem ? participantes.get(telefonoItem)?.telefono : null)
          || item.clienteTelefono?.trim()
          || null;

        await this.db.insert(ItemPedidoUnificadoTable).values({
          pedidoId: pedidoUnificadoId,
          productoId: item.productoId,
          varianteId: item.varianteId,
          varianteNombre: item.varianteNombre,
          varianteSecundariaId: item.varianteSecundariaId,
          varianteSecundariaNombre: item.varianteSecundariaNombre,
          variantesExtra: item.variantesExtra,
          cantidad: item.cantidad,
          precioUnitario: item.precioUnitario,
          ingredientesExcluidos: item.ingredientesExcluidos,
          agregados: item.agregados,
          nota: item.nota,
          esCanjePuntos: false,
          clienteNombre: item.clienteNombre || null,
          clienteTelefono: itemTelefonoVisible,
          clienteId: itemClienteId ?? null,
        });
      }

      if (restaurante[0].cucuruConfigurado && restaurante[0].username) {
        cuentaCucuru = await asignarAliasAPedido({
          db: this.db,
          restaurante: restaurante[0],
          pedidoId: pedidoUnificadoId,
          slug: restaurante[0].username,
          tipoPedido: checkoutData.tipoPedido,
        });
      }

      const mesaNombreNotif = checkoutData.tipoPedido === 'delivery' ? 'Pedido Grupal (Delivery)' : 'Pedido Grupal (Take Away)';
      this.notifyAdmins(sala[0].restauranteId!, this.createNotification(
        'NUEVO_PEDIDO',
        0,
        mesaNombreNotif,
        `Nuevo pedido grupal`,
        `${checkoutData.nombre} - $${total.toFixed(2)}`,
        pedidoUnificadoId
      ));
      this.broadcastAdminUpdate(sala[0].restauranteId!, checkoutData.tipoPedido, {
        sucursalId: checkoutData.sucursalId ?? null,
      });

      let whatsappDestino: string | null = null;
      let transferenciaAliasDestino: string | null = null;
      if (checkoutData.sucursalId != null) {
        const [sucursalPedido] = await this.db.select({
          whatsappEnabled: SucursalTable.whatsappEnabled,
          whatsappNumber: SucursalTable.whatsappNumber,
          transferenciaAlias: SucursalTable.transferenciaAlias,
        }).from(SucursalTable).where(and(
          eq(SucursalTable.id, checkoutData.sucursalId),
          eq(SucursalTable.restauranteId, sala[0].restauranteId!),
          eq(SucursalTable.activo, true),
        )).limit(1);
        if (sucursalPedido?.whatsappEnabled && sucursalPedido.whatsappNumber) {
          whatsappDestino = sucursalPedido.whatsappNumber;
        }
        transferenciaAliasDestino = sucursalPedido?.transferenciaAlias?.trim() || null;
      }

      // Categoría por producto para agrupar el mensaje de WhatsApp del cliente al local.
      const categoriaPorProducto = new Map<number, string | null>();
      const productoIds = Array.from(new Set(items.map(i => i.productoId).filter((id): id is number => id != null)));
      if (productoIds.length > 0) {
        const { inArray } = await import('drizzle-orm');
        const cats = await this.db
          .select({ productoId: ProductoTable.id, categoria: CategoriaTable.nombre })
          .from(ProductoTable)
          .leftJoin(CategoriaTable, eq(ProductoTable.categoriaId, CategoriaTable.id))
          .where(inArray(ProductoTable.id, productoIds));
        for (const c of cats) categoriaPorProducto.set(c.productoId, c.categoria);
      }

      const itemsParaFront = items.map(i => ({
        productoId: i.productoId,
        categoria: categoriaPorProducto.get(i.productoId) ?? null,
        cantidad: i.cantidad,
        precio: i.precioUnitario,
        nombre: i.nombreProducto,
        nombreProducto: i.nombreProducto,
        clienteNombre: i.clienteNombre,
        ingredientesExcluidosNombres: i.ingredientesExcluidosNombres,
        agregados: i.agregados,
        varianteNombre: i.varianteNombre,
        varianteSecundariaNombre: i.varianteSecundariaNombre,
        variantesExtra: i.variantesExtra,
        nota: i.nota,
      }));

      const payload = {
        token: sala[0].token,
        restauranteId: sala[0].restauranteId!,
        pedidoId: pedidoUnificadoId,
        tipoPedido: checkoutData.tipoPedido,
        total: total.toFixed(2),
        items: itemsParaFront,
        aliasDinamico: cuentaCucuru?.alias ?? null,
        cvuDinamico: cuentaCucuru?.accountNumber ?? null,
        ...(checkoutData.tipoPedido === 'delivery' ? {
          deliveryFee: checkoutData.deliveryFee,
          zonaNombre: checkoutData.zonaNombre,
          direccion: checkoutData.direccion,
        } : {}),
        nombreCliente: checkoutData.nombre,
        telefono: checkoutData.telefono,
        montoDescuento: montoDescuento > 0 ? montoDescuento.toFixed(2) : undefined,
        metodoPago: checkoutData.metodoPago || 'transferencia',
        whatsappDestino,
        transferenciaAliasDestino,
      };

      this.salaOrderCache.set(sala[0].token, payload);
      this.broadcast(mesaId, { type: 'SALA_PEDIDO_CREADO', payload });

      console.log(`✅ [confirmarPedidoSala] pedidoUnificado #${pedidoUnificadoId} creado, token=${sala[0].token}`);
    } catch (error) {
      console.error('❌ [confirmarPedidoSala] Error:', error);
      this.broadcast(mesaId, {
        type: 'ERROR',
        payload: { message: 'Error al crear el pedido. Intenta de nuevo.' }
      });
    }
  }

  // Cuando un cliente se desconecta, actualizar la confirmación grupal
  actualizarConfirmacionPorDesconexion(mesaId: number, clienteId: string) {
    const session = this.sessions.get(mesaId);
    if (!session || !session.confirmacionGrupal?.activa) return;

    // Remover al cliente de las confirmaciones pendientes
    session.confirmacionGrupal.confirmaciones = session.confirmacionGrupal.confirmaciones.filter(
      c => c.clienteId !== clienteId
    );

    console.log(`👋 [actualizarConfirmacionPorDesconexion] Cliente ${clienteId} removido de confirmación`);

    // Si no quedan clientes, cancelar la confirmación
    if (session.confirmacionGrupal.confirmaciones.length === 0) {
      session.confirmacionGrupal = undefined;
      this.broadcast(mesaId, {
        type: 'CONFIRMACION_CANCELADA',
        payload: {
          canceladoPor: 'Sistema (sin clientes)'
        }
      });
      return;
    }

    // Notificar actualización
    this.broadcast(mesaId, {
      type: 'CONFIRMACION_ACTUALIZADA',
      payload: {
        confirmacionGrupal: session.confirmacionGrupal
      }
    });

    // Verificar si los restantes ya confirmaron
    this.verificarConfirmacionCompleta(mesaId);
  }

  // Notificar subtotales pagados (split payment)
  async notificarSubtotalesPagados(
    pedidoId: number,
    mesaId: number,
    clientesPagados: string[],
    todosSubtotales: Array<{
      clienteNombre: string
      monto: string
      estado: string
      metodo: string | null
    }>
  ) {
    console.log(`💳 [notificarSubtotalesPagados] pedidoId=${pedidoId}, mesaId=${mesaId}, clientes=${clientesPagados.join(', ')}`);

    // Broadcast a todos los clientes de la mesa
    this.broadcast(mesaId, {
      type: 'SUBTOTALES_ACTUALIZADOS',
      payload: {
        pedidoId,
        clientesPagados,
        todosSubtotales
      }
    });

    // Notificar a admins
    const mesa = await this.db.select().from(MesaTable).where(eq(MesaTable.id, mesaId)).limit(1);
    if (mesa[0]?.restauranteId) {
      // Calcular el total pagado
      const totalPagado = todosSubtotales
        .filter(s => s.estado === 'paid')
        .reduce((sum, s) => sum + parseFloat(s.monto), 0);

      const metodo = todosSubtotales.find(s =>
        clientesPagados.includes(s.clienteNombre) && s.estado === 'paid'
      )?.metodo || 'efectivo';

      this.notifyAdmins(mesa[0].restauranteId, this.createNotification(
        'PAGO_RECIBIDO',
        mesaId,
        mesa[0].nombre,
        `Pago parcial ${metodo === 'efectivo' ? 'en efectivo' : 'con MercadoPago'}`,
        `${clientesPagados.join(', ')} pagó su parte. Total pagado: $${totalPagado.toFixed(2)}`,
        pedidoId
      ));

      // También enviar actualización específica de subtotales a admins
      const session = this.adminSessions.get(mesa[0].restauranteId);
      if (session && session.connections.size > 0) {
        const message = JSON.stringify({
          type: 'ADMIN_SUBTOTALES_ACTUALIZADOS',
          payload: {
            pedidoId,
            mesaId,
            mesaNombre: mesa[0].nombre,
            clientesPagados,
            todosSubtotales
          }
        });

        session.connections.forEach((client) => {
          if (client.readyState === 1) {
            try {
              client.send(message);
            } catch (error) {
              console.error('Error enviando actualización de subtotales a admin:', error);
            }
          }
        });
      }

      this.broadcastEstadoToAdmins(mesaId);
    }

    return { success: true, message: 'Subtotales notificados' };
  }

  getSession(mesaId: number) {
    return this.sessions.get(mesaId);
  }

  getAdminSession(restauranteId: number) {
    return this.adminSessions.get(restauranteId);
  }

  // Verificar si todos los clientes de un pedido cerrado ya pagaron
  async verificarTodosPagaron(pedidoId: number): Promise<boolean> {
    try {
      // Obtener todos los items del pedido para calcular subtotales por cliente
      const items = await this.db
        .select({
          clienteNombre: ItemPedidoTable.clienteNombre,
          cantidad: ItemPedidoTable.cantidad,
          precioUnitario: ItemPedidoTable.precioUnitario,
        })
        .from(ItemPedidoTable)
        .where(eq(ItemPedidoTable.pedidoId, pedidoId)) as any;

      if (items.length === 0) {
        // Si no hay items, no hay nada que pagar, así que "todos pagaron"
        return true;
      }

      // Calcular subtotal por cliente
      const subtotalesPorCliente: Record<string, number> = {};
      for (const item of items) {
        // Para items de Mozo, usamos el ID único del item como clave
        // Para otros clientes, usamos el nombre del cliente
        let key = item.clienteNombre;
        if (key === 'Mozo') {
          // IMPORTANTE: Esta clave debe coincidir con la usada en crear-preferencia y pago-efectivo
          key = `Mozo:item:${item.id}`; // Nota: id del ItemPedido
        }

        if (!subtotalesPorCliente[key]) {
          subtotalesPorCliente[key] = 0;
        }
        subtotalesPorCliente[key] += parseFloat(item.precioUnitario) * (item.cantidad || 1);
      }

      // Obtener todos los pagos de subtotales pagados para este pedido
      const pagosSubtotales = await this.db
        .select()
        .from(PagoSubtotalTable)
        .where(and(
          eq(PagoSubtotalTable.pedidoId, pedidoId),
          eq(PagoSubtotalTable.estado, 'paid')
        ));

      // Calcular total pagado por cliente
      const pagadoPorCliente: Record<string, number> = {};
      for (const pago of pagosSubtotales) {
        if (!pagadoPorCliente[pago.clienteNombre]) {
          pagadoPorCliente[pago.clienteNombre] = 0;
        }
        pagadoPorCliente[pago.clienteNombre] += parseFloat(pago.monto);
      }

      // Verificar que cada cliente haya pagado al menos su subtotal (con margen de redondeo)
      for (const [clienteNombre, subtotal] of Object.entries(subtotalesPorCliente)) {
        const pagado = pagadoPorCliente[clienteNombre] || 0;
        // Permitir pequeña diferencia por redondeo (0.01)
        if (pagado < subtotal - 0.01) {
          return false; // Al menos un cliente no pagó completamente
        }
      }

      return true; // Todos pagaron
    } catch (error) {
      console.error('Error verificando si todos pagaron:', error);
      return false; // En caso de error, asumir que no todos pagaron
    }
  }

  notifyTrackingClients(restauranteId: number, telefono: string, pedidoId: number, tipo: string, nuevoEstado: string) {
    const key = `tracking-${restauranteId}-${telefono}`;
    const clients = this.trackingClients.get(key);
    if (clients && clients.size > 0) {
      const message = JSON.stringify({
        type: 'PEDIDO_ESTADO_ACTUALIZADO',
        payload: { pedidoId, tipo, estado: nuevoEstado }
      });
      clients.forEach(ws => {
        if (ws.readyState === 1) {
          try { ws.send(message); } catch (e) { console.error('Error enviando tracking update:', e); }
        }
      });
      console.log(`📱 Tracking update enviado a ${clients.size} cliente(s): ${key} -> ${nuevoEstado}`);
    }
  }

  notifyPublicClientEstado(tipo: string, pedidoId: number, nuevoEstado: string, trackingUrl?: string) {
    const key = `${tipo}-${pedidoId}`;
    const clients = this.publicClients.get(key);
    if (clients) {
      const message = JSON.stringify({
        type: 'PEDIDO_ESTADO_ACTUALIZADO',
        payload: { pedidoId, tipo, estado: nuevoEstado, trackingUrl }
      });
      clients.forEach(ws => {
        if (ws.readyState === 1) {
          try { ws.send(message); } catch (e) { console.error('Error enviando estado a public client:', e); }
        }
      });
      console.log(`🔌 Estado update enviado a ${clients.size} public client(s) para ${key} -> ${nuevoEstado}`);
    }
  }

  // Notificar a cliente público (Delivery/Takeaway) de que su pago se acreditó
  notifyPublicClientPayment(tipo: string, pedidoId: number) {
    const key = `${tipo}-${pedidoId}`;
    const clients = this.publicClients.get(key);
    if (clients) {
      clients.forEach(ws => {
        if (ws.readyState === 1) { // OPEN
          ws.send(JSON.stringify({ type: 'PAGO_ACREDITADO' }));
        }
      });
      console.log(`🔌 Notificando PAGO_ACREDITADO a ${clients.size} cliente(s) para ${key}`);
    }
  }

  // Obtener pedido de sala desde cache (fallback para polling cuando WS no llega)
  getSalaOrderFromCache(token: string): SalaOrderCacheEntry | null {
    return this.salaOrderCache.get(token) || null
  }
}

export const wsManager = new WebSocketManager();
