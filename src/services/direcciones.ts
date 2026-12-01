/**
 * Sugerencias de dirección para el checkout de Páginas.
 *
 * Los sitios de Páginas no pueden cargar Google Maps (la CSP sólo deja hablar con la API de Piru),
 * así que el autocompletado que en las tiendas propias hace el widget de Places lo resuelve el
 * backend con la clave del servidor (`GOOGLE_MAPS_API_KEY`):
 *
 *   1. Places API (New): `places:autocomplete` + `places/{id}`.
 *   2. Places API (legado): `place/autocomplete/json` + `place/details/json`.
 *   3. Geocoding: los resultados ya traen coordenadas, así que se eligen sin segundo pedido.
 *
 * Se prueba en ese orden y se recuerda el primero que la clave tiene habilitado, así un proyecto
 * de Google sin Places sigue sugiriendo direcciones con Geocoding en vez de romper el checkout.
 * El cliente nunca ve la clave ni el proveedor: recibe un `id` opaco y lo devuelve al elegir.
 */

export interface Punto {
  lat: number
  lng: number
}

export interface SugerenciaDireccion {
  /** Opaco para el cliente: `n:<placeId>`, `l:<placeId>` o `g:<n>` (Geocoding, ya con coordenadas). */
  id: string
  principal: string
  secundario: string
  /** Sólo las de Geocoding: ya vienen ubicadas y no hace falta `elegirDireccion`. */
  ubicacion?: DireccionUbicada
}

export interface DireccionUbicada {
  direccion: string
  lat: number
  lng: number
}

export type ResultadoSugerencias =
  | { success: true; data: SugerenciaDireccion[] }
  | { success: false; error: string }

export type ResultadoElegir = { success: true; data: DireccionUbicada } | { success: false; error: string }

type Proveedor = 'nuevo' | 'legado' | 'geocoding'
type Fetch = (input: string, init?: RequestInit) => Promise<Response>

export interface OpcionesDirecciones {
  apiKey?: string
  fetch?: Fetch
}

/** Radio del sesgo alrededor del local: una ciudad y alrededores. */
const RADIO_SESGO_METROS = 30_000
const MAX_SUGERENCIAS = 5

/** El proveedor que respondió la última vez. Se reinicia solo si deja de andar. */
let proveedorRecordado: Proveedor | null = null

export function reiniciarProveedorDirecciones() {
  proveedorRecordado = null
}

/** El proveedor no está habilitado para la clave: se pasa al siguiente. Distinto de "sin resultados". */
class ProveedorNoDisponible extends Error {}

function claveDe(opciones?: OpcionesDirecciones) {
  return opciones?.apiKey ?? process.env.GOOGLE_MAPS_API_KEY ?? ''
}

function fetchDe(opciones?: OpcionesDirecciones): Fetch {
  return opciones?.fetch ?? ((input, init) => fetch(input, init))
}

function normalizarSesion(sesion?: string | null) {
  const limpia = (sesion ?? '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64)
  return limpia.length >= 8 ? limpia : undefined
}

// ── Places API (New) ────────────────────────────────────────────────────────────────────────────

async function sugerirNuevo(texto: string, cerca: Punto | null, sesion: string | undefined, clave: string, f: Fetch) {
  const res = await f('https://places.googleapis.com/v1/places:autocomplete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': clave },
    body: JSON.stringify({
      input: texto,
      includedRegionCodes: ['ar'],
      languageCode: 'es',
      ...(sesion ? { sessionToken: sesion } : {}),
      ...(cerca
        ? { locationBias: { circle: { center: { latitude: cerca.lat, longitude: cerca.lng }, radius: RADIO_SESGO_METROS } } }
        : {}),
    }),
  })
  if (res.status === 403 || res.status === 401) throw new ProveedorNoDisponible()
  const data = (await res.json().catch(() => null)) as {
    error?: { status?: string }
    suggestions?: Array<{
      placePrediction?: {
        placeId?: string
        text?: { text?: string }
        structuredFormat?: { mainText?: { text?: string }; secondaryText?: { text?: string } }
      }
    }>
  } | null
  if (data?.error?.status === 'PERMISSION_DENIED') throw new ProveedorNoDisponible()
  if (!res.ok) throw new Error(`places:autocomplete ${res.status}`)
  return (data?.suggestions ?? []).flatMap((s): SugerenciaDireccion[] => {
    const p = s.placePrediction
    if (!p?.placeId) return []
    const principal = p.structuredFormat?.mainText?.text ?? p.text?.text ?? ''
    if (!principal) return []
    return [{ id: `n:${p.placeId}`, principal, secundario: p.structuredFormat?.secondaryText?.text ?? '' }]
  })
}

