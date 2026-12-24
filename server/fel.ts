import type { Appointment, AppState, FelEmitter, FelStamp, Movement, Sale } from '../src/types'

const CERT_URL = 'https://certificador.feel.com.gt/fel/procesounificado/transaccion/v2/xml'
const NIT_URL = 'https://consultareceptores.feel.com.gt/rest/action'
export const FEL_PDF = 'https://report.feel.com.gt/ingfacereport/ingfacereport_documento?uuid='

export type FelConfig = {
  apiUser: string
  apiKey: string
  signUser: string
  signKey: string
  certUrl: string
  nitUrl: string
}

export type FelLine = { name: string; qty: number; price: number; service: boolean }

export type FelDocument = {
  identifier: string
  at: string
  clientName: string
  nit: string
  lines: FelLine[]
  discount: number
  total: number
}

type FetchLike = typeof fetch

export function loadFelConfig(env: NodeJS.ProcessEnv = process.env): FelConfig | null {
  const apiUser = env.FEL_API_USER?.trim() ?? ''
  const apiKey = env.FEL_API_KEY?.trim() ?? ''
  const signUser = env.FEL_SIGN_USER?.trim() ?? ''
  const signKey = env.FEL_SIGN_KEY?.trim() ?? ''
  if (!apiUser || !apiKey || !signUser || !signKey) return null
  return {
    apiUser,
    apiKey,
    signUser,
    signKey,
    certUrl: env.FEL_CERT_URL?.trim() || CERT_URL,
    nitUrl: env.FEL_NIT_URL?.trim() || NIT_URL,
  }
}

export function felStatus(config: FelConfig | null, emitter: FelEmitter | undefined) {
  return {
    configured: Boolean(config),
    emitterReady: emitterReady(emitter),
  }
}

export function emitterReady(emitter: FelEmitter | undefined): emitter is FelEmitter {
  if (!emitter) return false
  return Boolean(
    emitter.nit.trim() &&
      emitter.name.trim() &&
      emitter.tradeName.trim() &&
      emitter.establishment.trim() &&
      emitter.email.trim() &&
      emitter.address.trim() &&
      emitter.municipality.trim() &&
      emitter.department.trim() &&
      (emitter.affiliation === 'GEN' || emitter.affiliation === 'PEQ'),
  )
}

export function cleanFelEmitter(input: Partial<FelEmitter> | undefined): FelEmitter | null {
  if (!input || typeof input !== 'object') return null
  return {
    nit: nitKey(input.nit ?? ''),
    name: (input.name ?? '').trim().slice(0, 120),
    tradeName: (input.tradeName ?? '').trim().slice(0, 120),
    establishment: (input.establishment ?? '').trim().slice(0, 10) || '1',
    email: (input.email ?? '').trim().slice(0, 120),
    address: (input.address ?? '').trim().slice(0, 160),
    postalCode: (input.postalCode ?? '').trim().slice(0, 10) || '01001',
    municipality: (input.municipality ?? '').trim().slice(0, 60),
    department: (input.department ?? '').trim().slice(0, 60),
    affiliation: input.affiliation === 'PEQ' ? 'PEQ' : 'GEN',
  }
}

function nitKey(value: string) {
  return value.toUpperCase().replace(/[^0-9A-Z]/g, '')
}

function xml(value: string) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function money(value: number) {
  return (Math.round(value * 100) / 100).toFixed(2)
}

function round2(value: number) {
  return Math.round(value * 100) / 100
}

