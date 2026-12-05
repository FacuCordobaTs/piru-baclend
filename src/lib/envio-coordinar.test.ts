import { describe, expect, test } from 'bun:test'
import { distanciaKm, puedeCoordinarEnvio } from './envio-coordinar'

// Santa Fe capital (plaza 25 de Mayo) y puntos de referencia.
const local = { envioCoordinarFueraZona: true, envioCoordinarRadioKm: 15, direccionLat: '-31.6476', direccionLng: '-60.7088' }
const barrioNorte = { lat: -31.5900, lng: -60.7000 } // ~6,4 km
const rosario = { lat: -32.9468, lng: -60.6393 } // ~145 km

describe('coordinar el envío fuera de zona', () => {
  test('distancia aproximada', () => {
    expect(distanciaKm({ lat: -31.6476, lng: -60.7088 }, barrioNorte)).toBeGreaterThan(5)
    expect(distanciaKm({ lat: -31.6476, lng: -60.7088 }, barrioNorte)).toBeLessThan(8)
  })

  test('dentro del radio de la ciudad se puede coordinar', () => {
    expect(puedeCoordinarEnvio(local, barrioNorte)).toBe(true)
  })

  test('otra ciudad no', () => {
    expect(puedeCoordinarEnvio(local, rosario)).toBe(false)
  })

  test('apagado o sin ubicación del local no', () => {
    expect(puedeCoordinarEnvio({ ...local, envioCoordinarFueraZona: false }, barrioNorte)).toBe(false)
    expect(puedeCoordinarEnvio({ ...local, direccionLat: null }, barrioNorte)).toBe(false)
    expect(puedeCoordinarEnvio(null, barrioNorte)).toBe(false)
  })

  test('respeta el radio configurado', () => {
    expect(puedeCoordinarEnvio({ ...local, envioCoordinarRadioKm: 3 }, barrioNorte)).toBe(false)
  })
})
