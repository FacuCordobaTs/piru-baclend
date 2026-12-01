// src/lib/recompra-automatica.ts
//
// Recompra en piloto automático: el dueño elige un ritmo (N mensajes por día durante D días) y un
// presupuesto diario, y se olvida. Cada día, desde las 9, se arma sola la tanda del día con los
// clientes que más conviene y sale por el WhatsApp vinculado, repartida en el día. Reglas puras; la
// escritura vive en routes/recompra-tandas.ts.

import { LIMITE_DIARIO_VINCULADO } from './whatsapp-vinculado'

export type EstadoAutomatica = 'activa' | 'pausada' | 'terminada'

/** Los ritmos que se ofrecen de un toque. El dueño también puede elegir otro. */
export const RITMOS = [
  { porDia: 10, dias: 14 },
  { porDia: 20, dias: 7 },
  { porDia: 30, dias: 5 },
] as const

export const POR_DIA_MAXIMO = LIMITE_DIARIO_VINCULADO
export const DIAS_MAXIMO = 30
/** Desde qué hora (Argentina) se arma la tanda del día, y hasta cuál todavía conviene armarla. */
export const HORA_ARMADO_DESDE = 9
export const HORA_ARMADO_HASTA = 20

const MS_DIA = 24 * 60 * 60 * 1000
const OFFSET_AR = 3 * 60 * 60 * 1000

/** Fecha de hoy en Argentina, `YYYY-MM-DD`. */
export function fechaAr(ahora = Date.now()): string {
  return new Date(ahora - OFFSET_AR).toISOString().slice(0, 10)
}

export function horaAr(ahora = Date.now()): number {
  return new Date(ahora - OFFSET_AR).getUTCHours()
}

/** `fecha` + n días, en `YYYY-MM-DD`. */
export function sumarDias(fecha: string, n: number): string {
  return new Date(Date.parse(`${fecha}T12:00:00Z`) + n * MS_DIA).toISOString().slice(0, 10)
}

/** Días entre dos fechas `YYYY-MM-DD` (b − a). */
export function diasEntre(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / MS_DIA)
}

/**
 * Qué día empieza un plan activado ahora: hoy si todavía da el tiempo de mandar la tanda del día;
 * si no (de noche), mañana.
 */
export function inicioDelPlan(ahora = Date.now()): string {
  const hoy = fechaAr(ahora)
  return horaAr(ahora) < HORA_ARMADO_HASTA ? hoy : sumarDias(hoy, 1)
}

export interface PlanDia {
  inicio: string
  dias: number
  estado: EstadoAutomatica
  ultimoDiaArmado: string | null
}

/** Último día del plan (inclusive). */
export const finDelPlan = (p: Pick<PlanDia, 'inicio' | 'dias'>) => sumarDias(p.inicio, p.dias - 1)

/** El plan ya pasó su último día: se cierra solo. */
export function planVencido(p: Pick<PlanDia, 'inicio' | 'dias'>, ahora = Date.now()): boolean {
  return fechaAr(ahora) > finDelPlan(p)
}

/** Toca armar la tanda de hoy: plan activo, hoy dentro del plan, en horario y todavía no armada. */
export function tocaArmarHoy(p: PlanDia, ahora = Date.now()): boolean {
  if (p.estado !== 'activa') return false
  const hoy = fechaAr(ahora)
  if (hoy < p.inicio || hoy > finDelPlan(p)) return false
  const hora = horaAr(ahora)
  if (hora < HORA_ARMADO_DESDE || hora >= HORA_ARMADO_HASTA) return false
  return p.ultimoDiaArmado !== hoy
}

/** Cuántos mensajes nuevos se arman hoy: el ritmo, menos lo que quedó pendiente de días anteriores. */
export function cantidadDeHoy(porDia: number, pendientesDelPlan: number, elegibles: number): number {
  return Math.max(0, Math.min(porDia - pendientesDelPlan, elegibles))
}

export interface DiaCalendario {
  fecha: string
  /** pasado: ya terminó · hoy · futuro: todavía no llegó. */
  momento: 'pasado' | 'hoy' | 'futuro'
  enviados: number
  total: number
}

/**
 * El calendario que ve el dueño: un casillero por día del plan con lo que salió. Los mensajes se
 * cuentan el día que salieron (una tanda que se estiró al día siguiente suma en los dos).
 */
export function calendarioDelPlan(
  p: Pick<PlanDia, 'inicio' | 'dias'>,
  mensajes: Array<{ creadoEl: string; enviadoEl: string | null; descartado: boolean }>,
  ahora = Date.now(),
): DiaCalendario[] {
  const hoy = fechaAr(ahora)
  return Array.from({ length: p.dias }, (_, i) => {
    const fecha = sumarDias(p.inicio, i)
    const enviados = mensajes.filter((m) => m.enviadoEl === fecha).length
    const armados = mensajes.filter((m) => m.creadoEl === fecha && !m.descartado).length
    return {
      fecha,
      momento: fecha < hoy ? 'pasado' : fecha === hoy ? 'hoy' : 'futuro',
      enviados,
      total: Math.max(enviados, armados),
    } satisfies DiaCalendario
  })
}
