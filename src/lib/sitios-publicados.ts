import { and, eq, isNotNull } from 'drizzle-orm'
import type { MySql2Database } from 'drizzle-orm/mysql2'
import { sitioTienda } from '../db/schema'
import { publicStoreOrigin, storeSlugFromHostname } from './public-store-origin'

/**
 * Qué subdominios son sitios de Páginas publicados (docs/PAGINAS_PROPIAS.md, sección 10.5).
 *
 * El código de un sitio de Páginas lo escribe un tercero, así que su origen
 * (`https://<slug>.piru.app`) recibe una lista cerrada: leer la tienda, resolver campañas, mandar
 * eventos, crear el carrito de handoff y lo que necesita el checkout encapsulado (`PiruCheckout`):
 * zona, geocodificación, saldo de puntos, cupones, alta de pedido, estado y Checkout Pro. También
 * el pedido en grupo que arma el runtime en la misma página (crear la sala, su WebSocket y el aviso
 * de pedido creado), siempre acotado a las salas del propio local (`restauranteDeOrigenPaginas`).
 * No se abre `/public/*` entero: Bricks, `sala/join`, historial (`mis-pedidos`) y `pedido-info`
 * siguen cerrados.
 *
 * El conjunto vive en memoria, se refresca cada 60 s y se invalida al publicar o deshabilitar en este
 * proceso. Si la consulta falla (por ejemplo, sin la migración), queda el último conjunto conocido y
 * las tiendas siguen como antes.
 */

/** slug → restauranteId de cada sitio publicado. */
let publicados = new Map<string, number>()

export function esSitioDePaginas(slug: string | null | undefined): boolean {
  return !!slug && publicados.has(slug)
}

/** El local dueño de un sitio publicado, o `null`. */
export function restauranteDeSitio(slug: string | null | undefined): number | null {
  return (slug && publicados.get(slug)) || null
}

/**
 * Si el `Origin` es un sitio de Páginas publicado, el local al que pertenece; si no, `null`. Sirve
 * para que un sitio sólo toque lo de su propio local (por ejemplo, sus salas de pedido en grupo).
 */
export function restauranteDeOrigenPaginas(origin: string | null | undefined): number | null {
  if (!origin || !publicStoreOrigin(origin)) return null
  try {
    return restauranteDeSitio(storeSlugFromHostname(new URL(origin).hostname))
  } catch {
    return null
  }
}

export function marcarPublicado(slug: string, restauranteId: number) {
  publicados.set(slug, restauranteId)
}

export function marcarDespublicado(slug: string) {
  publicados.delete(slug)
}

/** Sólo para tests. Sin local, el sitio queda asociado al local 0 (ninguno). */
export function fijarPublicados(sitios: Array<string | [string, number]>) {
  publicados = new Map(sitios.map((s) => (typeof s === 'string' ? [s, 0] : s)))
}

export async function refrescarPublicados(db: MySql2Database) {
  try {
    const filas = await db
      .select({ slug: sitioTienda.slug, restauranteId: sitioTienda.restauranteId })
      .from(sitioTienda)
      .where(and(eq(sitioTienda.estado, 'activo'), isNotNull(sitioTienda.versionPublicadaId)))
    publicados = new Map(filas.map((f) => [f.slug, f.restauranteId]))
  } catch {
    // Sin tabla o sin base: se conserva el último conjunto conocido.
  }
}

export function iniciarCacheSitios(getDb: () => MySql2Database) {
  void refrescarPublicados(getDb())
  return setInterval(() => void refrescarPublicados(getDb()), 60_000)
}

/** Token de una sala (pedido en grupo): `uuid-js` genera UUID v4. */
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'

/**
 * Caminos que puede llamar un sitio de Páginas. Se evalúa por path (también en el preflight, donde
 * el método es OPTIONS); con o sin el prefijo `/api`.
 */
export function paginasApiPath(path: string): boolean {
  const ruta = path.startsWith('/api/') ? path.slice(4) : path
  return (
    /^\/public\/restaurante\/id\/\d+$/.test(ruta) ||
    /^\/public\/restaurante\/[a-z0-9-]+$/i.test(ruta) ||
    /^\/public\/restaurante\/\d+\/(check-zona|geocodificar)$/.test(ruta) ||
    /^\/public\/restaurante\/\d+\/direcciones(\/elegir)?$/.test(ruta) ||
    /^\/public\/restaurante\/\d+\/cliente\/[^/]+$/.test(ruta) ||
    /^\/public\/pedido\/(delivery|takeaway)\/\d+\/status$/.test(ruta) ||
    /^\/public\/marketing\/campanas\/[^/]+\/[^/]+$/.test(ruta) ||
    /^\/public\/marketing\/recetas\/[^/]+\/[^/]+$/.test(ruta) ||
    ruta === '/public/marketing/events' ||
    ruta === '/public/carritos' ||
    /^\/public\/carritos\/[A-Za-z0-9_-]+$/.test(ruta) ||
    ruta === '/public/descuentos/validar' ||
    ruta === '/public/delivery/create' ||
    ruta === '/public/takeaway/create' ||
    ruta === '/mp/crear-preferencia-externo' ||
    // Pedido en grupo en la página: crear la sala, ver de quién es, su WebSocket y el pedido creado.
    // Los tokens de sala son UUID; así `/ws/admin`, `/ws/mozos` y el resto siguen cerrados.
    ruta === '/public/sala/create' ||
    new RegExp(`^/public/sala/${UUID}/(info|order-created)$`, 'i').test(ruta) ||
    new RegExp(`^/ws/${UUID}$`, 'i').test(ruta)
  )
}
