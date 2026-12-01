import { describe, expect, test } from 'bun:test'
import {
  decidirConfirmacion, esperaProximoEnvio, inicioDelDiaAr, LIMITE_DIARIO_VINCULADO, PAUSA_MINIMA_MS, lineaDelNumero, lineaDeSucursal, checkoutSinCelular, mismaLinea, numeroDelLocal, pedidoDeLaTienda, pedidosPorVinculado, sucursalQueAbsorbe, VENTANA_CONFIRMACION_MS,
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
    expect(pedidosPorVinculado(new Map([[1, 'b']]), [sucursal(1)])).toEqual({ local: false, porSucursal: { 1: true }, principal: false })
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

describe('esperaProximoEnvio', () => {
  // 2026-11-25 en Argentina: 9:00 = 12:00Z, 21:45 (fin con margen) = 00:45Z del 26.
  const ar = (hhmm: string) => Date.parse(`2026-11-25T${hhmm}:00-03:00`)
  const MIN = 60_000

  test('sin envíos hoy sale ya', () => {
    expect(esperaProximoEnvio({ ahora: ar('09:05'), ultimoEnvio: null, enviadosHoy: 0 })).toBe(0)
  })
  test('con el tope casi entero a la mañana, reparte en el día (~25 min)', () => {
    const espera = esperaProximoEnvio({ ahora: ar('09:00'), ultimoEnvio: new Date(ar('09:00')), enviadosHoy: 1, azar: 0.5 })
    expect(espera).toBe(Math.round((12.75 * 60 * MIN) / (LIMITE_DIARIO_VINCULADO - 1)))
    expect(espera).toBeGreaterThan(20 * MIN)
  })
  test('los 30 entran antes del silencio aun con el azar al máximo', () => {
    let ultimo = ar('09:00')
    for (let enviados = 1; enviados < LIMITE_DIARIO_VINCULADO; enviados++) {
      ultimo += esperaProximoEnvio({ ahora: ultimo, ultimoEnvio: new Date(ultimo), enviadosHoy: enviados, azar: 1 })
    }
    expect(ultimo).toBeLessThan(ar('21:46'))
  })
  test('pedido tarde, achica el intervalo pero respeta la pausa mínima', () => {
    expect(esperaProximoEnvio({ ahora: ar('21:40'), ultimoEnvio: new Date(ar('21:40')), enviadosHoy: 1, azar: 0 })).toBe(PAUSA_MINIMA_MS)
    const tarde = esperaProximoEnvio({ ahora: ar('20:00'), ultimoEnvio: new Date(ar('20:00')), enviadosHoy: 1, azar: 0.5 })
    expect(tarde).toBeLessThan(5 * MIN)
  })
  test('con pocos pendientes, los reparte en todo el día', () => {
    const espera = esperaProximoEnvio({ ahora: ar('09:00'), ultimoEnvio: new Date(ar('09:00')), enviadosHoy: 1, pendientes: 9, azar: 0.5 })
    expect(espera).toBe(Math.round((12.75 * 60 * MIN) / 9))
  })
  test('descuenta el tiempo que ya pasó desde el último envío', () => {
    const base = { ultimoEnvio: new Date(ar('09:00')), enviadosHoy: 1, azar: 0.5 }
    const recien = esperaProximoEnvio({ ...base, ahora: ar('09:00') })
    expect(esperaProximoEnvio({ ...base, ahora: ar('09:10') })).toBe(recien - 10 * MIN)
    expect(esperaProximoEnvio({ ...base, ahora: ar('12:00') })).toBe(0)
  })
})

describe('número del local igual al de una sucursal (Che Milanesa)', () => {
  const suc = (id: number, whatsappNumber: string | null) => ({ id, activo: true, whatsappEnabled: true, whatsappNumber })
  const sucursales = [suc(1, '543425246254'), suc(2, '543425261437'), suc(3, null)]
  const numeroLocal = numeroDelLocal({ comprobantesWhatsapp: null, telefono: '3425246254' })

  test('la sucursal con el mismo número absorbe la línea principal', () => {
    expect(sucursalQueAbsorbe(numeroLocal, sucursales)).toBe(1)
    expect(sucursalQueAbsorbe('3410000000', sucursales)).toBe(null)
    expect(sucursalQueAbsorbe(null, sucursales)).toBe(null)
    // Una sucursal sin WhatsApp propio no es una línea aparte: no absorbe nada.
    expect(sucursalQueAbsorbe('3425246254', [{ ...suc(1, '543425246254'), whatsappEnabled: false }])).toBe(null)
  })
  test('comprobantesWhatsapp manda sobre el teléfono, como en el checkout', () => {
    expect(numeroDelLocal({ comprobantesWhatsapp: ' 3411111111 ', telefono: '3422222222' })).toBe('3411111111')
    expect(numeroDelLocal(null)).toBe(null)
  })
  test('vinculado como sucursal, cuenta también para los pedidos que van al número del local', () => {
    const lineas = new Map<number, string | null>([[1, '5493425246254'], [2, '5493425261437']])
    expect(pedidosPorVinculado(lineas, sucursales, numeroLocal)).toEqual({ local: true, porSucursal: { 1: true, 2: true, 3: true }, principal: true })
    // Sin pasar el número del local, como antes: la principal no está vinculada.
    expect(pedidosPorVinculado(lineas, sucursales).porSucursal[3]).toBe(false)
    const soloOtra = new Map<number, string | null>([[2, '5493425261437']])
    expect(pedidosPorVinculado(soloOtra, sucursales, numeroLocal)).toEqual({ local: false, porSucursal: { 1: false, 2: true, 3: false }, principal: false })
  })
})

describe('pedidos que llegan por WhatsApp', () => {
  test('sólo los de la tienda: no los del local, la IA ni las mesas', () => {
    expect(pedidoDeLaTienda({ tipo: 'delivery' })).toBe(true)
    expect(pedidoDeLaTienda({ tipo: 'takeaway', anotadoManualmente: false, creadoPorIa: false, creadoPorUsuarioId: null })).toBe(true)
    expect(pedidoDeLaTienda({ tipo: 'delivery', anotadoManualmente: true })).toBe(false)
    expect(pedidoDeLaTienda({ tipo: 'delivery', creadoPorIa: true })).toBe(false)
    expect(pedidoDeLaTienda({ tipo: 'delivery', creadoPorUsuarioId: 4 })).toBe(false)
    expect(pedidoDeLaTienda({ tipo: 'mesa' })).toBe(false)
  })
  test('dos sucursales y sólo una vinculada: sólo sus pedidos esperan el mensaje', () => {
    const suc = (id: number, whatsappNumber: string) => ({ id, activo: true, whatsappEnabled: true, whatsappNumber })
    const r = pedidosPorVinculado(new Map([[1, '5493411111111']]), [suc(1, '3411111111'), suc(2, '3412222222')], '3419999999')
    expect(r.porSucursal).toEqual({ 1: true, 2: false })
    expect(r.principal).toBe(false)
  })
  test('la tienda sigue pidiendo el celular salvo que se prenda a propósito', () => {
    const antes = process.env.WA_VINCULADO_CHECKOUT_SIN_CELULAR
    delete process.env.WA_VINCULADO_CHECKOUT_SIN_CELULAR
    expect(checkoutSinCelular()).toBe(false)
    process.env.WA_VINCULADO_CHECKOUT_SIN_CELULAR = '1'
    expect(checkoutSinCelular()).toBe(true)
    if (antes == null) delete process.env.WA_VINCULADO_CHECKOUT_SIN_CELULAR
    else process.env.WA_VINCULADO_CHECKOUT_SIN_CELULAR = antes
  })
})
