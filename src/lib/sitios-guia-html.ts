import { CARPETA_GENERADA, ENTRADA_HTML } from './sitios-html'
import { LIMITES, TIPOS_ASSET, type Borrador } from './sitios-reglas'

/**
 * Guía para la IA de un proyecto de Páginas hecho en HTML (docs/PAGINAS_PROPIAS.md §5.3 y §16).
 *
 * La lee la IA con la que el dueño edita su sitio (Antigravity, Cursor, Claude, ChatGPT…). Sale en
 * dos formas: con el código (el `.md` que se descarga en el editor de código, para una IA de chat)
 * y sin el código (el `AGENTS.md` que va dentro del `.zip` del proyecto, para un agente que ya tiene
 * los archivos). Describe `window.piru` y el orden de los scripts: si cambia `PAGINA` en
 * `sitios-html.ts`, cambia esta guía.
 */

export type DatosGuiaHtml = {
  nombre: string
  username: string
  productos: Record<string, unknown>[]
  assets: string[]
  archivos: Borrador
}

const pesos = (v: unknown) => `$${Number(v).toLocaleString('es-AR', { maximumFractionDigits: 2 })}`

const resumir = (p: Record<string, unknown>) => {
  const opciones = (lista: unknown) =>
    Array.isArray(lista) && lista.length ? lista.map((o) => `${(o as Record<string, unknown>).nombre} (${pesos((o as Record<string, unknown>).precio)})`).join(', ') : null
  return [
    `- **${p.nombre}** (id ${p.id}, ${p.categoria ?? 'sin categoría'}): ${pesos(p.precio)}`,
    opciones(p.variantes) && `  - variantes: ${opciones(p.variantes)}`,
    opciones(p.variantesSecundarias) && `  - opciones que suman: ${opciones(p.variantesSecundarias)}`,
    opciones(p.agregados) && `  - extras: ${opciones(p.agregados)}`,
  ]
    .filter(Boolean)
    .join('\n')
}

const lenguaje = (path: string) => (path.endsWith('.html') ? 'html' : path.endsWith('.css') ? 'css' : path.endsWith('.js') ? 'js' : 'ts')

