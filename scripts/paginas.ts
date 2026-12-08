/**
 * Páginas desde la terminal, sin navegador: baja el código de un sitio a una carpeta, lo sube como
 * borrador, lo compila, lo publica y vuelve a una versión anterior. Usa el canal de operador
 * (`/api/operador`, docs/PAGINAS_PROPIAS.md §14.1).
 *
 *   bun scripts/paginas.ts bajar sinatra [carpeta]      baja el borrador (por defecto a ./sitios-operador/sinatra)
 *   bun scripts/paginas.ts subir sinatra [carpeta]      sube la carpeta como borrador y la compila
 *   bun scripts/paginas.ts publicar sinatra             publica el borrador (queda como versión nueva)
 *   bun scripts/paginas.ts versiones sinatra            lista las versiones publicadas
 *   bun scripts/paginas.ts volver sinatra <versionId>   vuelve a publicar una versión anterior al instante
 *   bun scripts/paginas.ts guia sinatra [archivo.md]    baja la guía para Claude con datos y código reales
 *   bun scripts/paginas.ts assets sinatra [carpeta] [--limpiar]  sube <carpeta>/assets (lo que cambió);
 *                                                       --limpiar saca del borrador los que ya no están
 *
 * La clave sale de `OPERADOR_API_KEY` o de `~/.config/piru/operador-api-key` (nunca del repo).
 * `PIRU_API` cambia el backend (por defecto https://api.piru.app/api).
 *
 * `subir` usa el `borradorActualizadoAt` que guardó `bajar`: si alguien cambió el borrador en el
 * editor mientras tanto, el backend responde 409 y no se pisa nada (hay que volver a bajar).
 */
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

const API = (process.env.PIRU_API || 'https://api.piru.app/api').replace(/\/$/, '')
const META = '.piru-sitio.json'
const EXTENSIONES = ['.tsx', '.ts', '.css', '.html', '.js']

function clave(): string {
  const env = process.env.OPERADOR_API_KEY?.trim()
  if (env) return env
  const archivo = path.join(homedir(), '.config', 'piru', 'operador-api-key')
  if (existsSync(archivo)) return readFileSync(archivo, 'utf8').trim()
  salir('Falta la clave: definí OPERADOR_API_KEY o guardala en ~/.config/piru/operador-api-key')
}

function salir(mensaje: string): never {
  console.error(`✗ ${mensaje}`)
  process.exit(1)
}

