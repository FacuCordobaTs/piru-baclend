import { describe, expect, test } from 'bun:test'
import {
  calendarioDelPlan, cantidadDeHoy, diasEntre, fechaAr, finDelPlan, inicioDelPlan, planVencido, sumarDias, tocaArmarHoy,
} from './recompra-automatica'

const ar = (fechaHora: string) => Date.parse(`${fechaHora}:00-03:00`)

describe('fechas en Argentina', () => {
  test('la fecha cambia a la medianoche de Argentina, no de UTC', () => {
    expect(fechaAr(ar('2026-12-01T23:30'))).toBe('2026-12-01')
    expect(fechaAr(ar('2026-12-02T00:10'))).toBe('2026-12-02')
  })
  test('sumar días y contar entre fechas', () => {
    expect(sumarDias('2026-12-30', 3)).toBe('2027-01-02')
    expect(diasEntre('2026-12-01', '2026-12-14')).toBe(13)
  })
  test('un plan de 7 días que empieza el 1 termina el 7', () => {
    expect(finDelPlan({ inicio: '2026-12-01', dias: 7 })).toBe('2026-12-07')
    expect(planVencido({ inicio: '2026-12-01', dias: 7 }, ar('2026-12-07T21:00'))).toBe(false)
    expect(planVencido({ inicio: '2026-12-01', dias: 7 }, ar('2026-12-08T09:00'))).toBe(true)
  })
})

test('activado de día empieza hoy; de noche, mañana', () => {
  expect(inicioDelPlan(ar('2026-12-01T08:00'))).toBe('2026-12-01')
  expect(inicioDelPlan(ar('2026-12-01T15:00'))).toBe('2026-12-01')
  expect(inicioDelPlan(ar('2026-12-01T21:00'))).toBe('2026-12-02')
})

describe('tocaArmarHoy', () => {
  const plan = { inicio: '2026-12-01', dias: 7, estado: 'activa' as const, ultimoDiaArmado: null }
  test('desde las 9, una vez por día', () => {
    expect(tocaArmarHoy(plan, ar('2026-12-01T08:59'))).toBe(false)
    expect(tocaArmarHoy(plan, ar('2026-12-01T09:00'))).toBe(true)
    expect(tocaArmarHoy({ ...plan, ultimoDiaArmado: '2026-12-01' }, ar('2026-12-01T12:00'))).toBe(false)
    expect(tocaArmarHoy({ ...plan, ultimoDiaArmado: '2026-12-01' }, ar('2026-12-02T09:20'))).toBe(true)
  })
  test('no arma muy tarde, fuera del plan ni pausado', () => {
    expect(tocaArmarHoy(plan, ar('2026-12-01T20:30'))).toBe(false)
    expect(tocaArmarHoy(plan, ar('2026-11-30T12:00'))).toBe(false)
    expect(tocaArmarHoy(plan, ar('2026-12-08T12:00'))).toBe(false)
    expect(tocaArmarHoy({ ...plan, estado: 'pausada' }, ar('2026-12-02T12:00'))).toBe(false)
  })
})

test('la tanda de hoy descuenta lo pendiente y no pasa de los clientes que hay', () => {
  expect(cantidadDeHoy(20, 0, 100)).toBe(20)
  expect(cantidadDeHoy(20, 5, 100)).toBe(15)
  expect(cantidadDeHoy(20, 0, 8)).toBe(8)
  expect(cantidadDeHoy(20, 25, 100)).toBe(0)
})

test('el calendario cuenta lo que salió cada día', () => {
  const dias = calendarioDelPlan(
    { inicio: '2026-12-01', dias: 3 },
    [
      { creadoEl: '2026-12-01', enviadoEl: '2026-12-01', descartado: false },
      { creadoEl: '2026-12-01', enviadoEl: '2026-12-02', descartado: false },
      { creadoEl: '2026-12-02', enviadoEl: null, descartado: false },
      { creadoEl: '2026-12-02', enviadoEl: null, descartado: true },
    ],
    ar('2026-12-02T12:00'),
  )
  expect(dias).toEqual([
    { fecha: '2026-12-01', momento: 'pasado', enviados: 1, total: 2 },
    { fecha: '2026-12-02', momento: 'hoy', enviados: 1, total: 1 },
    { fecha: '2026-12-03', momento: 'futuro', enviados: 0, total: 0 },
  ])
})
