import { describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { chequearAst } from './sitios-ast'
import { armarCss, construirSitio } from './sitios-build'
import { validarBorrador, resolverRelativo, pathValido, importPermitido, PAQUETES_RUNTIME, PAQUETES_EMBEBIDOS, EXTENSIONES_CODIGO, TIPOS_ASSET } from './sitios-reglas'
import { slugDisponible, SLUGS_REGISTRADOS } from './sitios-slugs'
import { esSitioDePaginas, fijarPublicados, paginasApiPath, restauranteDeOrigenPaginas } from './sitios-publicados'
import { sitiosPuede, puedeSocketAdmin } from './sesiones-app'
import { CONTENIDO_INICIAL, PLANTILLA_INICIAL, SECCIONES_PLANTILLA, archivoFuentes, plantillaInicial } from './sitios-plantilla'
import { marcaPorDefecto, normalizarContenidoSitio, normalizarFuentesPropias, normalizarSecciones, seccionesIniciales } from './sitios-contenido'
import { REGLAS_EDITOR, generarGuia } from './sitios-guia'
import { PLANTILLA_POR_DEFECTO, PLANTILLAS_SITIO } from './sitios-plantillas'
import { urlRetornoPedido } from './marketing-enlaces'
import { normalizarMeta } from './sitios-meta'
import { armarProyectoHtml, esProyectoHtml } from './sitios-html'

describe('reglas del borrador', () => {
  test('acepta código y rechaza rutas, extensiones y tamaños inválidos', () => {
    expect(validarBorrador({ 'page.tsx': 'x', 'components/Hero.tsx': 'y', 'style.css': 'z' }).problemas).toEqual([])
    // Un proyecto en HTML: index.html, .js y .css.
    expect(validarBorrador({ 'index.html': '<body></body>', 'js/app.js': 'x', 'styles/a.css': 'y' }).problemas).toEqual([])
    for (const malo of [{ '../page.tsx': 'x' }, { '/page.tsx': 'x' }, { 'page.php': 'x' }, { 'assets/a.png': 'x' }, { 'assets/videos/seg.ts': 'x' }, { 'a//b.ts': 'x' }, { 'page.tsx': 3 }])
      expect(validarBorrador(malo).problemas.length).toBeGreaterThan(0)
    expect(validarBorrador({ 'page.tsx': 'x'.repeat(3_000_001) }).problemas[0].mensaje).toContain('3 MB')
    expect(validarBorrador([]).problemas.length).toBe(1)
  })

  test('los imports relativos no salen del sitio', () => {
    expect(resolverRelativo('components/a.tsx', '../style.css')).toBe('style.css')
    expect(resolverRelativo('page.tsx', '../../etc/passwd')).toBeNull()
    expect(pathValido('assets/logo.png')).toBe(true)
    expect(pathValido('assets/../x.png')).toBe(false)
    expect(importPermitido('lucide-react')).toBe(true)
    expect(importPermitido('lodash')).toBe(false)
  })

  test('la copia de las reglas del editor coincide con la del backend', () => {
    const editor = new URL('../../../sitios/src/lib/build-rules.ts', import.meta.url)
    if (!existsSync(editor)) return
    const texto = readFileSync(editor, 'utf8')
    for (const p of [...PAQUETES_RUNTIME, ...PAQUETES_EMBEBIDOS, ...EXTENSIONES_CODIGO, ...Object.keys(TIPOS_ASSET)])
      expect(texto).toContain(`'${p}'`)
  })

  test('la copia del modo HTML del editor es igual a la del backend', () => {
    const editor = new URL('../../../sitios/src/lib/sitioHtml.ts', import.meta.url)
    if (!existsSync(editor)) return
    const propio = readFileSync(new URL('./sitios-html.ts', import.meta.url), 'utf8')
    // Sólo cambia el comentario de arriba (dónde está la otra copia).
    const cuerpo = (t: string) => t.slice(t.indexOf('\nexport const ENTRADA_HTML ='))
    expect(cuerpo(readFileSync(editor, 'utf8'))).toBe(cuerpo(propio))
  })
})

describe('chequeo del AST', () => {
  const errores = (codigo: string, entrada = true) => chequearAst('page.tsx', codigo, { entrada }).map((e) => e.mensaje)

  test('rechaza lo que podría ejecutarse o saltear la CSP', () => {
    const casos = [
      'export default () => <script>alert(1)</script>',
      'export default () => <div dangerouslySetInnerHTML={{ __html: "x" }} />',
      'eval("1"); export default () => null',
      'new Function("x"); export default () => null',
      'Function("x")(); export default () => null',
      'console.log(import.meta.url); export default () => null',
      'process.env.X; export default () => null',
      'Bun.file("x"); export default () => null',
      'globalThis["ev" + "al"]; export default () => null',
      'import x from "./a" with { type: "macro" }; export default () => null',
      'import _ from "lodash"; export default () => null',
      'import fs from "node:fs"; export default () => null',
      'import x from "https://evil.com/x.js"; export default () => null',
      'export default async () => { await import("./x") }',
      'export * from "fs"; export default () => null',
    ]
    for (const codigo of casos) expect(errores(codigo).length).toBeGreaterThan(0)
  })

  test('acepta código normal y propiedades con nombres prohibidos', () => {
    expect(errores('import { useLocal } from "@piru/tienda"\nconst o = { process: 1, eval: 2 }\nexport default function P() { return <p>{o.process}{window.location.href}</p> }')).toEqual([])
  })

  test('page.tsx necesita export default', () => {
    expect(errores('export const P = 1')).toContain('`page.tsx` tiene que tener `export default` del componente de la página')
    expect(errores('export const P = 1', false)).toEqual([])
  })

  test('los errores de sintaxis dicen archivo y línea', () => {
    const [e] = chequearAst('components/a.tsx', 'const a = 1\nconst = 2')
    expect(e.archivo).toBe('components/a.tsx')
    expect(e.linea).toBe(2)
  })
})

describe('build', () => {
  test('compila la plantilla inicial con el runtime como externo y lucide adentro', async () => {
    const r = await construirSitio(PLANTILLA_INICIAL, [])
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const imports = new Set(r.js.match(/from"([^"]+)"/g))
    expect([...imports].every((i) => /react|motion\/react|@piru\/tienda/.test(i))).toBe(true)
    expect(r.js).not.toContain('lucide-react')
    // Catorce secciones, el detalle de producto y el pedido: un sitio entero sigue debajo de 70 KB.
    expect(r.js.length).toBeLessThan(70_000)
    expect(r.css).toStartWith('@import url("https://fonts.googleapis.com/')
    expect(r.jsHash).toMatch(/^[a-f0-9]{20}$/)
  }, 20_000)

  test('el contenido elegido queda escrito en contenido.ts y el diseño lo importa', () => {
    const borrador = plantillaInicial({
      plantilla: 'tarascon',
      marca: { colorPrimario: '#E63A1E', colorSecundario: '#FFC21A', usarColorUnico: false },
      logo: 'https://images.piru.app/tiendas/1/logo.png',
      logoClaro: null,
      frase: 'Smash, cheddar y cero vueltas.',
      cinta: ['Smash burgers'],
    })
    expect(borrador['contenido.ts']).toContain('/* piru:contenido */')
    // La frase pasa a ser el título de la portada.
    expect(borrador['contenido.ts']).toContain('"titulo": "Smash, cheddar y cero vueltas."')
    expect(borrador['contenido.ts']).toContain('"colorPrimario": "#E63A1E"')
    expect(borrador['page.tsx']).toContain('CONTENIDO')
    expect(borrador['page.tsx']).not.toContain('useContenido')
  })

  test('la plantilla inicial nace de las preferencias y compone las tres plantillas', () => {
    const page = PLANTILLA_INICIAL['page.tsx'] ?? ''
    const css = PLANTILLA_INICIAL['style.css'] ?? ''
    expect(page).toContain('CONTENIDO')
    expect(page).toContain('from "./contenido"')
    expect(page).toContain('pv-${tema.plantilla}')
    expect(page).toContain('SECCIONES[seccion.tipo]')
    for (const plantilla of Object.keys(PLANTILLAS_SITIO)) expect(css).toContain(`.pv-${plantilla}`)
  })

  test('Sitio.tsx lleva escrito el registro de plantillas', () => {
    const sitio = PLANTILLA_INICIAL['components/Sitio.tsx'] ?? ''
    expect(sitio).not.toContain('/* piru:')
    expect(sitio).toContain(JSON.stringify(PLANTILLAS_SITIO, null, 2))
    expect(sitio).toContain(`: ${JSON.stringify(PLANTILLA_POR_DEFECTO)}) as Plantilla`)
    const contenido = plantillaInicial({ ...CONTENIDO_INICIAL, plantilla: 'elegante' })['contenido.ts'] ?? ''
    expect(contenido).toContain(`plantilla?: ${Object.keys(PLANTILLAS_SITIO).map((id) => JSON.stringify(id)).join(' | ')}`)
    expect(contenido).toContain('"plantilla": "elegante"')
  })

  test('el contenido acepta sólo plantillas del registro', () => {
    const base = { marca: { colorPrimario: '#FF7A00', colorSecundario: '#FFFFFF', usarColorUnico: false }, logo: null, logoClaro: null }
    for (const plantilla of Object.keys(PLANTILLAS_SITIO)) expect(normalizarContenidoSitio({ plantilla }, base).plantilla).toBe(plantilla as never)
    expect(normalizarContenidoSitio({ plantilla: 'inexistente' }, base).plantilla).toBe(PLANTILLA_POR_DEFECTO)
  })

  test('el registro de plantillas del editor coincide con el del backend', async () => {
    const editor = new URL('../../../sitios/src/lib/plantillas.ts', import.meta.url)
    if (!existsSync(editor)) return
    const { PLANTILLAS, PLANTILLA_POR_DEFECTO: porDefecto } = await import(editor.href)
    expect(porDefecto).toBe(PLANTILLA_POR_DEFECTO)
    expect(PLANTILLAS.map((p: { id: string }) => p.id).sort()).toEqual(Object.keys(PLANTILLAS_SITIO).sort())
    for (const { id, fondo, texto, superficie, titulos, cuerpo, peso, serif } of PLANTILLAS) {
      const b = PLANTILLAS_SITIO[id as keyof typeof PLANTILLAS_SITIO]
      expect({ fondo, texto, superficie, titulos, cuerpo, peso, serif }).toEqual({ fondo: b.fondo, texto: b.texto, superficie: b.superficie, titulos: b.titulos, cuerpo: b.cuerpo, peso: b.peso, serif: b.serif })
    }
  })

  test('el detalle de producto es un componente del diseño y el estilo elegido queda en contenido.ts', async () => {
    const borrador = plantillaInicial({ ...CONTENIDO_INICIAL, detalleProducto: 'dialogo' })
    const detalle = borrador['components/DetalleProducto.tsx'] ?? ''
    expect(detalle).toContain('export function DetalleProducto')
    expect(detalle).toContain('carrito.add')
    for (const estilo of ['pasos', 'dialogo', 'hoja']) expect(detalle).toContain(`"${estilo}"`)
    expect(borrador['components/detalle.css']).toContain('.pv-det-panel')
    expect(borrador['page.tsx']).toContain('DetalleProducto')
    expect(borrador['page.tsx']).not.toContain('producto.abrir()')
    expect(borrador['contenido.ts']).toContain('"detalleProducto": "dialogo"')
    expect(borrador['page.tsx']).toContain('components/Checkout')
    expect(borrador['components/Checkout.tsx']).toContain('PiruCheckout')
    const r = await construirSitio(borrador, [])
    expect(r.ok).toBe(true)
  }, 20_000)

  test('el checkout tiene tres variantes y se escribe en contenido.ts', () => {
    const base = { marca: marcaPorDefecto(), logo: null, logoClaro: null }
    expect(normalizarContenidoSitio({ checkout: 'pagina' }, base).checkout).toBe('pagina')
    expect(normalizarContenidoSitio({ checkout: 'hoja' }, base).checkout).toBe('hoja')
    expect(normalizarContenidoSitio({ checkout: 'otro' }, base).checkout).toBe('pasos')
    expect(normalizarContenidoSitio({}, base).checkout).toBe('pasos')
    const borrador = plantillaInicial({ ...CONTENIDO_INICIAL, checkout: 'pagina' })
    expect(borrador['contenido.ts']).toContain('"checkout": "pagina"')
    expect(borrador['components/Checkout.tsx']).toContain('PiruCheckout')
  })

  test('el detalle de producto sólo acepta los tres estilos y cae en "pasos"', () => {
    const base = { marca: marcaPorDefecto(), logo: null, logoClaro: null }
    expect(normalizarContenidoSitio({ detalleProducto: 'hoja' }, base).detalleProducto).toBe('hoja')
    expect(normalizarContenidoSitio({ detalleProducto: 'otro' }, base).detalleProducto).toBe('pasos')
    expect(normalizarContenidoSitio({}, base).detalleProducto).toBe('pasos')
  })

  test('reescribe assets en JS y CSS y avisa archivos sin usar', async () => {
    const r = await construirSitio(
      {
        'page.tsx': 'import foto from "./assets/a.png"\nimport "./style.css"\nexport default () => <img src={foto} />',
        'style.css': '.x{background:url("./assets/a.png")}',
        'otro.ts': 'export const x = 1',
      },
      [{ path: 'assets/a.png', sha: 'f'.repeat(64) }],
    )
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.js).toContain(`/_piru/a/${'f'.repeat(64)}.png`)
    expect(r.css).toContain(`url("/_piru/a/${'f'.repeat(64)}.png")`)
    expect(r.assetsUsados).toEqual(['assets/a.png'])
    expect(r.advertencias).toEqual(['otro.ts no se usa desde page.tsx'])
  }, 20_000)

  test('falla con archivo:línea y sin page.tsx', async () => {
    expect(await construirSitio({ 'style.css': '' }, [])).toEqual({ ok: false, errores: ['Falta `page.tsx` (o `index.html` para un proyecto en HTML)'] })
    const r = await construirSitio({ 'page.tsx': 'import X from "./no-existe"\nexport default X' }, [])
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.errores[0]).toContain('no-existe')
  }, 20_000)

  test('el CSS sólo admite @import de Google Fonts o del sitio', () => {
    const { errores } = armarCss(['style.css'], { 'style.css': '@import "https://evil.com/x.css"; .a{background:url(https://evil.com/x.png)}' }, new Map(), new Set())
    expect(errores.length).toBe(2)
  })
})

