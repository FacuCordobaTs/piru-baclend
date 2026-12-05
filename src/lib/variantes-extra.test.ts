import { describe, expect, test } from 'bun:test'
import { gruposVariantesExtra, leerVariantesExtra, normalizarGruposEntrada, resolverVariantesExtra } from './variantes-extra'
import { mismaConfiguracionItem } from './comanda-impresion'
import { armarItemsSala } from './sala-precios'

const opciones = [
  { id: 1, nombre: 'Doble', precio: '26100.00', grupo: 1 },
  { id: 2, nombre: 'Danny', precio: '0.00', grupo: 2 },
  { id: 3, nombre: 'Bank', precio: '0.00', grupo: 3 },
  { id: 4, nombre: 'Greco', precio: '500.00', grupo: 3 },
  { id: 5, nombre: 'Terry', precio: '0.00', grupo: 4 },
]

describe('variantes extra', () => {
  test('agrupa sólo los grupos 3+ con sus títulos', () => {
    const grupos = gruposVariantesExtra(opciones, ['Tu 3ª hamburguesa'])
    expect(grupos.map((g) => [g.grupo, g.titulo, g.opciones.map((o) => o.id)])).toEqual([
      [3, 'Tu 3ª hamburguesa', [3, 4]],
      [4, 'Elegí también la opción 4', [5]],
    ])
    expect(gruposVariantesExtra(opciones, JSON.stringify(['a', 'b']))[1].titulo).toBe('b')
  })

  test('resuelve la elección, suma el adicional y exige todos los grupos en la tienda', () => {
    const ok = resolverVariantesExtra(opciones, [5, 4], { exigirTodos: true })
    expect(ok).toEqual({ ok: true, adicional: 500, elegidas: [
      { grupo: 3, id: 4, nombre: 'Greco', precio: 500 },
      { grupo: 4, id: 5, nombre: 'Terry', precio: 0 },
    ] })
    expect(resolverVariantesExtra(opciones, [4], { exigirTodos: true }).ok).toBe(false)
    expect(resolverVariantesExtra(opciones, [4], { exigirTodos: false }).ok).toBe(true)
    expect(resolverVariantesExtra(opciones, [3, 4, 5], { exigirTodos: false }).ok).toBe(false)
    expect(resolverVariantesExtra(opciones, [2], { exigirTodos: false }).ok).toBe(false)
    expect(resolverVariantesExtra(opciones, [99], { exigirTodos: false }).ok).toBe(false)
    expect(resolverVariantesExtra([], undefined, { exigirTodos: true })).toEqual({ ok: true, elegidas: [], adicional: 0 })
  })

  test('normaliza la entrada: descarta grupos vacíos y numera desde 3', () => {
    expect(normalizarGruposEntrada([
      { titulo: ' A ', opciones: [{ nombre: 'x', precio: 0 }] },
      { titulo: 'vacío', opciones: [] },
      { titulo: 'B', opciones: [{ nombre: 'y', precio: 1 }] },
    ]).map((g) => [g.grupo, g.titulo])).toEqual([[3, 'A'], [4, 'B']])
  })

  test('el snapshot guardado se lee ordenado y la comanda distingue elecciones distintas', () => {
    expect(leerVariantesExtra('[{"grupo":4,"id":5,"nombre":"Terry","precio":0},{"grupo":3,"id":3,"nombre":"Bank","precio":0}]')?.map((v) => v.id)).toEqual([3, 5])
    const base = { productoId: 1, varianteId: 1, varianteSecundariaId: 2 }
    expect(mismaConfiguracionItem({ ...base, variantesExtra: [{ grupo: 3, id: 3, nombre: 'Bank', precio: 0 }] }, { ...base, variantesExtra: [{ grupo: 3, id: 4, nombre: 'Greco', precio: 0 }] })).toBe(false)
    expect(mismaConfiguracionItem({ ...base, variantesExtra: null }, { ...base })).toBe(true)
  })

  test('la sala cobra y nombra los grupos extra', () => {
    const carta = {
      productos: [{ id: 10, nombre: 'Combo para 4', precio: '52700.00', descuento: 0, descuentoFechaInicio: null, descuentoFechaFin: null, imagenUrl: null, permiteNota: false }],
      variantes: opciones.map((o) => ({ ...o, productoId: 10 })),
      extras: [],
      ingredientes: [],
    }
    const sin = armarItemsSala([{ productoId: 10, cantidad: 1, varianteId: 1, varianteSecundariaId: 2 }], carta as any)
    expect(sin.ok).toBe(false)
    const con = armarItemsSala([{ productoId: 10, cantidad: 1, varianteId: 1, varianteSecundariaId: 2, variantesExtraIds: [4, 5] }], carta as any)
    expect(con.ok && con.items[0].precioUnitario).toBe('26600.00')
    expect(con.ok && con.items[0].nombreProducto).toBe('Combo para 4 - Doble · Danny · Greco · Terry')
  })
})
