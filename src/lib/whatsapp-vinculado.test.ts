import { describe, expect, test } from 'bun:test'
import {
  decidirConfirmacion, inicioDelDiaAr, lineaDelNumero, lineaDeSucursal, mismaLinea, pedidosPorVinculado, VENTANA_CONFIRMACION_MS,
} from './whatsapp-vinculado'

const ahora = Date.parse('2026-11-25T20:00:00Z')
const pedido = (extra: Partial<Parameters<typeof decidirConfirmacion>[0] & object> = {}) => ({
  tipo: 'delivery', estado: 'pending', telefono: null, createdAt: new Date(ahora - 60_000), whatsappConfirmadoAt: null, ...extra,
})

describe('decidirConfirmacion', () => {
  test('sin número en el pedido, lo completa con el del mensaje', () => {
    expect(decidirConfirmacion(pedido(), '5491112345678', ahora)).toBe('completar')
  })
  test('con número cargado sólo confirma, no lo pisa', () => {
    expect(decidirConfirmacion(pedido({ telefono: '1199998888' }), '5491112345678', ahora)).toBe('confirmar')
  })
  test('ignora pedidos ya confirmados, viejos, cancelados, de mesa o inexistentes', () => {
    expect(decidirConfirmacion(pedido({ whatsappConfirmadoAt: new Date() }), '5491112345678', ahora)).toBe('ignorar')
    expect(decidirConfirmacion(pedido({ createdAt: new Date(ahora - VENTANA_CONFIRMACION_MS - 1) }), '5491112345678', ahora)).toBe('ignorar')
    expect(decidirConfirmacion(pedido({ estado: 'cancelled' }), '5491112345678', ahora)).toBe('ignorar')
    expect(decidirConfirmacion(pedido({ tipo: 'mesa' }), '5491112345678', ahora)).toBe('ignorar')
    expect(decidirConfirmacion(null, '5491112345678', ahora)).toBe('ignorar')
  })
})

test('mismaLinea compara los últimos 10 dígitos', () => {
  expect(mismaLinea('+54 9 11 1234-5678', '1112345678')).toBe(true)
  expect(mismaLinea('5491112345678', '5491112345679')).toBe(false)
})

test('el día del tope empieza a medianoche de Argentina', () => {
  expect(inicioDelDiaAr(Date.parse('2026-11-25T02:00:00Z')).toISOString()).toBe('2026-11-24T03:00:00.000Z')
  expect(inicioDelDiaAr(Date.parse('2026-11-25T04:00:00Z')).toISOString()).toBe('2026-11-25T03:00:00.000Z')
})

const sucursal = (id: number, extra: Partial<Parameters<typeof lineaDeSucursal>[0] & object> = {}) => ({
  id, activo: true, whatsappEnabled: true, whatsappNumber: `11000000${id}0`, ...extra,
})

describe('líneas por sucursal', () => {
  test('una sucursal con WhatsApp propio es su línea; sin él, la del local', () => {
    expect(lineaDeSucursal(sucursal(7))).toBe(7)
    expect(lineaDeSucursal(sucursal(7, { whatsappEnabled: false }))).toBe(0)
    expect(lineaDeSucursal(sucursal(7, { whatsappNumber: ' ' }))).toBe(0)
    expect(lineaDeSucursal(sucursal(7, { activo: false }))).toBe(0)
    expect(lineaDeSucursal(null)).toBe(0)
  })

  test('la tienda deja de pedir el celular sólo donde el pedido llega a una línea vinculada', () => {
    const sucursales = [sucursal(1), sucursal(2), sucursal(3, { whatsappEnabled: false })]
    const soloPrincipal = pedidosPorVinculado(new Map([[0, '1100000000']]), sucursales)
    expect(soloPrincipal.porSucursal).toEqual({ 1: false, 2: false, 3: true })
    expect(soloPrincipal.local).toBe(false)
    const todas = pedidosPorVinculado(new Map([[0, 'a'], [1, 'b'], [2, 'c']]), sucursales)
    expect(todas.local).toBe(true)
    expect(pedidosPorVinculado(new Map([[1, 'b']]), [sucursal(1)])).toEqual({ local: false, porSucursal: { 1: true } })
    expect(pedidosPorVinculado(new Map([[0, 'a']]), []).local).toBe(true)
    expect(pedidosPorVinculado(new Map(), []).local).toBe(false)
  })

  test('una tanda sale por la línea con su mismo número, o por ninguna', () => {
    const lineas = new Map<number, string | null>([[0, '5491100000000'], [4, '5491144444444']])
    expect(lineaDelNumero(lineas, '11 4444-4444')).toBe(4)
    expect(lineaDelNumero(lineas, '1100000000')).toBe(0)
    expect(lineaDelNumero(lineas, '1199999999')).toBe(null)
    expect(lineaDelNumero(lineas, null)).toBe(0)
    expect(lineaDelNumero(new Map([[4, '5491144444444']]), null)).toBe(null)
  })
})