describe('slugs y orígenes de Páginas', () => {
  test('ni infraestructura ni diseños registrados', () => {
    expect(slugDisponible('bronx')).toEqual({ ok: true })
    for (const s of ['pages', 'paginas', 'sitios', 'checkout', 'admin', 'my', ...SLUGS_REGISTRADOS, 'con_guion', 'a'])
      expect(slugDisponible(s).ok).toBe(false)
  })

  test('el registro de diseños de web coincide con la lista del backend', () => {
    const registro = new URL('../../../web/src/store-sites/registry.ts', import.meta.url)
    if (!existsSync(registro)) return
    const claves = [...readFileSync(registro, 'utf8').matchAll(/^\s{4}([a-z0-9-]+): \{/gm)].map((m) => m[1])
    expect(claves.sort()).toEqual([...SLUGS_REGISTRADOS].sort())
  })

  test('un sitio de Páginas sólo llega a su lista cerrada', () => {
    for (const p of [
      '/api/public/restaurante/id/42',
      '/public/restaurante/bronx',
      '/api/public/restaurante/42/check-zona',
      '/api/public/restaurante/42/geocodificar',
      '/api/public/restaurante/42/direcciones',
      '/api/public/restaurante/42/direcciones/elegir',
      '/api/public/restaurante/42/cliente/3424',
      '/api/public/pedido/delivery/7/status',
      '/api/public/marketing/campanas/bronx/promo',
      '/api/public/marketing/recetas/bronx/tok',
      '/api/public/marketing/events',
      '/api/public/carritos',
      '/api/public/carritos/abcDEF_-',
      '/api/public/descuentos/validar',
      '/api/public/delivery/create',
      '/api/public/takeaway/create',
      '/api/mp/crear-preferencia-externo',
      // Pedido en grupo en la misma página.
      '/api/public/sala/create',
      '/api/public/sala/0b7f1c2e-9a3d-4c5b-8e6f-1a2b3c4d5e6f/info',
      '/api/public/sala/0B7F1C2E-9A3D-4C5B-8E6F-1A2B3C4D5E6F/order-created',
      '/ws/0b7f1c2e-9a3d-4c5b-8e6f-1a2b3c4d5e6f',
    ])
      expect(paginasApiPath(p)).toBe(true)
    for (const p of [
      '/api/mp/process-brick',
      '/api/public/sala/join/0b7f1c2e-9a3d-4c5b-8e6f-1a2b3c4d5e6f',
      '/api/public/sala/no-es-uuid/info',
      '/ws/admin',
      '/ws/mozos',
      '/ws/tracking/42/3424',
      '/ws/public/delivery/7',
      '/ws/mesa-qr-token',
      '/api/public/restaurante/42/mis-pedidos/3424',
      '/api/public/pedido-info/7',
      '/api/restaurante/profile',
    ])
      expect(paginasApiPath(p)).toBe(false)
    fijarPublicados(['bronx'])
    expect(esSitioDePaginas('bronx')).toBe(true)
    expect(esSitioDePaginas('otra')).toBe(false)
    fijarPublicados([])
  })

  test('un sitio de Páginas sólo toca las salas de su propio local', () => {
    fijarPublicados([['bronx', 42]])
    expect(restauranteDeOrigenPaginas('https://bronx.piru.app')).toBe(42)
    // Tiendas que no son Páginas, my.piru.app, sin Origin u orígenes ajenos: sin restricción extra.
    expect(restauranteDeOrigenPaginas('https://otra.piru.app')).toBeNull()
    expect(restauranteDeOrigenPaginas('https://my.piru.app')).toBeNull()
    expect(restauranteDeOrigenPaginas(undefined)).toBeNull()
    expect(restauranteDeOrigenPaginas('https://bronx.piru.app.evil.com')).toBeNull()
    fijarPublicados([])
    expect(restauranteDeOrigenPaginas('https://bronx.piru.app')).toBeNull()
  })

  test('la vuelta de Mercado Pago de un sitio de Páginas es my.piru.app', () => {
    expect(urlRetornoPedido('bronx.piru.app', 7, (s) => s === 'bronx')).toBe('https://my.piru.app/pedido/7')
    expect(urlRetornoPedido('burgers10.piru.app', 7, (s) => s === 'bronx')).toBe('https://burgers10.piru.app/pedido/7')
    expect(urlRetornoPedido('pizza.com', 7, () => true)).toBe('https://pizza.com/pedido/7')
    expect(urlRetornoPedido(null, 7)).toBe('https://my.piru.app/pedido/7')
  })
})

describe('permisos de la sesión de Páginas', () => {
  test('sólo /sitios, nunca el pase ni otras rutas', () => {
    expect(sitiosPuede('GET', '/api/sitios')).toBe(true)
    expect(sitiosPuede('PUT', '/api/sitios/3/borrador')).toBe(true)
    expect(sitiosPuede('POST', '/api/sitios/3/publicar')).toBe(true)
    expect(sitiosPuede('GET', '/api/sitios/base')).toBe(true)
    expect(sitiosPuede('POST', '/api/sitios/imagenes')).toBe(true)
    for (const [m, p] of [['POST', '/api/sitios/entrada'], ['GET', '/api/restaurante/profile'], ['GET', '/api/sitios/../restaurante/profile'], ['GET', '/api/sitiosx'], ['DELETE', '/api/clientes/1']])
      expect(sitiosPuede(m, p)).toBe(false)
  })

  test('la sesión de Páginas no abre el socket de pedidos', () => {
    expect(puedeSocketAdmin({ id: 4, scope: 'restaurante', appSitios: true })).toBe(false)
    expect(puedeSocketAdmin({ id: 4, scope: 'restaurante' })).toBe(true)
  })

  test('los metadatos sólo aceptan textos cortos, colores y assets de imagen', () => {
    expect(normalizarMeta({ titulo: ' Bronx ', themeColor: '#161310', ogImage: 'assets/og.jpg', icono: 'https://evil.com/x.png', loadingBackground: 'red', otro: 1 })).toEqual({
      titulo: 'Bronx',
      themeColor: '#161310',
      ogImage: 'assets/og.jpg',
    })
  })
})

describe('secciones de la página', () => {
  const base = { marca: marcaPorDefecto(), logo: null, logoClaro: null }

  test('una página sin secciones arranca con las de siempre, armadas con su contenido', () => {
    const c = normalizarContenidoSitio({ frase: 'Hola', cinta: ['Smash'], historia: { texto: 'Desde 1990' }, productoDestacadoId: 4 }, base)
    const tipos = c.secciones!.map((s) => s.tipo)
    expect(tipos).toEqual(['aviso', 'portada', 'cinta', 'carta', 'grupo', 'puntos', 'historia', 'galeria', 'ubicacion', 'pie'])
    const portada = c.secciones!.find((s) => s.tipo === 'portada')!
    expect(portada.props.titulo).toBe('Hola')
    expect(portada.props.destacadoId).toBe(4)
    expect(c.secciones!.find((s) => s.tipo === 'galeria')!.visible).toBe(false)
    expect(c.secciones!.find((s) => s.tipo === 'historia')!.visible).toBe(true)
    // Los campos sueltos ya viven en las secciones.
    expect('frase' in c).toBe(false)
    expect('cinta' in c).toBe(false)
  })

  test('las propiedades son sólo datos: sin data URLs, claves raras ni ids repetidos', () => {
    const secciones = normalizarSecciones([
      { id: 'portada-1', tipo: 'portada', props: { titulo: 'x', medio: { url: 'data:image/png;base64,AAA' }, 'mal clave': 1, n: Infinity, f: () => 1 } },
      { id: 'portada-1', tipo: 'portada', props: {} },
      { id: '../x', tipo: 'portada' },
      { id: 'grupo-a', tipo: 'grupo', visible: false, nombre: '  Para amigos  ', props: { boton: 'Armar' } },
    ])!
    expect(secciones.map((s) => s.id)).toEqual(['portada-1', 'grupo-a'])
    expect(secciones[0].props).toEqual({ titulo: 'x', medio: {} })
    expect(secciones[1]).toEqual({ id: 'grupo-a', tipo: 'grupo', visible: false, nombre: 'Para amigos', props: { boton: 'Armar' } })
    expect(normalizarSecciones('x')).toBeUndefined()
    expect(() => normalizarSecciones([{ id: 'a', tipo: 'bloque', props: { otros: Array(60).fill('y'.repeat(4000)) } }])).toThrow()
  })

  test('cada tipo inicial tiene su componente y las fuentes propias van a fuentes.css', () => {
    const indice = PLANTILLA_INICIAL['secciones/index.ts'] ?? ''
    for (const [tipo, archivo] of Object.entries(SECCIONES_PLANTILLA)) {
      expect(PLANTILLA_INICIAL[`secciones/${archivo}.tsx`]).toContain(`export function ${archivo}`)
      expect(indice).toContain(`${tipo}: ${archivo}`)
    }
    for (const s of seccionesIniciales({})) expect(Object.keys(SECCIONES_PLANTILLA)).toContain(s.tipo)
    const fuentes = normalizarFuentesPropias([{ familia: 'Eastman', archivo: 'assets/eastman.woff2' }, { familia: 'x', archivo: '../a.woff2' }, { familia: '<b>', archivo: 'assets/b.woff2' }])
    expect(fuentes).toEqual([{ familia: 'Eastman', archivo: 'assets/eastman.woff2' }])
    expect(archivoFuentes(fuentes)).toContain('src: url("./assets/eastman.woff2") format("woff2")')
    expect(PLANTILLA_INICIAL['page.tsx']).toContain('import "./fuentes.css"')
  })

  test('el pedido en grupo es una sección que usa el SDK', async () => {
    expect(PLANTILLA_INICIAL['secciones/Grupo.tsx']).toContain('usePedidoGrupal')
    const r = await construirSitio(plantillaInicial({ ...CONTENIDO_INICIAL, plantilla: 'tarascon' }), [])
    expect(r.ok).toBe(true)
  }, 20_000)
})

describe('guía para Claude', () => {
  test('incluye reglas, tipos del SDK, ejemplo y los datos reales', () => {
    const md = generarGuia({
      nombre: 'Bronx',
      username: 'bronx',
      restaurante: { nombre: 'Bronx', colorPrimario: '#EAC133', password: 'clave-ultra-privada', transferenciaAlias: 'x' },
      productos: [{ id: 1, nombre: 'Doble cheddar', precio: '9000', categoria: 'Burgers' }],
      horarios: [],
      assets: ['assets/logo.png'],
      contenido: PLANTILLA_INICIAL['contenido.ts'] ?? '',
    })
    expect(md).toContain('https://bronx.piru.app')
    expect(md).toContain("declare module '@piru/tienda'")
    expect(md).toContain('export default function Page()')
    expect(md).toContain('contenido.ts')
    expect(md).toContain('## 5.1 El detalle de producto')
    expect(md).toContain('components/DetalleProducto.tsx')
    expect(md).toContain('producto.abrir()')
    expect(md).toContain('Doble cheddar')
    expect(md).toContain('assets/logo.png')
    expect(md).not.toContain('clave-ultra-privada')
    expect(md).not.toContain('transferenciaAlias')
  })

  test('lista las fotos de images.piru.app con qué es cada una', () => {
    const md = generarGuia({
      nombre: 'Bronx',
      username: 'bronx',
      restaurante: { nombre: 'Bronx', imagenUrl: 'https://images.piru.app/tiendas/1/logo.png', imagenLightUrl: 'https://otro.sitio/logo.png' },
      productos: [{ id: 7, nombre: 'Doble cheddar', imagenUrl: 'https://images.piru.app/doble.jpeg', imagenesExtra: ['https://images.piru.app/doble-2.jpeg'] }],
      horarios: [],
      assets: [],
      contenido: 'export const CONTENIDO = /* piru:contenido */ {"portada":"https://images.piru.app/tiendas/1/portada.webp"} /* /piru:contenido */',
      archivos: { 'page.tsx': 'const f = "https://images.piru.app/tiendas/1/fondo.png"', 'contenido.ts': '' },
    })
    expect(md).toContain('### Fotos del local (images.piru.app)')
    expect(md).toContain('- Logo del local: https://images.piru.app/tiendas/1/logo.png')
    expect(md).toContain('- Foto de «Doble cheddar» (producto 7): https://images.piru.app/doble.jpeg')
    expect(md).toContain('- Foto extra 1 de «Doble cheddar» (producto 7): https://images.piru.app/doble-2.jpeg')
    expect(md).toContain('- Usada en contenido.ts: https://images.piru.app/tiendas/1/portada.webp')
    expect(md).toContain('- Usada en page.tsx: https://images.piru.app/tiendas/1/fondo.png')
    expect(md).not.toContain('- Logo del local, versión clara')
  })
})

describe('guía y editor visual', () => {
  test('las reglas del editor son las mismas en la guía y en el pedido de IA del editor', () => {
    const editor = new URL('../../../sitios/src/editor/ia.ts', import.meta.url)
    if (!existsSync(editor)) return
    const texto = readFileSync(editor, 'utf8')
    const inicio = texto.indexOf('export const REGLAS_EDITOR = `') + 'export const REGLAS_EDITOR = `'.length
    const crudo = texto.slice(inicio, texto.indexOf('\\`\\`\\``\n', inicio) + 6)
    // El archivo tiene el texto escapado de un template literal: se compara sin los escapes.
    expect(crudo.replace(/\\`/g, '`')).toBe(REGLAS_EDITOR)
    for (const frase of ['JSON estricto', 'export const CONTENIDO', 'data-piru-seccion', 'data-piru-prop', 'CONTENIDO.esquemas'])
      expect(REGLAS_EDITOR).toContain(frase)
  })

  test('la guía trae las reglas, el código real del borrador y el formato que entienden los editores', () => {
    const md = generarGuia({
      nombre: 'Bronx',
      username: 'bronx',
      restaurante: { nombre: 'Bronx' },
      productos: [],
      horarios: [],
      assets: [],
      contenido: PLANTILLA_INICIAL['contenido.ts'] ?? '',
      archivos: { ...PLANTILLA_INICIAL, 'secciones/Promo.tsx': 'export function Promo() { return null }\n' },
    })
    expect(md).toContain('## 1.1 Que el editor visual siga funcionando')
    expect(md).toContain('`secciones/Promo.tsx`:')
    expect(md).toContain('<!-- piru:contenido -->')
    expect(md).toContain('«Subí lo que te devolvió»')
  })

  test('los esquemas de secciones propias se guardan como datos', () => {
    const base = { marca: marcaPorDefecto(), logo: null, logoClaro: null }
    const c = normalizarContenidoSitio(
      { esquemas: { promo: { nombre: 'Promo', props: { titulo: { tipo: 'texto', etiqueta: 'Título' } } }, 'Mal tipo': {}, carta2: 'x' } },
      base,
    )
    expect(c.esquemas).toEqual({ promo: { nombre: 'Promo', props: { titulo: { tipo: 'texto', etiqueta: 'Título' } } } })
  })
})

describe('proyectos en HTML', () => {
  const url = (p: string) => (p.startsWith('assets/') && !p.includes('falta') ? `/_piru/a/${p.slice(7, -4)}.png` : null)
  const html = `<!doctype html><html lang="es" class="raiz"><head>
<meta name="theme-color" id="tema" content="#000" /><meta name="viewport" content="x">
<meta name="piru:checkout-acento" content="#FF6900"><meta name="piru:checkout-radio" content="14">
<title>Mi local</title>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter&amp;display=swap">
<link rel="stylesheet" href="./styles/main.css?v=3" media="print">
<style>.gate{color:red}</style>
<script>document.documentElement.classList.add("boot")</script>
</head><body class="cerrado">
<!-- comentario -->
<img src="./assets/logo.png" alt="">
<script>window.enBody = 1</script>
<script type="text/template" id="t"><b>hola</b></script>
<script defer src="./js/app.js?v=9"></script>
</body></html>`
  const proyecto = { 'index.html': html, 'styles/main.css': '.a{background:url("../assets/fondo.png")}', 'js/app.js': 'var x = "./assets/foto.png"; window.y = x', 'js/viejo.js': '' }

  test('se reconoce por index.html sin page.tsx', () => {
    expect(esProyectoHtml(proyecto)).toBe(true)
    expect(esProyectoHtml({ ...proyecto, 'page.tsx': 'x' })).toBe(false)
  })

  test('traduce el documento: CSS en orden, scripts por fase, assets y checkout', () => {
    const r = armarProyectoHtml(proyecto, url)
    if (!r.ok) throw new Error(r.errores.join('\n'))
    expect(r.scripts.map((s) => [s.fase, s.archivo])).toEqual([['head', null], ['body', null], ['defer', 'js/app.js']])
    expect(r.scripts[0].linea).toBe(8)
    const pagina = r.archivos['page.tsx']
    expect(pagina.indexOf('./__piru/fuentes.css')).toBeLessThan(pagina.indexOf('./styles/main.css'))
    expect(pagina.indexOf('./styles/main.css')).toBeLessThan(pagina.indexOf('./__piru/estilo-1.css'))
    expect(r.archivos['__piru/fuentes.css']).toBe('@import url("https://fonts.googleapis.com/css2?family=Inter&display=swap");')
    expect(r.archivos['__piru/script-3.js']).toContain('"/_piru/a/foto.png"')
    expect(r.archivos['__piru/script-3.js'].startsWith('export default function () {')).toBe(true)
    const doc = r.archivos['__piru/documento.ts']
    expect(doc).toContain('/_piru/a/logo.png')
    expect(doc).toContain('<b>hola</b>') // un <script> que no es JS queda en el HTML
    expect(doc).not.toContain('comentario')
    expect(doc).toContain('"acento": "#FF6900"')
    expect(doc).toContain('"radio": 14')
    expect(doc).not.toContain('viewport')
    expect(r.assets).toEqual(['assets/logo.png', 'assets/foto.png'])
    expect(r.avisos).toContain('js/viejo.js no se usa desde index.html')
  })

  test('rechaza lo que la CSP bloquearía', () => {
    const casos: [string, string][] = [
      ['<body><script src="https://cdn.x.com/a.js"></script></body>', 'otro sitio'],
      ['<body><script type="module">import x from "y"</script></body>', 'type="module"'],
      ['<body><button onclick="pedir()">x</button></body>', 'addEventListener'],
      ['<body><script src="./no.js"></script></body>', 'no existe el script'],
      ['<head><link rel="stylesheet" href="https://cdn.x.com/a.css"></head><body></body>', 'otro sitio'],
      ['<p>sin body</p>', 'no tiene `<body>`'],
    ]
    for (const [texto, mensaje] of casos) {
      const r = armarProyectoHtml({ 'index.html': texto }, url)
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.errores.join(' ')).toContain(mensaje)
    }
    const reservado = armarProyectoHtml({ 'index.html': '<body></body>', '__piru/x.js': '' }, url)
    expect(reservado.ok).toBe(false)
  })

  test('el build lo compila, revisa los scripts con sus líneas y avisa lo que falta', async () => {
    const assets = [{ path: 'assets/logo.png', sha: 'a'.repeat(64) }, { path: 'assets/fondo.png', sha: 'b'.repeat(64) }]
    const r = await construirSitio(proyecto, assets)
    if (!r.ok) throw new Error(r.errores.join('\n'))
    expect(r.js).toContain('piru')
    expect(r.css).toContain(`/_piru/a/${'b'.repeat(64)}.png`)
    expect(r.assetsUsados.sort()).toEqual(['assets/fondo.png', 'assets/logo.png'])
    expect(r.advertencias.join(' ')).toContain('"assets/foto.png" se usa en el código pero no está en assets/')

    const malo = await construirSitio({ 'index.html': '<body>\n\n<script>\neval("1")</script></body>' }, [])
    expect(malo).toEqual({ ok: false, errores: ['index.html:4:1 No se admite `eval`'] })
    // Las librerías (UMD) pueden preguntar por globalThis o require.
    const umd = await construirSitio({ 'index.html': '<body><script src="lib.js"></script></body>', 'lib.js': 'typeof require; globalThis.Lib = 1' }, [])
    expect(umd.ok).toBe(true)
  }, 20_000)

  test('la guía de un proyecto HTML explica window.piru y cómo entregar', () => {
    const archivos = { 'index.html': '<body></body>', 'js/piru.js': 'window.piru.pedir([])' }
    const conCodigo = generarGuia({ nombre: 'Local', username: 'local', restaurante: {}, productos: [{ id: 1, nombre: 'Burger', precio: '1000.00' }], horarios: [], assets: [], contenido: '', archivos })
    expect(conCodigo).toContain('window.piru')
    expect(conCodigo).toContain('piru:reemplazar')
    expect(conCodigo).toContain('ya está conectado con Piru en `js/piru.js`')
    expect(conCodigo).toContain('**Burger** (id 1, sin categoría): $1.000')
    expect(conCodigo).toContain('## 7. El código actual')
    const agentes = generarGuia({ nombre: 'Local', username: 'local', restaurante: {}, productos: [], horarios: [], assets: [], contenido: '', archivos, conCodigo: false })
    expect(agentes).not.toContain('## 7. El código actual')
  })
})
