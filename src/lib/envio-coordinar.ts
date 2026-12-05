/**
 * «Coordinar el envío»: pedidos de delivery fuera de todas las zonas pero en la misma ciudad.
 *
 * Algunos locales no dibujan zonas en barrios donde el envío se acuerda caso por caso (zonas
 * rojas, lejos, etc.). Con `restaurante.envio_coordinar_fuera_zona` prendido, una dirección que
 * no cae en ninguna zona pero está dentro del radio de la ciudad (`envio_coordinar_radio_km`,
 * medido desde la dirección del local) se acepta con envío $0 en el total y el pedido queda
 * marcado `pedido_unificado.envio_a_coordinar`: el local le pasa el precio por WhatsApp.
 *
 * Sin la ubicación del local guardada no se puede saber si es la misma ciudad: no se acepta.
 */

export const RADIO_COORDINAR_KM_DEFECTO = 15
export const RADIO_COORDINAR_KM_MAX = 60

type Punto = { lat: number; lng: number }

/** Distancia en km entre dos puntos (haversine). */
export function distanciaKm(a: Punto, b: Punto): number {
  const rad = (g: number) => (g * Math.PI) / 180
  const dLat = rad(b.lat - a.lat)
  const dLng = rad(b.lng - a.lng)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)))
}

export type LocalCoordinar = {
  envioCoordinarFueraZona: boolean | null
  envioCoordinarRadioKm: number | null
  direccionLat: string | number | null
  direccionLng: string | number | null
}

/** ¿Una dirección fuera de todas las zonas puede pedir con «Coordinar el envío»? */
export function puedeCoordinarEnvio(local: LocalCoordinar | null | undefined, punto: Punto): boolean {
  if (!local?.envioCoordinarFueraZona) return false
  const lat = Number(local.direccionLat)
  const lng = Number(local.direccionLng)
  if (local.direccionLat == null || local.direccionLng == null || !Number.isFinite(lat) || !Number.isFinite(lng)) return false
  if (!Number.isFinite(punto.lat) || !Number.isFinite(punto.lng)) return false
  const radio = Math.min(RADIO_COORDINAR_KM_MAX, Math.max(1, Number(local.envioCoordinarRadioKm) || RADIO_COORDINAR_KM_DEFECTO))
  return distanciaKm({ lat, lng }, punto) <= radio
}

/** Lo que se muestra donde iría el nombre de la zona (checkout, WhatsApp, Mercado Pago). */
export const ZONA_NOMBRE_COORDINAR = 'Coordinar el envío'
