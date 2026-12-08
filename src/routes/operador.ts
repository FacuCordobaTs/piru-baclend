import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/mysql2'
import { Hono, type Context } from 'hono'
import { createMiddleware } from 'hono/factory'
import * as jwt from 'jsonwebtoken'
import { timingSafeEqual } from 'node:crypto'
import { pool } from '../db'
import { sitioTienda } from '../db/schema'
import { sitiosRoute } from './sitios'

/**
 * Canal de operador de Páginas (`/api/operador/*`): bajar, editar, compilar y publicar el sitio de
 * cualquier local desde la terminal, sin navegador (`scripts/operador-paginas.ts`). Ver
 * `docs/PAGINAS_PROPIAS.md` §14.1.
 *
 * Una API key fija (`OPERADOR_API_KEY`, mínimo 32 caracteres) reemplaza a la sesión del dueño.
 * Igual que el canal de prospección, no reimplementa nada: cada pedido llama en proceso a la ruta
 * de `/api/sitios` que usa el editor, con una sesión de 5 minutos del local que nunca sale del
 * backend. Así valen todas sus reglas: plan del local, validación del borrador, conflicto por
 * `borradorActualizadoAt`, build y publicación.
 *
 * A diferencia de prospección, toca locales con dueño: la clave vive sólo en el servidor y en la
 * máquina del operador, y cada acción que escribe queda en el log con `[operador]`.
 */

type SitioOperador = { id: number; restauranteId: number; slug: string }

type Dependencias = {
  /** Busca el sitio por slug (`sinatra`) o por id numérico. */
  buscarSitio: (clave: string) => Promise<SitioOperador | null>
  /** Las rutas existentes, montadas con el prefijo `/api` de producción. */
  internas: { request: (path: string, init?: RequestInit) => Response | Promise<Response> }
  registrar: (mensaje: string) => void
}

const claveOperador = () => process.env.OPERADOR_API_KEY ?? ''

const autenticar = createMiddleware(async (c, next) => {
  const esperada = claveOperador()
  if (esperada.length < 32) return c.json({ error: 'Canal de operador no configurado' }, 503)
  const recibida = Buffer.from(c.req.header('Authorization')?.replace(/^Bearer\s+/i, '') ?? '')
  const buscada = Buffer.from(esperada)
  if (recibida.length !== buscada.length || !timingSafeEqual(recibida, buscada)) return c.json({ error: 'No autorizado' }, 401)
  await next()
})

/** Sesión del local para las rutas de Páginas (`appSitios`). Vive 5 minutos y no se devuelve. */
const sesionSitios = (restauranteId: number) =>
  jwt.sign({ id: restauranteId, scope: 'restaurante', appSitios: true }, process.env.JWT_SECRET || 'fallback-secret', { expiresIn: '5m' })

async function buscarSitioDb(clave: string): Promise<SitioOperador | null> {
  const db = drizzle(pool)
  const columnas = { id: sitioTienda.id, restauranteId: sitioTienda.restauranteId, slug: sitioTienda.slug }
  const condicion = /^\d+$/.test(clave) ? eq(sitioTienda.id, Number(clave)) : eq(sitioTienda.slug, clave.toLowerCase())
  const [sitio] = await db.select(columnas).from(sitioTienda).where(condicion).limit(1)
  return sitio ?? null
}

export function createOperadorRoute(deps: Partial<Dependencias> = {}) {
  const buscarSitio = deps.buscarSitio ?? buscarSitioDb
  const internas = deps.internas ?? new Hono().route('/api/sitios', sitiosRoute)
  const registrar = deps.registrar ?? ((m: string) => console.log(m))

  /** Reenvía el pedido a `/api/sitios/:id<resto>` con la sesión del local y devuelve su respuesta tal cual. */
  async function reenviar(c: Context, resto: string, escribe: boolean) {
    const clave = c.req.param('sitio') ?? ''
    const sitio = await buscarSitio(clave)
    if (!sitio) return c.json({ error: 'Sitio no encontrado' }, 404)
    const metodo = c.req.method
    // Binario: los assets llegan como multipart (FormData) y tienen que pasar intactos.
    const cuerpo = metodo === 'GET' || metodo === 'HEAD' ? undefined : await c.req.arrayBuffer()
    const res = await internas.request(`/api/sitios/${sitio.id}${resto}`, {
      method: metodo,
      headers: {
        Authorization: `Bearer ${sesionSitios(sitio.restauranteId)}`,
        ...(cuerpo?.byteLength ? { 'Content-Type': c.req.header('Content-Type') ?? 'application/json' } : {}),
      },
      body: cuerpo?.byteLength ? cuerpo : undefined,
    })
    if (escribe) registrar(`[operador] ${metodo} ${sitio.slug}${resto || ''} → ${res.status}`)
    return new Response(res.body, {
      status: res.status,
      headers: { 'Content-Type': res.headers.get('Content-Type') ?? 'application/json', 'Cache-Control': 'no-store' },
    })
  }

  const vid = '/versiones/:vid{[0-9]+}'
  return new Hono()
    .use('*', autenticar)
    .get('/sitios/:sitio', (c) => reenviar(c, '', false))
    .put('/sitios/:sitio/borrador', (c) => reenviar(c, '/borrador', true))
    .post('/sitios/:sitio/build', (c) => reenviar(c, '/build', false))
    .post('/sitios/:sitio/publicar', (c) => reenviar(c, '/publicar', true))
    .get('/sitios/:sitio/versiones', (c) => reenviar(c, '/versiones', false))
    .post(`/sitios/:sitio${vid}/publicar`, (c) => reenviar(c, `/versiones/${c.req.param('vid')}/publicar`, true))
    .post(`/sitios/:sitio${vid}/restaurar`, (c) => reenviar(c, `/versiones/${c.req.param('vid')}/restaurar`, true))
    .get('/sitios/:sitio/guia.md', (c) => reenviar(c, `/guia.md${c.req.query('formato') === 'agentes' ? '?formato=agentes' : ''}`, false))
    // Assets (imágenes, fuentes, videos): subir uno (multipart con `archivo` y `path`) y sacar uno.
    .post('/sitios/:sitio/assets', (c) => reenviar(c, '/assets', true))
    .delete('/sitios/:sitio/assets/:aid{[0-9]+}', (c) => reenviar(c, `/assets/${c.req.param('aid')}`, true))
}

export const operadorRoute = createOperadorRoute()
