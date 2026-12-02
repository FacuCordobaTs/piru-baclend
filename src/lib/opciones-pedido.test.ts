import { describe, expect, test } from 'bun:test'
import { resolverOpcionesItems, type OpcionesCarta } from './opciones-pedido'

const carta: OpcionesCarta = {
  extras: [
    { productoId: 1, id: 21, nombre: 'Cheddar', precio: '700.00' },
    { productoId: 1, id: 22, nombre: 'Panceta', precio: '1200.00' },
    { productoId: 2, id: 23, nombre: 'Salsa', precio: '300.00' },
  ],
  ingredientes: [
    { productoId: 1, id: 31, nombre: 'Cebolla' },
    { productoId: 2, id: 32, nombre: 'Sal' },
  ],
}
const nombres = new Map([[1, 'Burger'], [2, 'Papas']])

describe('extras de las altas públicas (delivery/create y takeaway/create)', () => {
  test('el precio y el nombre del extra salen de la carta, no del request', () => {
    const r = resolverOpcionesItems([
      { productoId: 1, agregados: [{ id: 22, nombre: 'Panceta', precio: '0' } as { id: number }, { id: 21, nombre: 'Gratis', precio: '-500' } as { id: number }] },
    ], carta, nombres)
    expect(r).toEqual({
      ok: true,
      opciones: [{
        agregados: [{ id: 22, nombre: 'Panceta', precio: '1200.00' }, { id: 21, nombre: 'Cheddar', precio: '700.00' }],
        ingredientesExcluidos: [],
      }],
    })
  })

  test('un extra de otro producto, inexistente o desactivado no se acepta', () => {
    // 23 es un extra de Papas: no se puede sumar a la Burger.
    expect(resolverOpcionesItems([{ productoId: 1, agregados: [{ id: 23 }] }], carta, nombres))
      .toEqual({ ok: false, error: 'Un extra de Burger ya no está disponible. Revisá tu pedido.' })
    // Los desactivados no vienen en la carta (`agregado.activo = true` en la consulta).
    expect(resolverOpcionesItems([{ productoId: 2, agregados: [{ id: 999 }] }], carta, nombres).ok).toBe(false)
  })

  test('el mismo extra repetido cuenta una vez', () => {
    const r = resolverOpcionesItems([{ productoId: 1, agregados: [{ id: 21 }, { id: 21 }] }], carta)
    expect(r.ok && r.opciones[0].agregados).toEqual([{ id: 21, nombre: 'Cheddar', precio: '700.00' }])
  })

  test('un canje con puntos no lleva extras (se cobrarían $0)', () => {
    const r = resolverOpcionesItems([{ productoId: 1, esCanjePuntos: true, agregados: [{ id: 21 }] }], carta)
    expect(r.ok && r.opciones[0].agregados).toEqual([])
  })

  test('los ingredientes que no son del producto se descartan', () => {
    const r = resolverOpcionesItems([
      { productoId: 1, ingredientesExcluidos: [31, 32, 31] },
      { productoId: 2 },
    ], carta)
    expect(r.ok && r.opciones.map((o) => o.ingredientesExcluidos)).toEqual([[31], []])
  })

  test('sin extras ni ingredientes, queda vacío y en el mismo orden', () => {
    const r = resolverOpcionesItems([{ productoId: 2 }, { productoId: 1, agregados: [] }], carta)
    expect(r).toEqual({ ok: true, opciones: [{ agregados: [], ingredientesExcluidos: [] }, { agregados: [], ingredientesExcluidos: [] }] })
  })
})
