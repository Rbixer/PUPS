import { describe, expect, it, vi } from 'vitest'
import { constanciaPdf, jpegSize, loadJpeg } from '../src/constanciaPdf'

const JPEG = Uint8Array.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xdb, 0x00, 0x43, 0x00,
  0x08, 0x06, 0x06, 0x07, 0x06, 0x05, 0x08, 0x07, 0x07, 0x07, 0x09, 0x09, 0x08, 0x0a, 0x0c, 0x14, 0x0d, 0x0c, 0x0b, 0x0b, 0x0c, 0x19, 0x12, 0x13, 0x0f,
  0x14, 0x1d, 0x1a, 0x1f, 0x1e, 0x1d, 0x1a, 0x1c, 0x1c, 0x20, 0x24, 0x2e, 0x27, 0x20, 0x22, 0x2c, 0x23, 0x1c, 0x1c, 0x28, 0x37, 0x29, 0x2c, 0x30, 0x31,
  0x34, 0x34, 0x34, 0x1f, 0x27, 0x39, 0x3d, 0x38, 0x32, 0x3c, 0x2e, 0x33, 0x34, 0x32, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01, 0x11, 0x00,
  0xff, 0xc4, 0x00, 0x14, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x7f, 0x00,
  0xff, 0xd9,
])

describe('pdf de la constancia', () => {
  it('arma un archivo PDF con el folio, el nombre y la foto', () => {
    expect(jpegSize(JPEG)).toEqual({ width: 1, height: 1 })
    const bytes = constanciaPdf({
      folio: 910,
      when: '24 nov 2026 · 10:00',
      packageLabel: 'Estándar',
      petName: 'Nube',
      encargado: ['Ana López', '5555 2222'],
      pet: ['Nube · 1001 · French'],
      voice: 'Hoy fui a grooming. Me llamo Nube y me realizaron lo siguiente.',
      ingreso: ['Sí · Nudos'],
      egreso: ['Sí · Baño'],
      behavior: ['Sin dificultad · Baño'],
      recommendations: 'Cepillar en casa',
      cancelReason: 'El perrito no se dejó',
      photos: [{ label: 'Antes', jpeg: JPEG }],
      conformeUrl: 'https://44-204-98-229.sslip.io/conforme/abc',
      ackedLabel: '',
    })
    const file = new TextDecoder('latin1').decode(bytes)
    expect(file.startsWith('%PDF-1.4')).toBe(true)
    expect(file.endsWith('%%EOF')).toBe(true)
    expect(file).toContain('436f6e7374616e636961')
    expect(file).toContain('4e756265')
    expect(file).toContain('4d6f7469766f206465206c612063616e63656c616369')
    expect(file).toContain('/Filter /DCTDecode')
    expect(file).toContain('/Count 1')
  })

  it('trae la foto ya guardada en el servidor para meterla al PDF', async () => {
    const asked: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      asked.push(url)
      return url.endsWith('.jpg') ? new Response(JPEG, { status: 200 }) : new Response('', { status: 404 })
    })
    try {
      expect(await loadJpeg('/api/media/abc.jpg')).toEqual(JPEG)
      expect(await loadJpeg('/api/media/falta.jpg.png')).toBeNull()
      expect(await loadJpeg('')).toBeNull()
      const base64 = btoa(String.fromCharCode(...JPEG))
      expect(await loadJpeg(`data:image/jpeg;base64,${base64}`)).toEqual(JPEG)
      expect(asked).toEqual(['/api/media/abc.jpg', '/api/media/falta.jpg.png'])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('acomoda cuatro fotos de formas distintas dentro de la hoja', () => {
    const bytes = constanciaPdf({
      folio: 1,
      when: 'hoy',
      packageLabel: 'Estándar',
      petName: 'Nube',
      encargado: [],
      pet: [],
      voice: 'Hola',
      ingreso: [],
      egreso: [],
      behavior: [],
      recommendations: '',
      photos: ['Antes', 'Durante', 'Durante', 'Después'].map((label) => ({ label, jpeg: JPEG })),
      conformeUrl: '',
      ackedLabel: '',
    })
    const file = new TextDecoder('latin1').decode(bytes)
    expect(file.match(/\/Subtype \/Image/g)).toHaveLength(4)
  })
})