/** Fecha del DTE en hora de Guatemala. */
export function felWhen(iso: string) {
  const date = new Date(iso)
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Guatemala',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date)
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '00'
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}:${get('second')}-06:00`
}

function receptorId(nit: string) {
  const key = nitKey(nit)
  return !key || key === 'CF' ? 'CF' : key
}

/** Reparte el descuento entre las líneas para que la suma cuadre con el total cobrado. */
export function pricedLines(doc: FelDocument) {
  const gross = doc.lines.map((line) => round2(line.qty * line.price))
  const subtotal = round2(gross.reduce((sum, value) => sum + value, 0))
  const discount = round2(Math.max(0, Math.min(doc.discount, subtotal)))
  let left = discount
  return doc.lines.map((line, index) => {
    const share = index === doc.lines.length - 1 ? left : round2(subtotal > 0 ? (discount * gross[index]) / subtotal : 0)
    left = round2(left - share)
    const total = round2(gross[index] - share)
    return { ...line, gross: gross[index], discount: share, total }
  })
}

export function buildInvoiceXml(emitter: FelEmitter, doc: FelDocument) {
  const small = emitter.affiliation === 'PEQ'
  const lines = pricedLines(doc)
  const items = lines
    .map((line, index) => {
      const gravable = round2(line.total / 1.12)
      const taxAmount = round2(line.total - gravable)
      const tax = small
        ? ''
        : `<dte:Impuestos><dte:Impuesto><dte:NombreCorto>IVA</dte:NombreCorto><dte:CodigoUnidadGravable>1</dte:CodigoUnidadGravable><dte:MontoGravable>${money(gravable)}</dte:MontoGravable><dte:MontoImpuesto>${money(taxAmount)}</dte:MontoImpuesto></dte:Impuesto></dte:Impuestos>`
      const exempt = small
        ? `<dte:Impuestos><dte:Impuesto><dte:NombreCorto>IVA</dte:NombreCorto><dte:CodigoUnidadGravable>2</dte:CodigoUnidadGravable><dte:MontoGravable>${money(line.total)}</dte:MontoGravable><dte:MontoImpuesto>0.00</dte:MontoImpuesto></dte:Impuesto></dte:Impuestos>`
        : ''
      return `<dte:Item BienOServicio="${line.service ? 'S' : 'B'}" NumeroLinea="${index + 1}"><dte:Cantidad>${money(line.qty)}</dte:Cantidad><dte:UnidadMedida>UND</dte:UnidadMedida><dte:Descripcion>${xml(line.name)}</dte:Descripcion><dte:PrecioUnitario>${money(line.price)}</dte:PrecioUnitario><dte:Precio>${money(line.gross)}</dte:Precio><dte:Descuento>${money(line.discount)}</dte:Descuento>${tax || exempt}<dte:Total>${money(line.total)}</dte:Total></dte:Item>`
    })
    .join('')
  const taxTotal = small ? 0 : round2(lines.reduce((sum, line) => sum + round2(line.total - round2(line.total / 1.12)), 0))
  const phrases = small
    ? '<dte:Frase CodigoEscenario="1" TipoFrase="3"/>'
    : '<dte:Frase CodigoEscenario="1" TipoFrase="1"/><dte:Frase CodigoEscenario="1" TipoFrase="2"/>'
  const receptor = receptorId(doc.nit)
  const name = xml((doc.clientName || (receptor === 'CF' ? 'CONSUMIDOR FINAL' : doc.clientName)).trim() || 'CONSUMIDOR FINAL')
  return `<?xml version="1.0" encoding="UTF-8"?><dte:GTDocumento xmlns:dte="http://www.sat.gob.gt/dte/fel/0.2.0" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" Version="0.1"><dte:SAT ClaseDocumento="dte"><dte:DTE ID="DatosCertificados"><dte:DatosEmision ID="DatosEmision"><dte:DatosGenerales CodigoMoneda="GTQ" FechaHoraEmision="${felWhen(doc.at)}" Tipo="${small ? 'FPEQ' : 'FACT'}"/><dte:Emisor AfiliacionIVA="${emitter.affiliation}" CodigoEstablecimiento="${xml(emitter.establishment)}" CorreoEmisor="${xml(emitter.email)}" NITEmisor="${xml(nitKey(emitter.nit))}" NombreComercial="${xml(emitter.tradeName)}" NombreEmisor="${xml(emitter.name)}"><dte:DireccionEmisor><dte:Direccion>${xml(emitter.address)}</dte:Direccion><dte:CodigoPostal>${xml(emitter.postalCode || '01001')}</dte:CodigoPostal><dte:Municipio>${xml(emitter.municipality)}</dte:Municipio><dte:Departamento>${xml(emitter.department)}</dte:Departamento><dte:Pais>GT</dte:Pais></dte:DireccionEmisor></dte:Emisor><dte:Receptor IDReceptor="${xml(receptor)}" NombreReceptor="${name}"><dte:DireccionReceptor><dte:Direccion>CIUDAD</dte:Direccion><dte:CodigoPostal>${xml(emitter.postalCode || '01001')}</dte:CodigoPostal><dte:Municipio>${xml(emitter.municipality)}</dte:Municipio><dte:Departamento>${xml(emitter.department)}</dte:Departamento><dte:Pais>GT</dte:Pais></dte:DireccionReceptor></dte:Receptor><dte:Frases>${phrases}</dte:Frases><dte:Items>${items}</dte:Items><dte:Totales>${small ? '' : `<dte:TotalImpuestos><dte:TotalImpuesto NombreCorto="IVA" TotalMontoImpuesto="${money(taxTotal)}"/></dte:TotalImpuestos>`}<dte:GranTotal>${money(doc.total)}</dte:GranTotal></dte:Totales></dte:DatosEmision></dte:DTE></dte:SAT></dte:GTDocumento>`
}

/** XML de anulación según el manual de INFILE. El esquema público de la SAT usa otra forma; si INFILE lo rechaza, hay que confirmar con ellos. */
export function buildCancelXml(input: { uuid: string; nit: string; receptor: string; issuedAt: string; reason: string; at?: string }) {
  const when = felWhen(input.at ?? new Date().toISOString())
  return `<?xml version="1.0" encoding="UTF-8"?><dte:GTAnulacionDocumento xmlns:dte="http://www.sat.gob.gt/dte/fel/0.2.0" Version="0.1"><dte:SAT><dte:AnulacionDTE ID="DatosAnulacion"><dte:DatosAnulacion ID="DatosAnulacion"><dte:NumeroDocumentoAAnular>${xml(input.uuid)}</dte:NumeroDocumentoAAnular><dte:NITEmisor>${xml(nitKey(input.nit))}</dte:NITEmisor><dte:IDReceptor>${xml(receptorId(input.receptor))}</dte:IDReceptor><dte:FechaEmisionDocumentoAnular>${felWhen(input.issuedAt)}</dte:FechaEmisionDocumentoAnular><dte:FechaAnulacion>${when}</dte:FechaAnulacion><dte:MotivoAnulacion>${xml(input.reason.trim().slice(0, 255))}</dte:MotivoAnulacion></dte:DatosAnulacion></dte:AnulacionDTE></dte:SAT></dte:GTAnulacionDocumento>`
}

