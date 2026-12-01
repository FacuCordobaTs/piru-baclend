import { beforeEach, describe, expect, test } from 'bun:test'
import { elegirDireccion, partirDireccion, reiniciarProveedorDirecciones, sugerirDirecciones } from './direcciones'

type Respuesta = { status?: number; body: unknown }

/** fetch falso: responde según el host/camino y anota cada llamada. */
function fetchFalso(rutas: Record<string, Respuesta>) {
  const llamadas: string[] = []
  const f = async (input: string) => {
    llamadas.push(input)
    const clave = Object.keys(rutas).find((k) => input.includes(k))
    const r = clave ? rutas[clave] : { status: 404, body: {} }
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200 })
  }
  return { f, llamadas }
}

const cerca = { lat: -31.63, lng: -60.7 }

beforeEach(() => reiniciarProveedorDirecciones())

describe('sugerirDirecciones', () => {
  test('usa Places (New) cuando está habilitado', async () => {
    const { f } = fetchFalso({
      'places:autocomplete': {
        body: {
          suggestions: [
            { placePrediction: { placeId: 'ChIJabcdefghij', structuredFormat: { mainText: { text: 'Espora 811' }, secondaryText: { text: 'Santa Fe, Argentina' } } } },
          ],
        },
      },
    })
    const r = await sugerirDirecciones('Espora 811', cerca, 'sesion-1234', { apiKey: 'k', fetch: f })
    expect(r).toEqual({ success: true, data: [{ id: 'n:ChIJabcdefghij', principal: 'Espora 811', secundario: 'Santa Fe, Argentina' }] })
  })

  test('si Places (New) no está habilitado pasa al legado y lo recuerda', async () => {
    const { f, llamadas } = fetchFalso({
      'places:autocomplete': { status: 403, body: { error: { status: 'PERMISSION_DENIED' } } },
      'place/autocomplete': {
        body: { status: 'OK', predictions: [{ place_id: 'ChIJlegado12345', structured_formatting: { main_text: 'Espora 811', secondary_text: 'Santa Fe' } }] },
      },
    })
    const r = await sugerirDirecciones('Espora 811', cerca, null, { apiKey: 'k', fetch: f })
    expect(r.success && r.data[0].id).toBe('l:ChIJlegado12345')
    await sugerirDirecciones('Espora 81', cerca, null, { apiKey: 'k', fetch: f })
    // La segunda búsqueda va directo al legado.
    expect(llamadas.filter((u) => u.includes('places:autocomplete'))).toHaveLength(1)
  })

  test('sin Places cae en Geocoding con las coordenadas ya puestas', async () => {
    const { f } = fetchFalso({
      'places:autocomplete': { status: 403, body: {} },
      'place/autocomplete': { body: { status: 'REQUEST_DENIED' } },
      'geocode/json': {
        body: { status: 'OK', results: [{ formatted_address: 'Espora 811, S3000 Santa Fe, Argentina', geometry: { location: { lat: -31.6, lng: -60.7 } } }] },
      },
    })
    const r = await sugerirDirecciones('Espora 811', cerca, null, { apiKey: 'k', fetch: f })
    expect(r).toEqual({
      success: true,
      data: [{
        id: 'g:0',
        principal: 'Espora 811',
        secundario: 'Santa Fe, Argentina',
        ubicacion: { direccion: 'Espora 811, S3000 Santa Fe, Argentina', lat: -31.6, lng: -60.7 },
      }],
    })
  })

  test('texto corto no consulta a Google', async () => {
    const { f, llamadas } = fetchFalso({})
    expect(await sugerirDirecciones('Es', cerca, null, { apiKey: 'k', fetch: f })).toEqual({ success: true, data: [] })
    expect(llamadas).toHaveLength(0)
  })

  test('sin clave avisa sin romper', async () => {
    const r = await sugerirDirecciones('Espora 811', cerca, null, { apiKey: '', fetch: fetchFalso({}).f })
    expect(r.success).toBe(false)
  })
})

describe('elegirDireccion', () => {
  test('ubica una sugerencia de Places (New)', async () => {
    const { f } = fetchFalso({
      'v1/places/ChIJabcdefghij': { body: { formattedAddress: 'Espora 811, Santa Fe', location: { latitude: -31.6, longitude: -60.7 } } },
    })
    const r = await elegirDireccion('n:ChIJabcdefghij', 'sesion-1234', { apiKey: 'k', fetch: f })
    expect(r).toEqual({ success: true, data: { direccion: 'Espora 811, Santa Fe', lat: -31.6, lng: -60.7 } })
  })

  test('ubica una sugerencia del legado', async () => {
    const { f } = fetchFalso({
      'place/details': { body: { status: 'OK', result: { formatted_address: 'Espora 811', geometry: { location: { lat: -31.6, lng: -60.7 } } } } },
    })
    const r = await elegirDireccion('l:ChIJlegado12345', null, { apiKey: 'k', fetch: f })
    expect(r.success && r.data.lat).toBe(-31.6)
  })

  test('rechaza ids inventados', async () => {
    const { f, llamadas } = fetchFalso({})
    expect((await elegirDireccion('x:algo', null, { apiKey: 'k', fetch: f })).success).toBe(false)
    expect((await elegirDireccion('n:../../otra', null, { apiKey: 'k', fetch: f })).success).toBe(false)
    expect(llamadas).toHaveLength(0)
  })
})

test('partirDireccion separa calle de ciudad y saca el CPA', () => {
  expect(partirDireccion('Espora 811, S3000FRX Santa Fe, Argentina')).toEqual({ principal: 'Espora 811', secundario: 'Santa Fe, Argentina' })
})
