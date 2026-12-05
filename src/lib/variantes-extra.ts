/**
 * Grupos de variantes extra de un producto (3º grupo en adelante).
 *
 * El grupo 1 (`variantes`, precio absoluto) y el 2 (`variantesSecundarias`, precio
 * adicional) conservan su contrato histórico. Los grupos 3+ siguen la regla del 2:
 * una opción obligatoria por grupo, cuyo precio se suma al base. El título de cada
 * uno vive en `producto.titulos_variantes_extra` (índice i = grupo i + 3) y la
 * elección del cliente se copia en `item_pedido_unificado.variantes_extra`.
 */

export const PRIMER_GRUPO_EXTRA = 3

export type OpcionVariante = { id: number; nombre: string; precio: string | number; grupo: number; productoId?: number }

export type GrupoVariantesExtra<O = OpcionVariante> = {
  grupo: number
  titulo: string
  opciones: O[]
}

/** Elección guardada en el ítem del pedido. */
export type VarianteExtraElegida = { grupo: number; id: number; nombre: string; precio: number }

export function tituloPorDefecto(grupo: number): string {
  return `Elegí también la opción ${grupo}`
}

function titulos(valor: unknown): string[] {
  let lista = valor
  if (typeof lista === 'string') {
    try { lista = JSON.parse(lista) } catch { return [] }
  }
  return Array.isArray(lista) ? lista.map((t) => (typeof t === 'string' ? t : '')) : []
}

/**
 * Arma `gruposVariantesExtra` de un producto con sus variantes (de cualquier grupo)
 * y los títulos guardados. Sólo grupos 3+ con al menos una opción, en orden.
 */
export function gruposVariantesExtra<O extends { grupo: number }>(
  variantes: O[],
  titulosGuardados: unknown,
): GrupoVariantesExtra<O>[] {
  const nombres = titulos(titulosGuardados)
  const porGrupo = new Map<number, O[]>()
  for (const v of variantes) {
    if (v.grupo < PRIMER_GRUPO_EXTRA) continue
    const lista = porGrupo.get(v.grupo) ?? []
    lista.push(v)
    porGrupo.set(v.grupo, lista)
  }
  return [...porGrupo.entries()]
    .sort(([a], [b]) => a - b)
    .map(([grupo, opciones]) => ({
      grupo,
      titulo: nombres[grupo - PRIMER_GRUPO_EXTRA]?.trim() || tituloPorDefecto(grupo),
      opciones,
    }))
}

/** Lee el snapshot guardado en el ítem (JSON o string). */
export function leerVariantesExtra(valor: unknown): VarianteExtraElegida[] | null {
  let lista = valor
  if (typeof lista === 'string') {
    try { lista = JSON.parse(lista) } catch { return null }
  }
  if (!Array.isArray(lista)) return null
  const limpias = lista
    .filter((v): v is Record<string, unknown> => !!v && typeof v === 'object')
    .map((v) => ({ grupo: Number(v.grupo), id: Number(v.id), nombre: String(v.nombre ?? ''), precio: Number(v.precio ?? 0) }))
    .filter((v) => Number.isFinite(v.grupo) && Number.isFinite(v.id) && v.nombre)
    .sort((a, b) => a.grupo - b.grupo)
  return limpias.length ? limpias : null
}

/** Ids pedidos, sin repetidos ni basura. */
export function idsVariantesExtra(valor: unknown): number[] {
  if (!Array.isArray(valor)) return []
  return [...new Set(valor.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
}

export type ResultadoVariantesExtra =
  | { ok: true; elegidas: VarianteExtraElegida[]; adicional: number }
  | { ok: false; error: string }

/**
 * Valida la elección de un ítem contra las variantes del producto.
 * `opciones` son todas las variantes de grupo 3+ del producto (activas).
 * `exigirTodos`: la tienda pública exige una opción por grupo; POS/mozos/salón no
 * (igual que con la segunda variante).
 */
export function resolverVariantesExtra(
  opciones: OpcionVariante[],
  idsPedidos: unknown,
  { exigirTodos }: { exigirTodos: boolean },
): ResultadoVariantesExtra {
  const ids = idsVariantesExtra(idsPedidos)
  const porId = new Map(opciones.filter((o) => o.grupo >= PRIMER_GRUPO_EXTRA).map((o) => [Number(o.id), o]))
  const elegidas: VarianteExtraElegida[] = []
  const grupos = new Set<number>()
  for (const id of ids) {
    const opcion = porId.get(id)
    if (!opcion) return { ok: false, error: 'Una de las opciones elegidas no pertenece al producto' }
    if (grupos.has(opcion.grupo)) return { ok: false, error: 'Elegí una sola opción por grupo' }
    grupos.add(opcion.grupo)
    elegidas.push({ grupo: opcion.grupo, id: Number(opcion.id), nombre: opcion.nombre, precio: Number(opcion.precio) || 0 })
  }
  if (exigirTodos) {
    const requeridos = new Set([...porId.values()].map((o) => o.grupo))
    for (const g of requeridos) {
      if (!grupos.has(g)) return { ok: false, error: 'Falta elegir una opción del producto' }
    }
  }
  elegidas.sort((a, b) => a.grupo - b.grupo)
  const adicional = elegidas.reduce((suma, v) => suma + v.precio, 0)
  return { ok: true, elegidas, adicional }
}

/** Texto para comandas y mensajes: "Danny · Bank". */
export function nombresVariantesExtra(valor: unknown): string[] {
  return (leerVariantesExtra(valor) ?? []).map((v) => v.nombre)
}

/** Entrada de create/update: grupos en orden (posición 0 = grupo 3). */
export type GrupoVariantesExtraEntrada = {
  titulo: string
  opciones: Array<{ id?: number; nombre: string; precio: number }>
}

export function normalizarGruposEntrada(grupos: GrupoVariantesExtraEntrada[]) {
  return grupos
    .map((g) => ({ titulo: g.titulo.trim(), opciones: g.opciones.filter((o) => o.nombre.trim()) }))
    .filter((g) => g.opciones.length > 0)
    .map((g, i) => ({ ...g, grupo: PRIMER_GRUPO_EXTRA + i }))
}
