// Los mensajes que el dueño revisa (y edita) antes de activar el piloto automático.
import { describe, expect, test } from 'bun:test'
import {
  componerTextos,
  conBeneficio,
  elegibles,
  MARCA_BENEFICIO,
  planificarTanda,
  type ClienteTanda,
  type LocalTanda,
  type ProductoTanda,
} from './recompra-tandas'
import { fijosDelDia, vistaPreviaDelPlan } from './recompra-automatica'

const DIA = 24 * 60 * 60 * 1000
const AHORA = Date.parse('2026-11-20T15:00:00Z')

const productos = new Map<number, ProductoTanda>([
  [1, { id: 1, nombre: 'Smash burger', precio: 12000, imagenUrl: null, puntosGanados: 0, tieneVariantes: false, activo: true }],
  [2, { id: 2, nombre: 'Papas cheddar', precio: 6000, imagenUrl: null, puntosGanados: 0, tieneVariantes: false, activo: true }],
  [3, { id: 3, nombre: 'Doble bacon', precio: 15000, imagenUrl: null, puntosGanados: 0, tieneVariantes: false, activo: true }],
])
const populares = [productos.get(3)!, productos.get(1)!]
const local: LocalTanda = { nombre: 'Brasa', deliveryEnabled: true, deliveryFee: 2500, puntos: null }

function cliente(id: number, diasEntrePedidos: number[], total = 20000): ClienteTanda {
  let fecha = AHORA
  const pedidos = diasEntrePedidos.map((d) => {
    fecha -= d * DIA
    return { fecha, total, delivery: true, items: [{ productoId: 1, cantidad: 1 }, { productoId: 2, cantidad: 1 }] }
  })
  return { id, nombre: `cliente ${id}`, telefono: `54934100000${id}`, optOut: false, puntos: 0, pedidos, ultimoContacto: null }
}

const base = Array.from({ length: 12 }, (_, i) => cliente(i + 1, [20 + i * 5, 10, 10], 20000 + i * 1000))
const perfiles = () => elegibles(base, productos, populares, AHORA).perfiles

describe('conBeneficio', () => {
  test('completa la marca con la línea del día', () => {
    expect(conBeneficio(`¡Hola Ana! 👋\n\nTe extrañamos. ${MARCA_BENEFICIO}\n\nPedí acá 👇`, '10% off por 48 hs.'))
      .toBe('¡Hola Ana! 👋\n\nTe extrañamos. 10% off por 48 hs.\n\nPedí acá 👇')
  })
  test('sin beneficio la marca desaparece sin dejar espacios', () => {
    expect(conBeneficio(`¡Hola! 👋\n\nTe extrañamos. ${MARCA_BENEFICIO}\n\nPedí acá 👇`, null))
      .toBe('¡Hola! 👋\n\nTe extrañamos.\n\nPedí acá 👇')
  })
  test('si el dueño borró la marca, el beneficio igual va, antes del cierre', () => {
    expect(conBeneficio('¡Hola! 👋\n\nTe extrañamos.\n\nPedí acá 👇', 'Envío gratis.'))
      .toBe('¡Hola! 👋\n\nTe extrañamos.\n\nEnvío gratis.\n\nPedí acá 👇')
  })
})

describe('mensajes fijos', () => {
  test('los clientes con texto fijo entran primero y salen con ese texto y el link', () => {
    const lista = perfiles()
    const ultimo = lista[lista.length - 1].cliente.id
    const fijos = new Map([[ultimo, { angulo: 'extranamos' as const, texto: `Hola, te escribe Brasa. ${MARCA_BENEFICIO}` }]])
    const plan = planificarTanda({ elegibles: lista, cantidad: 3, presupuesto: 20000, local, productos, semilla: 4, ahora: AHORA, fijos })
    expect(plan).toHaveLength(3)
    expect(plan[0].perfil.cliente.id).toBe(ultimo)
    const { texto } = componerTextos(plan[0], 'https://brasa.piru.app/r/x')
    expect(texto.startsWith('Hola, te escribe Brasa.')).toBe(true)
    expect(texto).not.toContain(MARCA_BENEFICIO)
    expect(texto.endsWith('\nhttps://brasa.piru.app/r/x')).toBe(true)
    // El resto de la tanda se arma como siempre.
    expect(plan.slice(1).every((m) => m.textoFijo == null)).toBe(true)
  })

  test('un cliente fijo que ya no es elegible (pidió en el medio) no recibe nada', () => {
    const fijos = new Map([[9999, { angulo: 'extranamos' as const, texto: 'Hola' }]])
    const plan = planificarTanda({ elegibles: perfiles(), cantidad: 2, presupuesto: 0, local, productos, semilla: 1, ahora: AHORA, fijos })
    expect(plan.map((m) => m.perfil.cliente.id)).not.toContain(9999)
    expect(plan).toHaveLength(2)
  })

  test('fijosDelDia lee el día que corresponde del guion', () => {
    const plan = { inicio: '2026-12-01', guion: { v: 1, dias: [[{ c: 1, a: 'vip', t: 'uno' }], [{ c: 2, a: 'vip', t: 'dos' }]] } }
    expect([...fijosDelDia(plan, '2026-12-02').keys()]).toEqual([2])
    expect(fijosDelDia(plan, '2026-12-05').size).toBe(0)
    expect(fijosDelDia({ inicio: '2026-12-01', guion: null }, '2026-12-01').size).toBe(0)
  })
})

test('la vista previa reparte la base en días sin repetir clientes y ofrece otras versiones', () => {
  const dias = vistaPreviaDelPlan({
    elegibles: perfiles(), porDia: 4, dias: 5, inicio: '2026-11-20', presupuestoPorDia: 8000, local, productos, semilla: 7,
  })
  expect(dias.map((d) => d.fecha)).toEqual(['2026-11-20', '2026-11-21', '2026-11-22', '2026-11-23', '2026-11-24'])
  const ids = dias.flatMap((d) => d.mensajes.map((x) => x.m.perfil.cliente.id))
  expect(new Set(ids).size).toBe(ids.length)
  expect(dias[0].mensajes).toHaveLength(4)
  for (const { m, texto, opciones } of dias.flatMap((d) => d.mensajes)) {
    expect(texto.includes(MARCA_BENEFICIO)).toBe(m.linea != null)
    expect(opciones.length).toBeGreaterThan(0)
    expect(opciones.every((o) => o.texto !== texto && o.texto.includes(MARCA_BENEFICIO) === (m.linea != null))).toBe(true)
  }
})
