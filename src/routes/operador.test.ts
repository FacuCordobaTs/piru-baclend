import { afterAll, beforeEach, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import * as jwt from 'jsonwebtoken'

for (const k of ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET_NAME']) process.env[k] ||= 'prueba'
process.env.R2_PUBLIC_URL ||= 'https://r2.prueba'
const { createOperadorRoute } = await import('./operador')

const CLAVE = 'clave-de-operador-de-prueba-con-mas-de-32-caracteres'
const previa = process.env.OPERADOR_API_KEY
afterAll(() => {
  if (previa === undefined) delete process.env.OPERADOR_API_KEY
  else process.env.OPERADOR_API_KEY = previa
})

type Llamada = { path: string; method: string; auth: string; body: string }

function armar() {
  const llamadas: Llamada[] = []
  const log: string[] = []
  // Las rutas de Páginas falsas: devuelven lo que recibieron.
  const internas = new Hono().all('/api/sitios/*', async (c) => {
    const llamada = { path: c.req.path, method: c.req.method, auth: c.req.header('Authorization') ?? '', body: await c.req.text() }
    llamadas.push(llamada)
    if (c.req.path.endsWith('/borrador')) return c.json({ error: 'El borrador cambió', code: 'borrador_desactualizado' }, 409)
    return c.json({ ok: true, path: c.req.path })
  })
  const ruta = createOperadorRoute({
    buscarSitio: async (clave) => (clave === 'sinatra' || clave === '17' ? { id: 17, restauranteId: 58, slug: 'sinatra' } : null),
    internas,
    registrar: (m) => log.push(m),
  })
  const pedir = (path: string, init: RequestInit = {}, clave = CLAVE) =>
    ruta.request(path, { ...init, headers: { Authorization: `Bearer ${clave}`, ...(init.headers ?? {}) } })
  return { ruta, pedir, llamadas, log }
}

describe('canal de operador de Páginas', () => {
  beforeEach(() => {
    process.env.OPERADOR_API_KEY = CLAVE
  })

  test('sin clave configurada (o corta) el canal está apagado', async () => {
    const { pedir } = armar()
    delete process.env.OPERADOR_API_KEY
    expect((await pedir('/sitios/sinatra')).status).toBe(503)
    process.env.OPERADOR_API_KEY = 'corta'
    expect((await pedir('/sitios/sinatra', {}, 'corta')).status).toBe(503)
  })

  test('rechaza una clave ausente o incorrecta', async () => {
    const { ruta, pedir, llamadas } = armar()
    expect((await ruta.request('/sitios/sinatra')).status).toBe(401)
    expect((await pedir('/sitios/sinatra', {}, `${CLAVE}x`)).status).toBe(401)
    expect(llamadas).toHaveLength(0)
  })

  test('un sitio que no existe es 404 y no llama a nada', async () => {
    const { pedir, llamadas } = armar()
    expect((await pedir('/sitios/otro')).status).toBe(404)
    expect(llamadas).toHaveLength(0)
  })

  test('reenvía a la ruta del editor con una sesión del local que no sale del backend', async () => {
    const { pedir, llamadas } = armar()
    for (const clave of ['sinatra', '17']) {
      const res = await pedir(`/sitios/${clave}`)
      expect(res.status).toBe(200)
      expect(await res.text()).not.toContain('Bearer')
    }
    expect(llamadas.map((l) => `${l.method} ${l.path}`)).toEqual(['GET /api/sitios/17', 'GET /api/sitios/17'])
    const sesion = jwt.verify(llamadas[0].auth.replace('Bearer ', ''), process.env.JWT_SECRET || 'fallback-secret') as jwt.JwtPayload
    expect(sesion).toMatchObject({ id: 58, scope: 'restaurante', appSitios: true })
    expect(sesion.exp! - sesion.iat!).toBe(300)
  })

  test('el borrador viaja tal cual y la respuesta del editor vuelve con su estado (409 incluido)', async () => {
    const { pedir, llamadas, log } = armar()
    const cuerpo = JSON.stringify({ archivos: { 'page.tsx': 'x' }, borradorActualizadoAt: '2026-11-30T16:38:58.622Z' })
    const res = await pedir('/sitios/sinatra/borrador', { method: 'PUT', body: cuerpo, headers: { 'Content-Type': 'application/json' } })
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ code: 'borrador_desactualizado' })
    expect(llamadas[0]).toMatchObject({ method: 'PUT', path: '/api/sitios/17/borrador', body: cuerpo })
    expect(log).toEqual(['[operador] PUT sinatra/borrador → 409'])
  })

  test('publicar, volver a una versión y restaurarla quedan en el log; leer y compilar no', async () => {
    const { pedir, llamadas, log } = armar()
    await pedir('/sitios/sinatra/build', { method: 'POST' })
    await pedir('/sitios/sinatra/versiones')
    await pedir('/sitios/sinatra/guia.md')
    await pedir('/sitios/sinatra/publicar', { method: 'POST', body: '{}' })
    await pedir('/sitios/sinatra/versiones/107/publicar', { method: 'POST' })
    await pedir('/sitios/sinatra/versiones/107/restaurar', { method: 'POST' })
    expect(llamadas.map((l) => `${l.method} ${l.path}`)).toEqual([
      'POST /api/sitios/17/build',
      'GET /api/sitios/17/versiones',
      'GET /api/sitios/17/guia.md',
      'POST /api/sitios/17/publicar',
      'POST /api/sitios/17/versiones/107/publicar',
      'POST /api/sitios/17/versiones/107/restaurar',
    ])
    expect(log).toEqual([
      '[operador] POST sinatra/publicar → 200',
      '[operador] POST sinatra/versiones/107/publicar → 200',
      '[operador] POST sinatra/versiones/107/restaurar → 200',
    ])
  })

  test('sube un asset (multipart, binario intacto) y saca otro', async () => {
    const internasRecibidas: { path: string; method: string; tipo: string; bytes: number[] }[] = []
    const internas = new Hono().all('/api/sitios/*', async (c) => {
      const tipo = c.req.header('Content-Type') ?? ''
      let bytes: number[] = []
      if (tipo.startsWith('multipart/')) {
        const form = await c.req.formData()
        bytes = [...new Uint8Array(await (form.get('archivo') as File).arrayBuffer())]
        expect(form.get('path')).toBe('assets/logo.png')
      }
      internasRecibidas.push({ path: c.req.path, method: c.req.method, tipo, bytes })
      return c.json({ ok: true })
    })
    const log: string[] = []
    const ruta = createOperadorRoute({ buscarSitio: async () => ({ id: 17, restauranteId: 58, slug: 'sinatra' }), internas, registrar: (m) => log.push(m) })
    const form = new FormData()
    form.append('path', 'assets/logo.png')
    form.append('archivo', new Blob([new Uint8Array([0, 255, 137, 80])]), 'logo.png')
    const subida = await ruta.request('/sitios/sinatra/assets', { method: 'POST', body: form, headers: { Authorization: `Bearer ${CLAVE}` } })
    expect(subida.status).toBe(200)
    const borrado = await ruta.request('/sitios/sinatra/assets/9', { method: 'DELETE', headers: { Authorization: `Bearer ${CLAVE}` } })
    expect(borrado.status).toBe(200)
    expect(internasRecibidas.map((l) => [l.method, l.path])).toEqual([['POST', '/api/sitios/17/assets'], ['DELETE', '/api/sitios/17/assets/9']])
    expect(internasRecibidas[0].bytes).toEqual([0, 255, 137, 80])
    expect(log).toEqual(['[operador] POST sinatra/assets → 200', '[operador] DELETE sinatra/assets/9 → 200'])
  })
})
