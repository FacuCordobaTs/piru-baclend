import { afterEach, describe, expect, test } from 'bun:test'
import { contarPedidosSinDespachar, despacharPedidosSinDespachar } from './pedidos-sin-despachar'
import { wsManager } from '../websocket/manager'

// Base falsa: cada `select()` entrega la siguiente respuesta de la cola; los
// `update()` y las transacciones de puntos se registran para revisarlos.
function dbFalsa(cola: unknown[][]) {
  const updates: unknown[] = []
  let transacciones = 0
  const cadena = (fin: () => unknown) => {
    const q: any = new Proxy(function () {}, {
      get: (_t, prop) =>
        prop === 'then'
          ? (ok: (v: unknown) => unknown, err: (e: unknown) => unknown) => Promise.resolve(fin()).then(ok, err)
          : (...args: unknown[]) => {
              if (prop === 'set') updates.push(args[0])
              return q
            },
    })
    return q
  }
  return {
    db: {
      select: () => { const filas = cola.shift() ?? []; return cadena(() => filas) },
      update: () => cadena(() => undefined),
      transaction: async () => { transacciones++; return false },
    },
    updates,
    transacciones: () => transacciones,
  }
}

const original = {
  admin: wsManager.broadcastAdminUpdate.bind(wsManager),
  mozo: wsManager.broadcastMozoOrderEvent.bind(wsManager),
}
afterEach(() => {
  wsManager.broadcastAdminUpdate = original.admin
  wsManager.broadcastMozoOrderEvent = original.mozo
})

describe('pedidos sin despachar', () => {
  test('cuenta lo que devuelve la base', async () => {
    const { db } = dbFalsa([[{ cantidad: '105' }]])
    expect(await contarPedidosSinDespachar(db, 6)).toBe(105)
  })

  test('despacha, acredita puntos y avisa una vez por tipo y sucursal', async () => {
    const admin: unknown[][] = []
    const mozo: unknown[][] = []
    wsManager.broadcastAdminUpdate = (...a: any[]) => { admin.push(a) }
    wsManager.broadcastMozoOrderEvent = (...a: any[]) => { mozo.push(a) }
    const { db, updates, transacciones } = dbFalsa([[
      { id: 1, tipo: 'delivery', sucursalId: 1 },
      { id: 2, tipo: 'delivery', sucursalId: 1 },
      { id: 3, tipo: 'takeaway', sucursalId: null },
      { id: 4, tipo: 'mesa', sucursalId: 1 },
    ]])
    expect(await despacharPedidosSinDespachar(db, 6)).toBe(4)
    expect(updates).toHaveLength(1)
    expect(updates[0]).toMatchObject({ estado: 'archived' })
    expect(transacciones()).toBe(4)
    expect(admin).toEqual([
      [6, 'delivery', { sucursalId: 1 }],
      [6, 'takeaway', { sucursalId: null }],
      [6, 'mesa', { sucursalId: 1 }],
    ])
    expect(mozo).toHaveLength(1)
    expect(mozo[0][2]).toMatchObject({ event: 'remove', pedidoId: 4 })
  })

  test('sin pedidos no escribe ni avisa', async () => {
    const admin: unknown[] = []
    wsManager.broadcastAdminUpdate = (...a: any[]) => { admin.push(a) }
    const { db, updates } = dbFalsa([[]])
    expect(await despacharPedidosSinDespachar(db, 6)).toBe(0)
    expect(updates).toHaveLength(0)
    expect(admin).toHaveLength(0)
  })
})
