import { describe, expect, test } from 'bun:test'
import { productoCanjeable, puntosCanjeVariante, variantesCanjeables } from './puntos-variantes'

describe('puntosCanjeVariante', () => {
  test('sin variante usa el costo del producto', () => {
    expect(puntosCanjeVariante(300)).toBe(300)
    expect(puntosCanjeVariante(null)).toBe(0)
  })
  test('una variante sin costo propio hereda el del producto', () => {
    expect(puntosCanjeVariante(300, { puntosNecesarios: null })).toBe(300)
  })
  test('el costo propio de la variante manda, también 0', () => {
    expect(puntosCanjeVariante(300, { puntosNecesarios: 500 })).toBe(500)
    expect(puntosCanjeVariante(0, { puntosNecesarios: '450' })).toBe(450)
    expect(puntosCanjeVariante(300, { puntosNecesarios: 0 })).toBe(0)
  })
  test('una variante secundaria no cambia el costo', () => {
    expect(puntosCanjeVariante(300, { puntosNecesarios: 900, grupo: 2 })).toBe(300)
  })
})

describe('productoCanjeable', () => {
  test('sin variantes depende del producto', () => {
    expect(productoCanjeable(200, [])).toBe(true)
    expect(productoCanjeable(0, [])).toBe(false)
  })
  test('con variantes basta una canjeable', () => {
    expect(productoCanjeable(0, [{ puntosNecesarios: null, grupo: 1 }, { puntosNecesarios: 400, grupo: 1 }])).toBe(true)
    expect(productoCanjeable(200, [{ puntosNecesarios: 0, grupo: 1 }])).toBe(false)
    expect(productoCanjeable(200, [{ puntosNecesarios: null, grupo: 1, activo: false }, { puntosNecesarios: null, grupo: 2 }])).toBe(true)
  })
  test('variantesCanjeables filtra las de costo 0', () => {
    const vs = [{ id: 1, puntosNecesarios: 0, grupo: 1 }, { id: 2, puntosNecesarios: null, grupo: 1 }, { id: 3, puntosNecesarios: 900, grupo: 1 }]
    expect(variantesCanjeables(100, vs).map((v) => v.id)).toEqual([2, 3])
  })
})
