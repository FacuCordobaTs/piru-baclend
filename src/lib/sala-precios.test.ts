import { describe, expect, test } from 'bun:test'
import { armarItemsSala, cantidadSala, decidirEnvioSala, precioUnitarioSala, type CartaSala, type ItemSalaPedido } from './sala-precios'

const ahora = new Date('2026-12-02T15:00:00Z')

const carta: CartaSala = {
  productos: [
    { id: 1, nombre: 'Burger', precio: '10000.00', descuento: 10, descuentoFechaInicio: null, descuentoFechaFin: null, imagenUrl: 'b.jpg', permiteNota: true },
    { id: 2, nombre: 'Papas', precio: '5000.00', descuento: 50, descuentoFechaInicio: null, descuentoFechaFin: new Date('2026-11-01T00:00:00Z'), imagenUrl: null, permiteNota: false },
    { id: 3, nombre: 'Agua', precio: '1500.00', descuento: null, descuentoFechaInicio: null, descuentoFechaFin: null, imagenUrl: null, permiteNota: null },
  ],
  variantes: [
    { id: 11, productoId: 1, nombre: 'Simple', precio: '8000.00', grupo: 1 },
    { id: 12, productoId: 1, nombre: 'Doble', precio: '12000.00', grupo: 1 },
    { id: 13, productoId: 1, nombre: 'Con papas', precio: '2000.00', grupo: 2 },
    { id: 14, productoId: 1, nombre: 'Sin papas', precio: '0.00', grupo: 2 },
  ],
  extras: [{ productoId: 1, id: 21, nombre: 'Cheddar', precio: '700.00' }],
  ingredientes: [{ productoId: 1, id: 31, nombre: 'Cebolla' }],
}

const burger = (extra: Partial<ItemSalaPedido> = {}): ItemSalaPedido => ({ productoId: 1, cantidad: 2, varianteId: 12, varianteSecundariaId: 13, ...extra })

describe('precios del pedido en grupo (sala)', () => {
  test('el precio sale de la carta, no del navegador', () => {
    const manipulado = { ...burger({ agregados: [{ id: 21, nombre: 'Cheddar', precio: '0' }] }), precioUnitario: '1.00' } as ItemSalaPedido
    const r = armarItemsSala([manipulado], carta, ahora)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    // (Doble 12000 + Con papas 2000) - 10% = 12600, más Cheddar 700 al precio del catálogo.
    expect(r.items[0]).toMatchObject({
      productoId: 1,
      cantidad: 2,
      precioUnitario: '13300.00',
      nombreProducto: 'Burger - Doble · Con papas',
      varianteNombre: 'Doble',
      varianteSecundariaNombre: 'Con papas',
      agregados: [{ id: 21, nombre: 'Cheddar', precio: '700.00' }],
    })
  })

  test('un descuento vencido no se aplica y un producto sin opciones usa su precio', () => {
    const r = armarItemsSala([{ productoId: 2, cantidad: 1 }, { productoId: 3, cantidad: 3 }], carta, ahora)
    expect(r.ok && r.items.map((i) => i.precioUnitario)).toEqual(['5000.00', '1500.00'])
  })

  test('rechaza productos, variantes y extras que no son de la carta o del producto', () => {
    expect(armarItemsSala([{ productoId: 99, cantidad: 1 }], carta, ahora).ok).toBe(false)
    expect(armarItemsSala([burger({ varianteId: 13 })], carta, ahora).ok).toBe(false) // secundaria usada como primaria
    expect(armarItemsSala([burger({ varianteId: 999 })], carta, ahora).ok).toBe(false)
    expect(armarItemsSala([burger({ agregados: [{ id: 22, precio: '0' }] })], carta, ahora).ok).toBe(false)
    expect(armarItemsSala([{ productoId: 3, cantidad: 1, agregados: [21] }], carta, ahora).ok).toBe(false) // extra de otro producto
  })

  test('exige las variantes obligatorias', () => {
    const r = armarItemsSala([burger({ varianteSecundariaId: undefined })], carta, ahora)
    expect(r).toEqual({ ok: false, error: 'Elegí las opciones de Burger.' })
  })

  test('la cantidad tiene que ser un entero de 1 a 99', () => {
    for (const mala of [0, -2, 1.5, 100, '3', null]) {
      const r = armarItemsSala([{ productoId: 3, cantidad: mala }], carta, ahora)
      expect(r.ok).toBe(mala === '3')
    }
    expect(cantidadSala(99)).toBe(99)
    expect(cantidadSala(1000)).toBeNull()
  })

  test('ingredientes ajenos y notas no permitidas se descartan', () => {
    const r = armarItemsSala([
      burger({ ingredientesExcluidos: [31, 77], nota: '  bien cocida  ' }),
      { productoId: 2, cantidad: 1, nota: 'no debería quedar' },
    ], carta, ahora)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.items[0]).toMatchObject({ ingredientesExcluidos: [31], ingredientesExcluidosNombres: ['Cebolla'], nota: 'bien cocida' })
    expect(r.items[1].nota).toBeNull()
  })

  test('precioUnitarioSala redondea a centavos', () => {
    expect(precioUnitarioSala({ precio: '999.99', descuento: 33, descuentoFechaInicio: null, descuentoFechaFin: null }, {}, ahora)).toBe(669.99)
  })
})

describe('envío del pedido en grupo (sala)', () => {
  const cuadrado = [
    { lat: -31.0, lng: -61.0 },
    { lat: -31.0, lng: -60.9 },
    { lat: -31.1, lng: -60.9 },
    { lat: -31.1, lng: -61.0 },
  ]
  const zonas = [{ nombre: 'Centro', precio: '1800.00', poligono: JSON.stringify(cuadrado), sucursalId: 4 }]
  const local = { direccionSoloTexto: false, deliveryFee: '2500.00' }

  test('con zonas, cobra la zona donde cae la dirección (y su sede)', () => {
    expect(decidirEnvioSala(local, zonas, { lat: -31.05, lng: -60.95 })).toEqual({ tipo: 'zona', deliveryFee: 1800, zonaNombre: 'Centro', sucursalId: 4 })
  })

  test('fuera de todas las zonas no se toma el pedido', () => {
    expect(decidirEnvioSala(local, zonas, { lat: -32, lng: -60.95 })).toEqual({ tipo: 'fuera' })
  })

  test('con dirección escrita, sin zonas o sin coordenadas, el envío fijo del local', () => {
    expect(decidirEnvioSala({ ...local, direccionSoloTexto: true }, zonas, { lat: -31.05, lng: -60.95 })).toEqual({ tipo: 'fijo', deliveryFee: 2500 })
    expect(decidirEnvioSala(local, [], { lat: -31.05, lng: -60.95 })).toEqual({ tipo: 'fijo', deliveryFee: 2500 })
    expect(decidirEnvioSala({ direccionSoloTexto: false, deliveryFee: null }, zonas, { lat: null, lng: null })).toEqual({ tipo: 'fijo', deliveryFee: 0 })
  })

  test('si el envío lo cobra la cadetería, la tienda no cobra envío aunque haya zonas o costo fijo', () => {
    expect(decidirEnvioSala({ ...local, envioCobraCadeteria: true }, zonas, { lat: -31.05, lng: -60.95 })).toEqual({ tipo: 'fijo', deliveryFee: 0 })
    expect(decidirEnvioSala({ ...local, envioCobraCadeteria: true }, zonas, { lat: -32, lng: -60.95 })).toEqual({ tipo: 'fijo', deliveryFee: 0 })
  })
})
