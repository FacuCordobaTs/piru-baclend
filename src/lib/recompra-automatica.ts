// src/lib/recompra-automatica.ts
//
// Recompra en piloto automático: el dueño elige un ritmo (N mensajes por día durante D días) y un
// presupuesto diario, y se olvida. Cada día, desde las 9, se arma sola la tanda del día con los
// clientes que más conviene y sale por el WhatsApp vinculado, repartida en el día. Reglas puras; la
// escritura vive en routes/recompra-tandas.ts.

import { LIMITE_DIARIO_VINCULADO } from './whatsapp-vinculado'
import {
  opcionesDeTexto,
  planificarTanda,
  textoEditable,
  type Angulo,
  type LocalTanda,
  type MensajeFijo,
  type MensajePlanificado,
  type OpcionTexto,
  type PerfilTanda,
  type ProductoTanda,
} from './recompra-tandas'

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

// ─── Los mensajes del plan, antes de activarlo ──────────────────────────────────────────────────
//
// Antes de activar, el dueño ve los mensajes de cada día y puede cambiar cualquiera. Lo que deja es
// el guion del plan: por día, a quién y con qué texto. El día que le toca, esos clientes entran
// primero (si siguen siendo elegibles: el que pidió en el medio ya no recibe nada) y salen con su
// texto; el beneficio se decide ese día y se completa donde está la marca.

/** Largo máximo del texto de un mensaje (sin el link). */
export const TEXTO_GUION_MAXIMO = 1200

export interface MensajeGuion {
  /** Cliente. */
  c: number
  /** Ángulo con el que se escribió (decide qué deja armado el link). */
  a: Angulo
  /** Texto sin el link, con la marca del beneficio. */
  t: string
}

/** El guion guardado en `recompra_automatica.guion`: `dias[i]` es el día `inicio + i`. */
export interface GuionPlan {
  v: 1
  dias: MensajeGuion[][]
}

/** Los mensajes fijos del día `fecha` de un plan, por cliente. */
export function fijosDelDia(
  plan: { inicio: string; guion: unknown },
  fecha: string,
): Map<number, MensajeFijo> {
  const guion = plan.guion as GuionPlan | null
  const dia = guion?.v === 1 && Array.isArray(guion.dias) ? guion.dias[diasEntre(plan.inicio, fecha)] : null
  const mapa = new Map<number, MensajeFijo>()
  for (const m of Array.isArray(dia) ? dia : []) {
    if (m && Number.isInteger(m.c) && typeof m.t === 'string' && m.t.trim()) {
      mapa.set(m.c, { angulo: m.a, texto: m.t.slice(0, TEXTO_GUION_MAXIMO) })
    }
  }
  return mapa
}

export interface DiaVistaPrevia {
  fecha: string
  mensajes: Array<{ m: MensajePlanificado; texto: string; opciones: OpcionTexto[] }>
}

/**
 * Cómo saldría el plan si se activa ahora: día por día, los clientes que tocarían y su mensaje.
 * Un cliente aparece en un solo día. Si la base no alcanza, los últimos días quedan más cortos (y el
 * día que llegan se completan con los que se vuelvan elegibles).
 */
export function vistaPreviaDelPlan(params: {
  elegibles: PerfilTanda[]
  porDia: number
  dias: number
  inicio: string
  presupuestoPorDia: number
  local: LocalTanda
  productos: Map<number, ProductoTanda>
  semilla: number
}): DiaVistaPrevia[] {
  let restantes = params.elegibles
  return Array.from({ length: params.dias }, (_, i) => {
    const fecha = sumarDias(params.inicio, i)
    // Mediodía de Argentina de ese día: el ángulo "su día" depende del día de la semana.
    const ahora = Date.parse(`${fecha}T12:00:00-03:00`)
    const plan = restantes.length
      ? planificarTanda({
        elegibles: restantes,
        cantidad: params.porDia,
        presupuesto: params.presupuestoPorDia,
        local: params.local,
        productos: params.productos,
        semilla: params.semilla + i * 104_729,
        ahora,
      })
      : []
    const usados = new Set(plan.map((m) => m.perfil.cliente.id))
    restantes = restantes.filter((p) => !usados.has(p.cliente.id))
    return {
      fecha,
      mensajes: plan.map((m, j) => ({
        m,
        texto: textoEditable(m),
        opciones: opcionesDeTexto({
          m,
          local: params.local,
          productos: params.productos,
          ahora,
          semilla: params.semilla + i * 7919 + j * 31,
        }),
      })),
    }
  })
}
