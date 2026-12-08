/**
 * Proyectos de Páginas hechos en HTML, CSS y JavaScript (docs/PAGINAS_PROPIAS.md §5.3).
 *
 * Un diseñador que trabaja con su propio editor (o con una IA como Antigravity, Cursor o Claude)
 * sube su sitio tal cual: `index.html`, sus `.css`, sus `.js` y `assets/`. Este módulo lo traduce,
 * sin tocar su código, al mismo formato que el resto de Páginas (un `page.tsx` que corre en el
 * runtime), así el build, la CSP, el Worker y el checkout son los de siempre:
 *
 * - el `<body>` va como texto y se pone en el documento antes de la raíz de Piru;
 * - cada `<script>` (propio o en línea) queda como una función que corre en el orden del navegador:
 *   primero los del `<head>`, después los del `<body>` y al final los `defer`, y entonces se
 *   disparan `DOMContentLoaded` y `load`;
 * - los `<link rel="stylesheet">` y `<style>` pasan al CSS del sitio, en orden;
 * - las rutas a `assets/…` escritas en el HTML o en el JS se reemplazan por la URL del asset subido;
 * - los scripts del sitio corren cuando la carta de Piru ya llegó: `window.piru` (ver `PAGINA`)
 *   tiene la carta, el local y `pedir()`, que abre el checkout de Piru.
 *
 * Es puro (sin Node ni DOM): lo usan el build del servidor (`sitios-build.ts`) y la vista previa del
 * editor, que tiene una copia en `sitios/src/lib/sitioHtml.ts` (`sitios.test.ts` compara las dos).
 */

export const ENTRADA_HTML = 'index.html'
/** Carpeta de los archivos que arma este módulo: el diseñador no puede usarla. */
export const CARPETA_GENERADA = '__piru'

type Borrador = Record<string, string>

/** Un proyecto HTML: tiene `index.html` y no tiene `page.tsx` (si tiene los dos, manda `page.tsx`). */
export const esProyectoHtml = (borrador: Borrador) => Object.hasOwn(borrador, ENTRADA_HTML) && !Object.hasOwn(borrador, 'page.tsx')

export type ScriptHtml = {
  /** Dónde está el código, para los mensajes: `js/app.js` o `index.html (script 2, línea 14)`. */
  origen: string
  /** Archivo del proyecto, si el script es propio (`<script src>`); `null` si está en el HTML. */
  archivo: string | null
  /** Línea de `index.html` donde empieza un script en línea (para corregir los números de línea). */
  linea: number
  codigo: string
  fase: 'head' | 'body' | 'defer'
}

export type ProyectoHtml =
  | {
      ok: true
      /** El proyecto como lo compila Páginas: `page.tsx` generado, scripts envueltos y el CSS. */
      archivos: Borrador
      /** Los scripts con su código original (el build los revisa antes de envolverlos). */
      scripts: ScriptHtml[]
      /** Archivos del proyecto que `index.html` usa. */
      usados: string[]
      /** Assets que el HTML y los scripts nombran (`assets/logo.png`). */
      assets: string[]
      avisos: string[]
    }
  | { ok: false; errores: string[] }

const FUENTES_GOOGLE = /^https:\/\/fonts\.googleapis\.com\//
const ASSET_EN_TEXTO = /(?:\.{1,2}\/)*assets\/[A-Za-z0-9_\-./]+\.(?:png|jpe?g|webp|avif|gif|svg|woff2|mp4|webm)\b/g

/** Atributos de una etiqueta: `{ src: "x.js", defer: "" }` (nombres en minúscula). */
export function atributos(texto: string): Record<string, string> {
  const salida: Record<string, string> = {}
  for (const m of texto.matchAll(/([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+)))?/g))
    salida[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? ''
  return salida
}

const lineaDe = (texto: string, indice: number) => texto.slice(0, indice).split('\n').length

