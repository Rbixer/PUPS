import { describe, expect, it } from 'vitest'
import { buildCancelXml, buildInvoiceXml, certifyDocument, loadFelConfig, lookupNit, pricedLines, type FelDocument } from '../server/fel'
import type { FelEmitter } from '../src/types'

const emitter: FelEmitter = {
  nit: '1234567-8',
  name: 'PUP S',
  tradeName: "PUP'S",
  establishment: '1',
  email: 'caja@pups.gt',
  address: 'Zona 1',
  postalCode: '01001',
  municipality: 'GUATEMALA',
  department: 'GUATEMALA',
  affiliation: 'GEN',
}

const doc: FelDocument = {
  identifier: 'venta-1',
  at: '2026-12-22T18:00:00.000Z',
  clientName: 'Ana',
  nit: 'CF',
  lines: [{ name: 'Baño', qty: 1, price: 112, service: true }],
  discount: 0,
  total: 112,
}

describe('factura electrónica', () => {
  it('sin llaves no hay configuración', () => {
    expect(loadFelConfig({})).toBeNull()
  })

  it('arma una factura de régimen general con IVA incluido', () => {
    const xml = buildInvoiceXml(emitter, doc)
    expect(xml).toContain('Tipo="FACT"')
    expect(xml).toContain('AfiliacionIVA="GEN"')
    expect(xml).toContain('IDReceptor="CF"')
    expect(xml).toContain('<dte:MontoGravable>100.00</dte:MontoGravable>')
    expect(xml).toContain('<dte:MontoImpuesto>12.00</dte:MontoImpuesto>')
    expect(xml).toContain('<dte:GranTotal>112.00</dte:GranTotal>')
    expect(xml).toContain('NITEmisor="12345678"')
  })

  it('el pequeño contribuyente sale como FPEQ y sin IVA', () => {
    const xml = buildInvoiceXml({ ...emitter, affiliation: 'PEQ' }, doc)
    expect(xml).toContain('Tipo="FPEQ"')
    expect(xml).toContain('CodigoUnidadGravable>2<')
    expect(xml).toContain('TipoFrase="3"')
  })

  it('reparte el descuento y cuadra el total', () => {
    const lines = pricedLines({ ...doc, lines: [{ name: 'A', qty: 1, price: 60, service: false }, { name: 'B', qty: 1, price: 40, service: false }], discount: 10, total: 90 })
    expect(lines.reduce((sum, line) => sum + line.total, 0)).toBe(90)
  })

  it('guarda el UUID cuando INFILE certifica', async () => {
    const config = loadFelConfig({ FEL_API_USER: 'u', FEL_API_KEY: 'k', FEL_SIGN_USER: 'u', FEL_SIGN_KEY: 'f' })
    expect(config).not.toBeNull()
    const stamp = await certifyDocument(config!, emitter, doc, async () => new Response(JSON.stringify({ resultado: true, uuid: 'aaaa-bbbb', serie: 'AAAA', numero: '1' }), { status: 200 }))
    expect(stamp).toMatchObject({ status: 'certificada', uuid: 'aaaa-bbbb', serie: 'AAAA', numero: '1' })
  })

  it('el IVA de cada línea cuadra con el total cobrado', () => {
    const xml = buildInvoiceXml(emitter, { ...doc, lines: [{ name: 'Baño', qty: 1, price: 50, service: true }], total: 50 })
    expect(xml).toContain('<dte:MontoGravable>44.64</dte:MontoGravable>')
    expect(xml).toContain('<dte:MontoImpuesto>5.36</dte:MontoImpuesto>')
    expect(xml).toContain('<dte:GranTotal>50.00</dte:GranTotal>')
  })

  it('arma la anulación con el UUID certificado', () => {
    const xml = buildCancelXml({
      uuid: 'aaaa-bbbb',
      nit: '1234567-8',
      receptor: 'CF',
      issuedAt: '2026-12-22T18:00:00.000Z',
      reason: 'Error de cobro',
      at: '2026-12-22T19:00:00.000Z',
    })
    expect(xml).toContain('<dte:NumeroDocumentoAAnular>aaaa-bbbb</dte:NumeroDocumentoAAnular>')
    expect(xml).toContain('<dte:MotivoAnulacion>Error de cobro</dte:MotivoAnulacion>')
  })

  it('consulta el nombre del NIT', async () => {
    const config = loadFelConfig({ FEL_API_USER: 'u', FEL_API_KEY: 'k', FEL_SIGN_USER: 'u', FEL_SIGN_KEY: 'f' })!
    const found = await lookupNit(config, '12345678', async () => new Response(JSON.stringify({ resultado: true, razon_social: 'CLIENTE SA' }), { status: 200 }))
    expect(found).toEqual({ ok: true, name: 'CLIENTE SA' })
  })
})