async function pedir(metodo: string, ruta: string, cuerpo?: unknown) {
  const res = await fetch(`${API}/operador${ruta}`, {
    method: metodo,
    headers: { Authorization: `Bearer ${clave()}`, ...(cuerpo !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
  })
  const texto = await res.text()
  let json: any = null
  try {
    json = JSON.parse(texto)
  } catch {
    /* guía en markdown u error en texto */
  }
  if (!res.ok) {
    const problemas = Array.isArray(json?.problemas) ? json.problemas.map((p: any) => `\n  - ${p.archivo ?? ''}: ${p.mensaje ?? ''}`).join('') : ''
    const errores = Array.isArray(json?.errores) ? json.errores.map((e: any) => `\n  - ${typeof e === 'string' ? e : JSON.stringify(e)}`).join('') : ''
    salir(`${metodo} ${ruta} → ${res.status}: ${json?.error ?? json?.message ?? texto.slice(0, 300)}${problemas}${errores}`)
  }
  return { json, texto }
}

/** Todos los archivos de código de la carpeta, con paths relativos con `/`. */
function leerCarpeta(raiz: string): Record<string, string> {
  const archivos: Record<string, string> = {}
  const recorrer = (dir: string) => {
    for (const nombre of readdirSync(dir)) {
      // assets/ se sube aparte (`assets`): ahí un .ts puede ser un segmento de video, no código.
      if (nombre.startsWith('.') || nombre === 'node_modules' || (dir === raiz && nombre === 'assets')) continue
      const completo = path.join(dir, nombre)
      if (statSync(completo).isDirectory()) recorrer(completo)
      else if (EXTENSIONES.includes(path.extname(nombre))) archivos[path.relative(raiz, completo).split(path.sep).join('/')] = readFileSync(completo, 'utf8')
    }
  }
  recorrer(raiz)
  return archivos
}

async function compilar(sitio: string) {
  const { json } = await pedir('POST', `/sitios/${sitio}/build`)
  if (!json?.ok) {
    console.error('✗ El build falló:')
    for (const e of json?.errores ?? []) console.error(`  - ${typeof e === 'string' ? e : `${e.archivo ?? ''}:${e.linea ?? ''} ${e.mensaje ?? JSON.stringify(e)}`}`)
    process.exit(1)
  }
  for (const a of json.advertencias ?? []) console.warn(`  ! ${typeof a === 'string' ? a : JSON.stringify(a)}`)
  console.log(`✓ Compila (JS ${(json.jsBytes / 1024).toFixed(1)} KB, CSS ${(json.cssBytes / 1024).toFixed(1)} KB)`)
}

const [comando, sitio, extra] = process.argv.slice(2)
if (!comando || !sitio) {
  console.log(readFileSync(import.meta.path, 'utf8').split('*/')[0])
  process.exit(comando ? 1 : 0)
}
const carpeta = path.resolve(extra ?? path.join('sitios-operador', sitio))

switch (comando) {
  case 'bajar': {
    const { json } = await pedir('GET', `/sitios/${sitio}`)
    for (const [ruta, contenido] of Object.entries(json.borrador as Record<string, string>)) {
      const destino = path.join(carpeta, ...ruta.split('/'))
      mkdirSync(path.dirname(destino), { recursive: true })
      writeFileSync(destino, contenido)
    }
    writeFileSync(
      path.join(carpeta, META),
      JSON.stringify({ sitio: json.slug, id: json.id, url: json.url, borradorActualizadoAt: json.borradorActualizadoAt, versionPublicadaId: json.versionPublicadaId }, null, 2)
    )
    console.log(`✓ ${Object.keys(json.borrador).length} archivos de ${json.url} en ${carpeta}`)
    break
  }
  case 'subir': {
    const metaRuta = path.join(carpeta, META)
    if (!existsSync(metaRuta)) salir(`No hay ${META} en ${carpeta}: primero "bajar".`)
    const meta = JSON.parse(readFileSync(metaRuta, 'utf8'))
    const archivos = leerCarpeta(carpeta)
    const { json } = await pedir('PUT', `/sitios/${sitio}/borrador`, { archivos, borradorActualizadoAt: meta.borradorActualizadoAt })
    writeFileSync(metaRuta, JSON.stringify({ ...meta, borradorActualizadoAt: json.borradorActualizadoAt }, null, 2))
    console.log(`✓ Borrador guardado (${Object.keys(archivos).length} archivos). No está publicado todavía.`)
    await compilar(sitio)
    break
  }
  case 'compilar':
    await compilar(sitio)
    break
  case 'publicar': {
    const { json } = await pedir('POST', `/sitios/${sitio}/publicar`, {})
    for (const a of json.advertencias ?? []) console.warn(`  ! ${typeof a === 'string' ? a : JSON.stringify(a)}`)
    console.log(`✓ Publicado: ${json.url} (versión ${json.numero}, id ${json.versionId})`)
    break
  }
  case 'versiones': {
    const { json } = await pedir('GET', `/sitios/${sitio}/versiones`)
    const lista = Array.isArray(json) ? json : (json.versiones ?? json.data ?? [])
    for (const v of lista) console.log(`  id ${v.id}  ·  versión ${v.numero}  ·  ${v.createdAt}${v.publicada ? '  ← en vivo' : ''}`)
    break
  }
  case 'volver': {
    if (!extra || !/^\d+$/.test(extra)) salir('Uso: volver <sitio> <versionId> (los ids salen de "versiones")')
    await pedir('POST', `/sitios/${sitio}/versiones/${extra}/publicar`)
    console.log(`✓ Volvió a estar en vivo la versión con id ${extra}`)
    break
  }
  case 'assets': {
    // Sube lo que haya en <carpeta>/assets que no esté subido igual (mismo path y contenido).
    // Con --limpiar, saca del borrador los assets que ya no están en la carpeta.
    const limpiar = process.argv.includes('--limpiar')
    const raiz = path.join(carpeta, 'assets')
    if (!existsSync(raiz)) salir(`No hay carpeta assets/ en ${carpeta}`)
    const { json } = await pedir('GET', `/sitios/${sitio}`)
    const remotos = new Map<string, { id: number; sha: string }>((json.assets ?? []).map((a: any) => [a.path, { id: a.id, sha: a.sha }]))
    const locales: string[] = []
    const recorrer = (dir: string) => {
      for (const nombre of readdirSync(dir)) {
        if (nombre.startsWith('.')) continue
        const completo = path.join(dir, nombre)
        if (statSync(completo).isDirectory()) recorrer(completo)
        else locales.push(path.relative(carpeta, completo).split(path.sep).join('/'))
      }
    }
    recorrer(raiz)
    let subidos = 0
    for (const ruta of locales) {
      if (!/\.(png|jpe?g|webp|avif|gif|svg|woff2|mp4|webm)$/i.test(ruta)) {
        console.warn(`  ! ${ruta}: tipo no admitido (se saltea)`)
        continue
      }
      const bytes = readFileSync(path.join(carpeta, ...ruta.split('/')))
      const sha = new Bun.CryptoHasher('sha256').update(bytes).digest('hex')
      if (remotos.get(ruta)?.sha === sha) continue
      const form = new FormData()
      form.append('path', ruta)
      form.append('archivo', new Blob([bytes]), path.basename(ruta))
      const res = await fetch(`${API}/operador/sitios/${sitio}/assets`, { method: 'POST', headers: { Authorization: `Bearer ${clave()}` }, body: form })
      if (!res.ok) salir(`${ruta} → ${res.status}: ${(await res.text()).slice(0, 300)}`)
      subidos++
      console.log(`  ↑ ${ruta}`)
    }
    let sacados = 0
    if (limpiar)
      for (const [ruta, { id }] of remotos)
        if (!locales.includes(ruta)) {
          await pedir('DELETE', `/sitios/${sitio}/assets/${id}`)
          sacados++
          console.log(`  − ${ruta}`)
        }
    console.log(`✓ Assets: ${subidos} subidos, ${locales.length - subidos} ya estaban${limpiar ? `, ${sacados} sacados del borrador` : ''}`)
    break
  }
  case 'guia': {
    const { texto } = await pedir('GET', `/sitios/${sitio}/guia.md`)
    const destino = path.resolve(extra ?? `piru-paginas-${sitio}.md`)
    writeFileSync(destino, texto)
    console.log(`✓ Guía en ${destino}`)
    break
  }
  default:
    salir(`Comando desconocido: ${comando}`)
}