type InfileReply = {
  resultado?: boolean
  descripcion?: string
  uuid?: string | null
  serie?: string | null
  numero?: string | null
  descripcion_alertas_infile?: { mensaje_error?: string }[] | string[]
  descripcion_alertas_sat?: { mensaje_error?: string }[]
}

function alertText(reply: InfileReply) {
  const infile = (reply.descripcion_alertas_infile ?? []).map((item) => (typeof item === 'string' ? item : item.mensaje_error ?? '')).filter(Boolean)
  const sat = (reply.descripcion_alertas_sat ?? []).map((item) => item.mensaje_error ?? '').filter(Boolean)
  return [...sat, ...infile].join(' ')
}

async function postXml(config: FelConfig, identifier: string, body: string, fetcher: FetchLike) {
  const response = await fetcher(config.certUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/xml',
      UsuarioAPI: config.apiUser,
      LlaveAPI: config.apiKey,
      UsuarioFirma: config.signUser,
      LlaveFirma: config.signKey,
      Identificador: identifier,
    },
    body,
  })
  const reply = (await response.json().catch(() => ({}))) as InfileReply
  if (!response.ok && !reply.descripcion) throw new Error(`INFILE respondió ${response.status}.`)
  return reply
}

export async function certifyDocument(config: FelConfig, emitter: FelEmitter, doc: FelDocument, fetcher: FetchLike = fetch): Promise<FelStamp> {
  const reply = await postXml(config, doc.identifier, buildInvoiceXml(emitter, doc), fetcher)
  const warning = alertText(reply)
  if (!reply.resultado || !reply.uuid) {
    return { status: 'error', identifier: doc.identifier, error: reply.descripcion || warning || 'INFILE no certificó el documento.', warning: warning || undefined }
  }
  return {
    status: 'certificada',
    identifier: doc.identifier,
    uuid: reply.uuid,
    serie: reply.serie ?? undefined,
    numero: reply.numero ?? undefined,
    certifiedAt: new Date().toISOString(),
    warning: warning || undefined,
  }
}

export async function cancelDocument(
  config: FelConfig,
  input: { uuid: string; nit: string; receptor: string; issuedAt: string; reason: string; identifier: string },
  fetcher: FetchLike = fetch,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const reply = await postXml(config, input.identifier, buildCancelXml(input), fetcher)
  if (!reply.resultado) return { ok: false, error: reply.descripcion || alertText(reply) || 'INFILE no anuló el documento.' }
  return { ok: true }
}

export async function lookupNit(config: FelConfig, nit: string, fetcher: FetchLike = fetch) {
  const response = await fetcher(config.nitUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ emisor_codigo: config.apiUser, emisor_clave: config.apiKey, nit_consulta: nitKey(nit) }),
  })
  const reply = (await response.json().catch(() => ({}))) as { resultado?: boolean; razon_social?: string | null; descripcion?: string }
  if (!reply.resultado || !reply.razon_social) return { ok: false as const, error: reply.descripcion || 'NIT no encontrado.' }
  return { ok: true as const, name: reply.razon_social }
}

export function saleDocument(sale: Sale): FelDocument {
  return {
    identifier: `venta-${sale.id}`,
    at: sale.at,
    clientName: sale.clientName,
    nit: sale.nit ?? 'CF',
    lines: sale.lines.map((line) => ({ name: line.name, qty: line.qty, price: line.price, service: !line.productId })),
    discount: sale.discount,
    total: sale.total,
  }
}

export function movementDocument(movement: Movement, appointment: Appointment | undefined): FelDocument {
  const name = appointment ? `${appointment.service}${appointment.petName ? ` · ${appointment.petName}` : ''}` : movement.concept
  return {
    identifier: `cobro-${movement.id}`,
    at: movement.at || `${movement.date}T12:00:00-06:00`,
    clientName: appointment?.clientName ?? '',
    nit: 'CF',
    lines: [{ name, qty: 1, price: movement.amount, service: true }],
    discount: 0,
    total: movement.amount,
  }
}

export function stampSale(state: AppState, saleId: string, stamp: FelStamp): AppState {
  return {
    ...state,
    sales: (state.sales ?? []).map((item) => (item.id === saleId ? { ...item, fel: stamp } : item)),
    movements: state.movements.map((item) => (item.saleId === saleId && item.type === 'ingreso' && !item.reverses ? { ...item, fel: stamp } : item)),
  }
}

export function stampMovement(state: AppState, movementId: string, stamp: FelStamp): AppState {
  return { ...state, movements: state.movements.map((item) => (item.id === movementId ? { ...item, fel: stamp } : item)) }
}