const valla = (texto: string) => '`'.repeat(Math.max(3, ...[...texto.matchAll(/`+/g)].map((m) => m[0].length + 1)))

export function generarGuiaHtml(datos: DatosGuiaHtml, opciones: { conCodigo: boolean }): string {
  const archivos = Object.entries(datos.archivos).sort(([a], [b]) => (a === ENTRADA_HTML ? -1 : b === ENTRADA_HTML ? 1 : a.localeCompare(b)))
  const kb = (texto: string) => `${Math.max(1, Math.round(new TextEncoder().encode(texto).byteLength / 1000))} KB`
  const listaArchivos = archivos.map(([path, texto]) => `- \`${path}\` (${kb(texto)})`).join('\n')
  const adaptador = archivos.find(([path, texto]) => path.endsWith('.js') && /window\.piru\b/.test(texto) && /piru\.pedir\(/.test(texto))?.[0]
  const sitio = `https://${datos.username}.piru.app`

  return `# Sitio de ${datos.nombre} en Piru — guía para la IA

Este proyecto es la tienda online de **${datos.nombre}**, publicada en ${sitio} con **Piru Páginas**. El dueño la diseña y la edita con una IA (por ejemplo Antigravity). Esta guía es para esa IA: leela entera antes de cambiar algo.

Es un sitio **hecho en HTML, CSS y JavaScript comunes** (sin React ni build): \`${ENTRADA_HTML}\`, sus hojas de estilo, sus scripts y la carpeta \`assets/\`. Podés cambiar el diseño, los textos, las animaciones y el código como quieras. Lo único que no es del sitio es **la venta**: la carta (productos, precios, opciones, stock), el checkout (datos del cliente, entrega, pago) y el pedido los pone Piru a través de \`window.piru\` (sección 2).

${adaptador ? `> **Este proyecto ya está conectado con Piru en \`${adaptador}\`.** Leelo primero: ahí se traduce la carta de Piru al formato del sitio y se manda el pedido al checkout. Si cambiás cómo el sitio guarda sus productos o su carrito, actualizalo ahí. Los cambios marcados con \`// Piru:\` en el resto del código son los enganches con Piru: conservalos.\n` : '> Este proyecto todavía no usa `window.piru`: para que se pueda pedir, el botón de compra tiene que llamar a `window.piru.pedir()` (sección 2).\n'}
## 1. Cómo corre el proyecto en Piru

Piru no sirve \`${ENTRADA_HTML}\` tal cual: lo lee y arma la página así (es como abrirlo en el navegador, con estas diferencias):

1. **\`<head>\`**: el \`<title>\` y los \`<meta name>\` se copian. Cada \`<link rel="stylesheet">\` propio y cada \`<style>\` pasan al CSS del sitio, en orden. Google Fonts por \`<link>\` o \`@import\` funciona. Lo demás (\`preload\`, \`preconnect\`, \`icon\`) lo ignora: el ícono y la imagen para compartir se eligen en Páginas → Ajustes.
2. **\`<body>\`**: su HTML se pone en la página tal cual (con las clases y atributos de \`<html>\` y \`<body>\`). Después de tu HTML, Piru agrega una línea al pie («Pedidos por Piru») y su checkout, que se abre encima de todo.
3. **Scripts**, en este orden: primero los del \`<head>\` (apenas carga), después —**cuando ya llegó la carta de Piru**— los del \`<body>\` y al final los \`defer\`/\`async\`, cada grupo en el orden del HTML. Recién entonces se disparan \`DOMContentLoaded\` y \`load\`. Así cualquier script ya puede leer \`window.piru.carta\`.
4. **Cada script corre por separado**: las variables de primer nivel (\`var\`, \`let\`, \`const\`, \`function\`) de un archivo **no** se ven desde otro. Para compartir algo entre archivos, ponelo en \`window\` (\`window.MI_CONFIG = …\`). \`this\` es \`window\`.
5. **Assets**: toda ruta escrita como \`assets/…\` (también \`./assets/…\` o \`../assets/…\`) en el HTML, el CSS o el JS se reemplaza por la URL del archivo subido. Por eso:
   - escribí la ruta **completa y literal** (\`"./assets/img/logo.png"\`); una ruta armada por partes (\`"assets/" + nombre + ".png"\`) no se reemplaza y queda rota;
   - el código ve la URL final (\`/_piru/a/3f9c….png\`), no el nombre: no compares por partes del nombre (\`url.includes("logo")\`); compará contra la misma ruta escrita completa;
   - la extensión se conserva, así que \`url.endsWith(".mp4")\` sí sirve.
6. En el CSS, \`url(...)\` es relativo a la hoja (\`styles/main.css\` usa \`url("../assets/fonts/x.woff2")\`).

## 2. \`window.piru\`: la carta y el pedido

Está disponible desde que corren los scripts del \`<body>\` y los \`defer\`.

\`\`\`ts
window.piru = {
  listo: boolean            // llegó la carta
  error?: true              // Piru no respondió (en 8 s): carta vacía; el sitio tiene que seguir andando
  volvioDePagar: boolean    // volvió de Mercado Pago con el pedido hecho (vaciá tu carrito)
  local: {
    nombre, username, direccion, telefono, whatsapp, instagram, tiendaEstandar, logo, logoClaro,
    abierto: boolean, pausado: boolean, horario: string /* "Abierto · hasta las 23:30" */,
    permiteProgramados: boolean, delivery: boolean, takeAway: boolean
  }
  carta: {
    secciones: { id: string; nombre: string; productos: Producto[] }[]   // en el orden del local
    productos: Producto[]
  }
  pedir(items: Item[]): { ok: true } | { ok: false; errores: { indice: number; motivo: string }[] }
  alCrearPedido(fn: () => void): () => void   // avisa cuando el checkout creó el pedido
  precio(item: Item): number | null            // precio de una unidad, con las reglas del checkout
  formatPesos(valor: number): string           // "$12.500"
}

type Opcion = { id: number; nombre: string; precio: number }
type Producto = {
  id: number; nombre: string; descripcion: string | null; categoria: string | null
  imagenUrl: string | null; fotos: string[]
  precio: number; precioFinal: number; descuento: number /* % */; disponible: boolean
  variantes: Opcion[]; tituloVariantes: string                       // se elige una; su precio REEMPLAZA al del producto
  variantesSecundarias: Opcion[]; tituloVariantesSecundarias: string // se elige una; su precio SE SUMA
  gruposVariantesExtra: { grupo: number; titulo: string; opciones: Opcion[] }[] // una por grupo; SE SUMA
  agregados: Opcion[]                                                // extras: se eligen varios; SE SUMAN
  agregadosPrimarios: Opcion[]; tituloAgregadosPrimarios: string
  agregadosSecundarios: Opcion[]; tituloAgregadosSecundarios: string
  ingredientes: { id: number; nombre: string }[]                    // se pueden sacar ("sin …")
  permiteNota: boolean; tituloNota: string
}
type Item = {
  productoId: number; cantidad?: number
  varianteId?: number            // obligatoria si el producto tiene variantes
  varianteSecundariaId?: number  // obligatoria si tiene variantes secundarias
  variantesExtraIds?: number[]   // una por grupo extra
  agregados?: number[]; ingredientesExcluidos?: number[]
  nota?: string                  // sólo si permiteNota; si no, se descarta
}
\`\`\`

- **\`pedir(items)\` es la única forma de vender.** Reemplaza el pedido de Piru por esos ítems y abre el checkout de Piru, que pide entrega (delivery o take away), nombre, celular, dirección, piso/depto, notas, horario y medio de pago, calcula el envío, crea el pedido en el panel del local y lo manda a su WhatsApp. **No armes un formulario propio de datos, envío ni pago, ni mandes pedidos por \`wa.me\`**: no llegarían al panel. Los motivos de error son \`requires-options\` (falta elegir una variante), \`unavailable\` (sin stock o la opción no existe) o \`cargando\`.
- **Precios, productos, opciones y stock salen de \`piru.carta\`**: nunca los escribas fijos en el código. El dueño los cambia desde el panel de Piru y el sitio se actualiza solo. Lo que sí es del diseño: fotos, nombres para mostrar, textos, orden y estilo.
- Cuando el checkout termina, llama a \`alCrearPedido\`: vaciá ahí el carrito del sitio. Si \`volvioDePagar\` es \`true\`, también.
- Si \`piru.error\` es \`true\` o \`piru.carta.productos\` está vacío, mostrá el sitio igual (con un aviso o tu carta propia).

### El checkout

Lo dibuja Piru y no se puede reemplazar ni rellenar desde el sitio (el sitio no ve los datos del cliente). Sólo se eligen su forma y sus colores con \`<meta>\` en el \`<head>\`:

\`\`\`html
<meta name="piru:checkout-variante" content="pasos" />   <!-- pasos | hoja | pagina -->
<meta name="piru:checkout-acento" content="#FF6900" />    <!-- botones y selección -->
<meta name="piru:checkout-texto" content="#0A0A0A" />
<meta name="piru:checkout-superficie" content="#FFFFFF" />
<meta name="piru:checkout-linea" content="#E6E6E6" />
<meta name="piru:checkout-radio" content="14" />           <!-- px, 0 a 32 -->
<meta name="piru:checkout-fuente" content="'Space Grotesk', sans-serif" />
<meta name="piru:checkout-confirmar" content="Confirmar pedido" />
\`\`\`

## 3. Lo que no funciona (seguridad del sitio)

El sitio corre con una política de seguridad estricta. Si algo de esto aparece, el sitio no se publica o esa parte no anda:

- **Scripts de otros sitios** (\`<script src="https://cdn…">\`): copiá el archivo al proyecto y usalo con \`src="./…"\`. Tampoco \`<script type="module">\`, \`import\`/\`export\` ni \`import()\`: usá scripts comunes.
- **Eventos escritos en el HTML** (\`onclick="…"\`, \`onload="…"\`) y links \`href="javascript:…"\`: usá \`addEventListener\` en el JS.
- **\`eval\`, \`new Function\`, \`setTimeout("código")\`**.
- **Conexiones a otros sitios** (\`fetch\`, XHR, WebSocket): sólo al mismo sitio. Las fotos pueden venir del proyecto o de images.piru.app; videos, igual. Iframes: sólo Google Maps.
- **Formularios que se envían**: interceptá el \`submit\` con \`preventDefault()\` (por ejemplo, para abrir WhatsApp con un mensaje).
- **Assets**: sólo ${Object.keys(TIPOS_ASSET).join(', ')} (hasta ${LIMITES.assetBytes / 1_000_000} MB cada uno, ${LIMITES.assets} en total). **Videos en .mp4 o .webm** (HLS, .m3u8, no). Fuentes propias en .woff2.
- **Tamaño**: hasta ${LIMITES.archivos} archivos de código (.html, .css, .js) y ${LIMITES.codigoBytes / 1_000_000} MB entre todos; el JS final, ${LIMITES.jsGzipBytes / 1000} KB comprimido. La carpeta \`${CARPETA_GENERADA}/\` es de Piru: no la uses.
- \`localStorage\` y \`sessionStorage\` funcionan (no guardes ahí datos del cliente: los pide el checkout).

## 4. Archivos del proyecto

${listaArchivos}

Assets subidos (${datos.assets.length}): ${datos.assets.length ? datos.assets.map((a) => `\`${a}\``).join(', ') : 'ninguno todavía'}.

${opciones.conCodigo ? `El código completo está en la sección 7.` : `Los archivos están en esta carpeta: trabajá sobre ellos.`}

## 5. La carta de ${datos.nombre} hoy

Es lo que hoy devuelve \`window.piru.carta\` (resumido). Sirve para entender el menú; en el código leela siempre de \`window.piru.carta\`.

${datos.productos.map(resumir).join('\n') || '- (todavía no tiene productos)'}

## 6. Cómo entregar los cambios

Hay dos formas; el dueño las sube en Páginas (pages.piru.app) → su sitio → **Código** → **Diseñar con IA** → «Subí lo que te devolvió». Antes de aplicarlas se revisan con las reglas de la sección 3 y se ven en la vista previa; recién se publican cuando el dueño toca **Publicar**.

**A. El proyecto entero en un \`.zip\`** (lo más simple si trabajás sobre los archivos): \`${ENTRADA_HTML}\` en la raíz (o dentro de una sola carpeta), con sus \`.css\`, \`.js\` y \`assets/\`. Se reemplazan los archivos que vienen y se suben los assets nuevos; los archivos que no vienen quedan como estaban.

**B. Un archivo \`cambios-piru.md\`** con sólo lo que cambia, con estas marcas (cada una en su línea):

${valla('````')}md
<!-- piru:resumen -->
Una o dos frases para el dueño: qué cambiaste.

<!-- piru:archivo styles/main.css -->
${'```'}css
/* el archivo COMPLETO */
${'```'}

<!-- piru:reemplazar js/app.js -->
${'```'}
<<<<<<< BUSCAR
el texto exacto que hoy está en el archivo (unas líneas, sin cambiar espacios)
=======
el texto nuevo
>>>>>>> FIN
${'```'}

<!-- piru:borrar js/viejo.js -->
${valla('````')}

- \`piru:archivo RUTA\`: el archivo **completo**. Para archivos grandes (más de 100 KB, como un JS de varios miles de líneas) usá \`piru:reemplazar\`.
- \`piru:reemplazar RUTA\`: uno o más bloques BUSCAR/FIN. El texto de BUSCAR tiene que aparecer **una sola vez** en el archivo; si no, el cambio no se aplica y se avisa.
- \`piru:borrar RUTA\`: borra un archivo (\`${ENTRADA_HTML}\` no).
${
  opciones.conCodigo
    ? `
## 7. El código actual

${archivos.map(([path, texto]) => `### \`${path}\`\n\n${valla(texto)}${lenguaje(path)}\n${texto.replace(/\n$/, '')}\n${valla(texto)}`).join('\n\n')}
`
    : ''
}`
}