/** `./js/app.js?v=3` → `js/app.js` (relativo a `index.html`); `null` si sale del proyecto. */
function rutaLocal(href: string): string | null {
  const limpio = href.split(/[?#]/)[0].trim()
  if (!limpio || /^[a-z][a-z0-9+.-]*:/i.test(limpio) || limpio.startsWith('//')) return null
  const partes: string[] = []
  for (const parte of limpio.replace(/^\//, '').split('/')) {
    if (parte === '.' || parte === '') continue
    if (parte === '..') {
      if (!partes.length) return null
      partes.pop()
    } else partes.push(parte)
  }
  return partes.join('/') || null
}

const esExterna = (href: string) => /^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(href.trim())

/**
 * Reemplaza las rutas `assets/…` (con o sin `./` o `../` adelante) por la URL del asset subido.
 * Las que no están subidas quedan como estaban y se devuelven aparte.
 */
export function reemplazarAssets(texto: string, urlAsset: (path: string) => string | null): { texto: string; faltan: string[] } {
  const faltan = new Set<string>()
  const salida = texto.replace(ASSET_EN_TEXTO, (encontrado) => {
    const path = encontrado.replace(/^(?:\.{1,2}\/)+/, '')
    const url = urlAsset(path)
    if (url) return url
    faltan.add(path)
    return encontrado
  })
  return { texto: salida, faltan: [...faltan] }
}

const ETIQUETA = /<!--[\s\S]*?-->|<script\b([^>]*)>([\s\S]*?)<\/script\s*>|<style\b[^>]*>([\s\S]*?)<\/style\s*>|<link\b([^>]*?)\/?>|<meta\b([^>]*?)\/?>|<title\b[^>]*>([\s\S]*?)<\/title\s*>|<noscript\b[^>]*>[\s\S]*?<\/noscript\s*>|<base\b[^>]*>/gi

const TIPOS_JS = new Set(['', 'text/javascript', 'application/javascript', 'text/ecmascript', 'application/ecmascript'])

const META_OMITIDAS = new Set(['viewport', 'charset'])

/** El checkout de Piru se configura desde el HTML con `<meta name="piru:checkout-…" content="…">`. */
const CLAVES_CHECKOUT: Record<string, string> = {
  'piru:checkout-variante': 'variante',
  'piru:checkout-acento': 'acento',
  'piru:checkout-texto': 'texto',
  'piru:checkout-superficie': 'superficie',
  'piru:checkout-linea': 'linea',
  'piru:checkout-radio': 'radio',
  'piru:checkout-fuente': 'fuente',
  'piru:checkout-confirmar': 'textoConfirmar',
}

/**
 * Traduce un proyecto HTML al formato de Páginas. `urlAsset` da la URL final de un asset subido
 * (`assets/logo.png` → `/_piru/a/<sha>.png`), o `null` si no está.
 */
export function armarProyectoHtml(borrador: Borrador, urlAsset: (path: string) => string | null): ProyectoHtml {
  const html = borrador[ENTRADA_HTML]
  if (typeof html !== 'string') return { ok: false, errores: [`Falta \`${ENTRADA_HTML}\``] }
  const errores: string[] = []
  const avisos: string[] = []
  const faltan = new Set<string>()
  const assetsUsados = new Set<string>()
  if (Object.keys(borrador).some((p) => p === CARPETA_GENERADA || p.startsWith(`${CARPETA_GENERADA}/`)))
    errores.push(`La carpeta \`${CARPETA_GENERADA}/\` la usa Piru: cambiale el nombre a tus archivos`)

  const head = html.match(/<head\b[^>]*>([\s\S]*?)<\/head\s*>/i)
  const body = html.match(/<body\b([^>]*)>([\s\S]*?)(?:<\/body\s*>|$)/i)
  if (!body || body.index === undefined) return { ok: false, errores: [`\`${ENTRADA_HTML}\` no tiene \`<body>\``] }
  const atributosHtml = atributos(html.match(/<html\b([^>]*)>/i)?.[1] ?? '')
  const atributosBody = atributos(body[1])
  const inicioHead = head?.index !== undefined ? head.index + head[0].indexOf('>') + 1 : 0
  const inicioBody = body.index + body[0].indexOf('>') + 1

  const scripts: ScriptHtml[] = []
  const css: string[] = []
  const estilosEnLinea: string[] = []
  const fuentes: string[] = []
  const metas: { name: string; content: string; id?: string }[] = []
  const checkout: Record<string, string | number> = {}
  const usados = new Set<string>([ENTRADA_HTML])
  let titulo: string | null = null
  let nScript = 0

  const usarCss = (orden: { tipo: 'archivo' | 'linea' | 'fuente'; valor: string }) => {
    if (orden.tipo === 'archivo') css.push(orden.valor)
    else if (orden.tipo === 'linea') {
      estilosEnLinea.push(orden.valor)
      css.push(`${CARPETA_GENERADA}/estilo-${estilosEnLinea.length}.css`)
    } else fuentes.push(orden.valor)
  }

  /** Procesa las etiquetas de un tramo; devuelve el tramo sin ellas (para el `<body>`). */
  const procesar = (tramo: string, desde: number, zona: 'head' | 'body') =>
    tramo.replace(ETIQUETA, (completo, attrScript, codigoScript, codigoStyle, attrLink, attrMeta, textoTitulo, indice: number) => {
      const linea = lineaDe(html, desde + indice)
      if (completo.startsWith('<!--')) return ''
      if (attrScript !== undefined) {
        const a = atributos(attrScript)
        const tipo = (a.type ?? '').toLowerCase().trim()
        if (tipo === 'module') {
          errores.push(`${ENTRADA_HTML}:${linea} \`<script type="module">\` no está soportado: usá un script común (sin import/export)`)
          return ''
        }
        // Scripts que no son JavaScript (plantillas, JSON-LD): quedan en el HTML tal cual.
        if (!TIPOS_JS.has(tipo)) return zona === 'body' ? completo : ''
        nScript++
        if (a.src !== undefined) {
          if (esExterna(a.src)) {
            errores.push(`${ENTRADA_HTML}:${linea} el script ${a.src} es de otro sitio: la seguridad del sitio lo bloquea. Copiá el archivo al proyecto y usalo con src="./…"`)
            return ''
          }
          const ruta = rutaLocal(a.src)
          if (!ruta || !ruta.endsWith('.js') || typeof borrador[ruta] !== 'string') {
            errores.push(`${ENTRADA_HTML}:${linea} no existe el script "${a.src}"`)
            return ''
          }
          usados.add(ruta)
          const fase = 'defer' in a || 'async' in a ? 'defer' : zona
          scripts.push({ origen: ruta, archivo: ruta, linea: 1, codigo: borrador[ruta], fase })
        } else if (String(codigoScript).trim()) {
          scripts.push({ origen: `${ENTRADA_HTML} (script ${nScript}, línea ${linea})`, archivo: null, linea, codigo: String(codigoScript), fase: zona })
        }
        return ''
      }
      if (codigoStyle !== undefined) {
        usarCss({ tipo: 'linea', valor: String(codigoStyle) })
        return ''
      }
      if (attrLink !== undefined) {
        const a = atributos(attrLink)
        const rel = (a.rel ?? '').toLowerCase().split(/\s+/)
        if (!rel.includes('stylesheet')) return '' // preload, preconnect, icon…: los pone Piru
        const href = a.href ?? ''
        if (FUENTES_GOOGLE.test(href)) usarCss({ tipo: 'fuente', valor: href.replace(/&amp;/g, '&') })
        else if (esExterna(href)) errores.push(`${ENTRADA_HTML}:${linea} la hoja de estilos ${href} es de otro sitio: copiala al proyecto (sólo Google Fonts se carga de afuera)`)
        else {
          const ruta = rutaLocal(href)
          if (!ruta || !ruta.endsWith('.css') || typeof borrador[ruta] !== 'string') errores.push(`${ENTRADA_HTML}:${linea} no existe la hoja de estilos "${href}"`)
          else {
            usados.add(ruta)
            usarCss({ tipo: 'archivo', valor: ruta })
          }
        }
        return ''
      }
      if (attrMeta !== undefined) {
        const a = atributos(attrMeta)
        const nombre = (a.name ?? '').toLowerCase()
        if (CLAVES_CHECKOUT[nombre]) {
          const clave = CLAVES_CHECKOUT[nombre]
          checkout[clave] = clave === 'radio' ? Number(a.content) || 0 : (a.content ?? '')
        } else if (nombre && !META_OMITIDAS.has(nombre) && a.content !== undefined) metas.push({ name: nombre, content: a.content, ...(a.id ? { id: a.id } : {}) })
        return ''
      }
      if (textoTitulo !== undefined) {
        titulo = String(textoTitulo).trim()
        return ''
      }
      return '' // <noscript>, <base>
    })

  if (head) procesar(head[1], inicioHead, 'head')
  let cuerpo = procesar(body[2], inicioBody, 'body')
    .replace(/\n[ \t]*\n+/g, '\n')
    .trim()

  // La CSP del sitio no ejecuta código escrito en atributos (onclick="…") ni en links javascript:.
  for (const m of cuerpo.matchAll(/<[a-z][^>]*\son[a-z]+\s*=\s*["']/gi))
    errores.push(`${ENTRADA_HTML}: \`${m[0].slice(0, 60)}…\` usa un evento en el HTML (onclick, onload…), que la seguridad del sitio bloquea. Movelo al JS con addEventListener`)
  for (const [nombre, valor] of Object.entries({ ...atributosHtml, ...atributosBody }))
    if (/^on/.test(nombre)) errores.push(`${ENTRADA_HTML}: <body ${nombre}="${valor.slice(0, 30)}…"> no se ejecuta: movelo al JS con addEventListener`)
  if (/href\s*=\s*["']\s*javascript:/i.test(cuerpo)) avisos.push(`${ENTRADA_HTML}: los links href="javascript:…" no funcionan en Piru; usá addEventListener`)

  const conAssets = (texto: string) => {
    const r = reemplazarAssets(texto, (path) => {
      const url = urlAsset(path)
      if (url) assetsUsados.add(path)
      return url
    })
    r.faltan.forEach((f) => faltan.add(f))
    return r.texto
  }
  cuerpo = conAssets(cuerpo)
  if (errores.length) return { ok: false, errores }

  for (const path of Object.keys(borrador))
    if (!usados.has(path) && /\.(html|js|css)$/.test(path) && !css.includes(path)) avisos.push(`${path} no se usa desde ${ENTRADA_HTML}`)
  if (!scripts.length) avisos.push(`${ENTRADA_HTML} no tiene scripts: para vender, el sitio tiene que llamar a window.piru.pedir()`)

  // ── Archivos generados ──
  const archivos: Borrador = {}
  for (const ruta of css) if (typeof borrador[ruta] === 'string') archivos[ruta] = borrador[ruta]
  estilosEnLinea.forEach((texto, i) => {
    archivos[`${CARPETA_GENERADA}/estilo-${i + 1}.css`] = conAssets(texto)
  })
  if (fuentes.length) archivos[`${CARPETA_GENERADA}/fuentes.css`] = fuentes.map((f) => `@import url("${f}");`).join('\n')

  const importsScripts: string[] = []
  const listaScripts: string[] = []
  scripts.forEach((s, i) => {
    const ruta = `${CARPETA_GENERADA}/script-${i + 1}.js`
    archivos[ruta] = `export default function () {\n${conAssets(s.codigo)}\n}\n`
    importsScripts.push(`import script${i + 1} from "./${ruta}"`)
    listaScripts.push(`  { fase: ${JSON.stringify(s.fase)}, origen: ${JSON.stringify(s.origen)}, correr: script${i + 1} },`)
  })
  for (const f of faltan) avisos.push(`"${f}" se usa en el código pero no está en assets/: subilo o va a aparecer roto`)

  archivos[`${CARPETA_GENERADA}/documento.ts`] = `// Lo arma Piru desde ${ENTRADA_HTML}: no se edita.\nexport const DOCUMENTO = ${JSON.stringify(
    { titulo, metas, html: atributosHtml, body: atributosBody, cuerpo, checkout },
    null,
    1,
  )}\n`
  const importsCss = [...(fuentes.length ? [`${CARPETA_GENERADA}/fuentes.css`] : []), ...css].map((r) => `import "./${r}"`)
  archivos['page.tsx'] = PAGINA.replace('/*CSS*/', () => importsCss.join('\n'))
    .replace('/*IMPORTS*/', () => importsScripts.join('\n'))
    .replace('/*SCRIPTS*/', () => listaScripts.join('\n'))

  return { ok: true, archivos, scripts, usados: [...usados], assets: [...assetsUsados], avisos: [...new Set(avisos)] }
}

/**
 * La página que corre el sitio HTML dentro de Páginas y le da `window.piru`. Es la misma para
 * todos los proyectos HTML; cambiarla cambia todos (y la guía, `sitios-guia.ts`, la describe).
 */
export const PAGINA = `// Lo arma Piru para correr index.html: no se edita (docs/PAGINAS_PROPIAS.md §5.3).
import { useEffect } from "react"
import { PiruCheckout, formatPesos, useCarrito, useCarta, useHorarios, useLinks, useLocal } from "@piru/tienda"
import type { CarritoApi, CheckoutEstilo, CheckoutVariante, ItemCarrito, Producto } from "@piru/tienda"
/*CSS*/
import { DOCUMENTO } from "./${CARPETA_GENERADA}/documento"
/*IMPORTS*/

type Fase = "head" | "body" | "defer"
const SCRIPTS: { fase: Fase; origen: string; correr: () => void }[] = [
/*SCRIPTS*/
]

const w = window as any
const piru: any = (w.piru = w.piru ?? {})
let carrito: CarritoApi | null = null
let esperandoPedido = false
const alCrear = new Set<() => void>()

function correr(fase: Fase) {
  for (const s of SCRIPTS) {
    if (s.fase !== fase) continue
    try {
      s.correr.call(window)
    } catch (e) {
      console.error("[" + s.origen + "]", e)
    }
  }
}

function aplicarAtributos(el: HTMLElement, attrs: Record<string, string>) {
  for (const [nombre, valor] of Object.entries(attrs)) {
    if (nombre.startsWith("on")) continue
    if (nombre === "class") el.classList.add(...valor.split(/\\s+/).filter(Boolean))
    else el.setAttribute(nombre, valor)
  }
}

// Fase 1, apenas carga: lo del <head> y el HTML del <body>.
function preparar() {
  if (w.__piruHtmlPreparado) return
  w.__piruHtmlPreparado = true
  const d = DOCUMENTO
  if (d.titulo) document.title = d.titulo
  for (const m of d.metas) {
    let el = document.head.querySelector<HTMLMetaElement>('meta[name="' + m.name.replace(/"/g, "") + '"]')
    if (!el) {
      el = document.createElement("meta")
      el.name = m.name
      document.head.appendChild(el)
    }
    el.content = m.content
    if (m.id) el.id = m.id
  }
  aplicarAtributos(document.documentElement, d.html)
  aplicarAtributos(document.body, d.body)
  correr("head")
  const plantilla = document.createElement("template")
  plantilla.innerHTML = d.cuerpo
  document.body.insertBefore(plantilla.content, document.getElementById("root"))
}

// Fase 2, con la carta de Piru: los scripts del <body>, los defer y los eventos de carga.
function arrancar() {
  if (w.__piruHtmlArrancado) return
  w.__piruHtmlArrancado = true
  piru.listo = true
  correr("body")
  correr("defer")
  document.dispatchEvent(new Event("DOMContentLoaded", { bubbles: true }))
  window.dispatchEvent(new Event("load"))
}

const opcion = (o: { id: number; nombre: string; precio: number }) => ({ id: o.id, nombre: o.nombre, precio: o.precio })

/** El producto como datos (sin funciones), igual para cualquier sitio. */
function plano(p: Producto) {
  return {
    id: p.id,
    nombre: p.nombre,
    descripcion: p.descripcion,
    categoria: p.categoria,
    imagenUrl: p.imagenUrl,
    fotos: p.fotos,
    precio: p.precio,
    precioFinal: p.precioFinal,
    descuento: p.descuento,
    disponible: p.disponible,
    variantes: p.variantes.map(opcion),
    tituloVariantes: p.opciones.tituloVariantes,
    variantesSecundarias: p.variantesSecundarias.map(opcion),
    tituloVariantesSecundarias: p.opciones.tituloVariantesSecundarias,
    gruposVariantesExtra: p.gruposVariantesExtra.map((g) => ({ grupo: g.grupo, titulo: g.titulo, opciones: g.opciones.map(opcion) })),
    agregados: p.agregados.map(opcion),
    agregadosPrimarios: p.agregadosPrimarios.map(opcion),
    tituloAgregadosPrimarios: p.opciones.tituloAgregadosPrimarios,
    agregadosSecundarios: p.agregadosSecundarios.map(opcion),
    tituloAgregadosSecundarios: p.opciones.tituloAgregadosSecundarios,
    ingredientes: p.ingredientes.map((i) => ({ id: i.id, nombre: i.nombre })),
    permiteNota: p.permiteNota,
    tituloNota: p.tituloNota,
  }
}

/** Precio de una unidad con las mismas reglas que el checkout (variante, opciones, descuento y extras). */
function precio(item: ItemCarrito): number | null {
  const p = (piru.carta?.productos ?? []).find((x: any) => x.id === item.productoId)
  if (!p) return null
  const v = p.variantes.find((o: any) => o.id === item.varianteId)
  const s = p.variantesSecundarias.find((o: any) => o.id === item.varianteSecundariaId)
  const extra = p.gruposVariantesExtra.flatMap((g: any) => g.opciones.filter((o: any) => (item.variantesExtraIds ?? []).includes(o.id)).slice(0, 1))
  const base = (v ? v.precio : p.precio) + (s ? s.precio : 0) + extra.reduce((t: number, o: any) => t + o.precio, 0)
  const conDescuento = p.descuento > 0 ? base * (1 - p.descuento / 100) : base
  const agregados = (item.agregados ?? []).reduce((t: number, id: number) => t + (p.agregados.find((o: any) => o.id === id)?.precio ?? 0), 0)
  return Math.round((conDescuento + agregados) * 100) / 100
}

piru.listo = piru.listo ?? false
piru.volvioDePagar = /[?&]piru_pedido=/.test(window.location.search)
piru.formatPesos = formatPesos
piru.precio = precio
/** Arma el pedido en Piru y abre el checkout (datos, entrega y pago). */
piru.pedir = (items: ItemCarrito[]) => {
  if (!carrito || !piru.carta) return { ok: false, errores: [{ indice: -1, motivo: "cargando" }] }
  const errores: { indice: number; motivo: string }[] = []
  carrito.clear()
  items.forEach((item, indice) => {
    const r = carrito!.add(item)
    if (!r.ok) errores.push({ indice, motivo: r.reason })
  })
  if (errores.length) {
    carrito.clear()
    return { ok: false, errores }
  }
  esperandoPedido = true
  void carrito.checkout()
  return { ok: true }
}
/** Avisa cuando el checkout creó el pedido (para vaciar el carrito del sitio). */
piru.alCrearPedido = (fn: () => void) => {
  alCrear.add(fn)
  return () => alCrear.delete(fn)
}

preparar()

export default function Page() {
  const { estado, local } = useLocal()
  const carta = useCarta()
  const horarios = useHorarios()
  const links = useLinks()
  carrito = useCarrito()

  useEffect(() => {
    if (estado === "listo" && local) {
      piru.local = {
        nombre: local.nombre,
        username: local.username,
        direccion: local.direccion,
        telefono: local.telefono,
        whatsapp: links.whatsapp,
        instagram: links.instagram,
        tiendaEstandar: links.tiendaEstandar,
        logo: local.logo,
        logoClaro: local.logoClaro,
        abierto: horarios.abierto,
        pausado: local.pausado,
        horario: horarios.texto,
        permiteProgramados: horarios.permiteProgramados,
        delivery: local.deliveryEnabled,
        takeAway: local.takeawayEnabled,
      }
      piru.carta = {
        secciones: carta.secciones.map((s) => ({ id: s.id, nombre: s.nombre, productos: s.productos.map(plano) })),
        productos: carta.productos.map(plano),
      }
      arrancar()
    } else if (estado === "error") {
      piru.error = true
      arrancar()
    }
  }, [estado, local, carta, horarios, links])

  // Si Piru no responde, el sitio arranca igual (sin carta: window.piru.carta queda vacío).
  useEffect(() => {
    const espera = window.setTimeout(() => {
      if (!piru.listo) piru.error = true
      arrancar()
    }, 8000)
    return () => window.clearTimeout(espera)
  }, [])

  const cantidad = carrito.count
  useEffect(() => {
    if (esperandoPedido && cantidad === 0) {
      esperandoPedido = false
      for (const fn of alCrear) {
        try {
          fn()
        } catch (e) {
          console.error(e)
        }
      }
    }
  }, [cantidad])

  const { variante, ...estilo } = DOCUMENTO.checkout as { variante?: CheckoutVariante } & CheckoutEstilo
  return <PiruCheckout variante={variante ?? "pasos"} estilo={estilo} />
}
`