async function elegirNuevo(placeId: string, sesion: string | undefined, clave: string, f: Fetch): Promise<DireccionUbicada | null> {
  const qs = new URLSearchParams({ languageCode: 'es', ...(sesion ? { sessionToken: sesion } : {}) })
  const res = await f(`https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}?${qs}`, {
    headers: { 'X-Goog-Api-Key': clave, 'X-Goog-FieldMask': 'formattedAddress,location' },
  })
  if (res.status === 403 || res.status === 401) throw new ProveedorNoDisponible()
  if (!res.ok) return null
  const data = (await res.json().catch(() => null)) as {
    formattedAddress?: string
    location?: { latitude?: number; longitude?: number }
  } | null
  const lat = data?.location?.latitude
  const lng = data?.location?.longitude
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null
  return { direccion: data?.formattedAddress?.trim() || '', lat: lat as number, lng: lng as number }
}

// ── Places API (legado) ─────────────────────────────────────────────────────────────────────────

async function sugerirLegado(texto: string, cerca: Punto | null, sesion: string | undefined, clave: string, f: Fetch) {
  const qs = new URLSearchParams({
    input: texto,
    key: clave,
    components: 'country:ar',
    types: 'address',
    language: 'es',
    ...(sesion ? { sessiontoken: sesion } : {}),
    ...(cerca ? { location: `${cerca.lat},${cerca.lng}`, radius: String(RADIO_SESGO_METROS) } : {}),
  })
  const res = await f(`https://maps.googleapis.com/maps/api/place/autocomplete/json?${qs}`)
  const data = (await res.json().catch(() => null)) as {
    status?: string
    predictions?: Array<{
      place_id?: string
      description?: string
      structured_formatting?: { main_text?: string; secondary_text?: string }
    }>
  } | null
  if (data?.status === 'REQUEST_DENIED') throw new ProveedorNoDisponible()
  if (data?.status !== 'OK' && data?.status !== 'ZERO_RESULTS') throw new Error(`place/autocomplete ${data?.status}`)
  return (data?.predictions ?? []).flatMap((p): SugerenciaDireccion[] => {
    if (!p.place_id) return []
    const principal = p.structured_formatting?.main_text ?? p.description ?? ''
    if (!principal) return []
    return [{ id: `l:${p.place_id}`, principal, secundario: p.structured_formatting?.secondary_text ?? '' }]
  })
}

async function elegirLegado(placeId: string, sesion: string | undefined, clave: string, f: Fetch): Promise<DireccionUbicada | null> {
  const qs = new URLSearchParams({
    place_id: placeId,
    key: clave,
    fields: 'formatted_address,geometry',
    language: 'es',
    ...(sesion ? { sessiontoken: sesion } : {}),
  })
  const res = await f(`https://maps.googleapis.com/maps/api/place/details/json?${qs}`)
  const data = (await res.json().catch(() => null)) as {
    status?: string
    result?: { formatted_address?: string; geometry?: { location?: { lat?: number; lng?: number } } }
  } | null
  if (data?.status === 'REQUEST_DENIED') throw new ProveedorNoDisponible()
  const lat = data?.result?.geometry?.location?.lat
  const lng = data?.result?.geometry?.location?.lng
  if (data?.status !== 'OK' || !Number.isFinite(lat) || !Number.isFinite(lng)) return null
  return { direccion: data?.result?.formatted_address?.trim() || '', lat: lat as number, lng: lng as number }
}

// ── Geocoding (red de seguridad) ────────────────────────────────────────────────────────────────

/** "Espora 811, S3000 Santa Fe, Argentina" → principal "Espora 811", secundario "Santa Fe, Argentina". */
export function partirDireccion(formateada: string): { principal: string; secundario: string } {
  const partes = formateada.split(',').map((p) => p.trim()).filter(Boolean)
  const principal = partes.shift() ?? formateada
  const secundario = partes
    .map((p) => p.replace(/^[A-Z]?\d{4}[A-Z]{0,3}\s+/i, ''))
    .filter(Boolean)
    .join(', ')
  return { principal, secundario }
}

async function sugerirGeocoding(texto: string, cerca: Punto | null, clave: string, f: Fetch) {
  const qs = new URLSearchParams({
    address: texto,
    key: clave,
    components: 'country:AR',
    language: 'es',
    ...(cerca ? { bounds: `${cerca.lat - 0.25},${cerca.lng - 0.25}|${cerca.lat + 0.25},${cerca.lng + 0.25}` } : {}),
  })
  const res = await f(`https://maps.googleapis.com/maps/api/geocode/json?${qs}`)
  const data = (await res.json().catch(() => null)) as {
    status?: string
    results?: Array<{ formatted_address?: string; geometry?: { location?: { lat?: number; lng?: number } } }>
  } | null
  if (data?.status === 'REQUEST_DENIED') throw new ProveedorNoDisponible()
  if (data?.status !== 'OK' && data?.status !== 'ZERO_RESULTS') throw new Error(`geocode ${data?.status}`)
  return (data?.results ?? []).flatMap((r, i): SugerenciaDireccion[] => {
    const lat = r.geometry?.location?.lat
    const lng = r.geometry?.location?.lng
    const direccion = r.formatted_address?.trim()
    if (!direccion || !Number.isFinite(lat) || !Number.isFinite(lng)) return []
    return [{ id: `g:${i}`, ...partirDireccion(direccion), ubicacion: { direccion, lat: lat as number, lng: lng as number } }]
  })
}

// ── API del servicio ────────────────────────────────────────────────────────────────────────────

const ORDEN: Proveedor[] = ['nuevo', 'legado', 'geocoding']

/** Sugerencias para lo que el cliente va escribiendo, sesgadas a la ciudad del local. */
export async function sugerirDirecciones(
  texto: string,
  cerca: Punto | null,
  sesion?: string | null,
  opciones?: OpcionesDirecciones,
): Promise<ResultadoSugerencias> {
  const clave = claveDe(opciones)
  if (!clave) return { success: false, error: 'No podemos buscar direcciones en este momento.' }
  const limpio = texto.trim().slice(0, 120)
  if (limpio.length < 3) return { success: true, data: [] }
  const f = fetchDe(opciones)
  const token = normalizarSesion(sesion)
  const orden = proveedorRecordado ? [proveedorRecordado, ...ORDEN.filter((p) => p !== proveedorRecordado)] : ORDEN

  for (const proveedor of orden) {
    try {
      const data =
        proveedor === 'nuevo'
          ? await sugerirNuevo(limpio, cerca, token, clave, f)
          : proveedor === 'legado'
            ? await sugerirLegado(limpio, cerca, token, clave, f)
            : await sugerirGeocoding(limpio, cerca, clave, f)
      proveedorRecordado = proveedor
      return { success: true, data: data.slice(0, MAX_SUGERENCIAS) }
    } catch (error) {
      if (proveedorRecordado === proveedor) proveedorRecordado = null
      if (!(error instanceof ProveedorNoDisponible)) console.warn('[direcciones] sugerencias:', (error as Error).message)
    }
  }
  return { success: false, error: 'No pudimos buscar la dirección. Probá de nuevo.' }
}

/** Coordenadas y dirección completa de una sugerencia de Places. */
export async function elegirDireccion(
  id: string,
  sesion?: string | null,
  opciones?: OpcionesDirecciones,
): Promise<ResultadoElegir> {
  const clave = claveDe(opciones)
  if (!clave) return { success: false, error: 'No podemos ubicar direcciones en este momento.' }
  const [tipo, ...resto] = id.split(':')
  const placeId = resto.join(':').trim()
  if ((tipo !== 'n' && tipo !== 'l') || !/^[A-Za-z0-9_-]{10,300}$/.test(placeId)) {
    return { success: false, error: 'Elegí una dirección de la lista.' }
  }
  const f = fetchDe(opciones)
  const token = normalizarSesion(sesion)
  try {
    const ubicada = tipo === 'n'
      ? await elegirNuevo(placeId, token, clave, f)
      : await elegirLegado(placeId, token, clave, f)
    if (!ubicada) return { success: false, error: 'No pudimos ubicar esa dirección. Elegí otra o escribila completa.' }
    return { success: true, data: ubicada }
  } catch (error) {
    if (!(error instanceof ProveedorNoDisponible)) console.warn('[direcciones] elegir:', (error as Error).message)
    return { success: false, error: 'No pudimos ubicar esa dirección. Probá de nuevo.' }
  }
}
