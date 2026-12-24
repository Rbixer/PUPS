import type { CloseFormDay, ExpenseRow, FormRow } from './closePdf'
import type { DailyCut } from './dailyCut'
import type { DepositSettlement } from './types'
import { longDate, money } from './format'
import { periodTotals } from './ops'
import { installedApp } from './standalone'

const PAGE_W = 612
const PAGE_H = 792
const MARGIN = 42
const BOTTOM = 48
const CONTENT_W = PAGE_W - MARGIN * 2

export type ConstanciaPdfInput = {
  folio: number
  when: string
  packageLabel: string
  petName: string
  encargado: string[]
  pet: string[]
  voice: string
  ingreso: string[]
  egreso: string[]
  behavior: string[]
  recommendations: string
  /** Motivo si la visita se canceló. Va debajo de las observaciones. */
  cancelReason?: string
  photos: { label: string; jpeg: Uint8Array }[]
  conformeUrl: string
  /** QR del conforme en JPEG; si falta, el PDF lleva solo el enlace. */
  qr?: Uint8Array
  ackedLabel: string
}

type ImageUse = { name: string; data: Uint8Array; width: number; height: number }
type Page = { commands: string[]; images: ImageUse[] }

/** Arma el PDF de la constancia. El celular lo guarda como archivo, sin el cuadro de imprimir. */
export function constanciaPdf(input: ConstanciaPdfInput) {
  const pages: Page[] = []
  let page: Page = { commands: [], images: [] }
  let cursor = PAGE_H - MARGIN

  const open = () => {
    page = { commands: [], images: [] }
    pages.push(page)
    cursor = PAGE_H - MARGIN
  }
  const need = (height: number) => {
    if (cursor - height < BOTTOM) open()
  }
  const gap = (amount: number) => {
    cursor -= amount
  }
  const write = (value: string, size: number, bold: boolean, color: string, x = MARGIN, width = CONTENT_W) => {
    for (const line of wrap(value, size, width)) {
      need(size + 3)
      cursor -= size
      text(page.commands, line, x, cursor, size, bold, color)
      gap(3)
    }
  }

  open()
  write("PUP'S · Pet Shop y Grooming", 9, true, '5C6168')
  write('Constancia de grooming', 18, true, '17191D')
  write(`#${input.folio} · ${input.when} · ${input.packageLabel}`, 10, false, '5C6168')
  gap(8)
  rule(page.commands, cursor)
  gap(14)

  write('Encargado', 8, true, '5C6168')
  for (const line of input.encargado.length ? input.encargado : ['—']) write(line, 11, false, '17191D')
  gap(6)
  write('Perrito', 8, true, '5C6168')
  for (const line of input.pet.length ? input.pet : [input.petName || '—']) write(line, 11, false, '17191D')
  gap(10)
  write(input.voice, 11, false, '17191D')
  gap(8)

  section('Ingreso', input.ingreso)
  section('Egreso', input.egreso)
  section('Cómo se portó', input.behavior)
  if (input.recommendations.trim()) {
    write('Observaciones o recomendaciones', 8, true, '5C6168')
    write(input.recommendations.trim(), 11, false, '17191D')
    gap(8)
  }
  if (input.cancelReason?.trim()) {
    write('Motivo de la cancelación', 8, true, '5C6168')
    write(input.cancelReason.trim(), 11, false, '17191D')
    gap(8)
  }

  const photos = input.photos.flatMap((item) => {
    const size = jpegSize(item.jpeg)
    return size ? [{ ...item, ...size }] : []
  })
  if (photos.length) {
    write('Fotos', 8, true, '5C6168')
    const slot = Math.min(170, (CONTENT_W - (photos.length - 1) * 8) / photos.length)
    const box = 160
    const fit = photos.map((item) => {
      const scale = Math.min(slot / item.width, box / item.height)
      return { width: item.width * scale, height: item.height * scale }
    })
    const height = Math.max(...fit.map((item) => item.height))
    need(height + 16)
    let x = MARGIN
    const bottom = cursor - height
    photos.forEach((item, index) => {
      const drawW = fit[index].width
      const drawH = fit[index].height
      const name = `Im${page.images.length + 1}`
      page.images.push({ name, data: item.jpeg, width: item.width, height: item.height })
      page.commands.push(`q ${num(drawW)} 0 0 ${num(drawH)} ${num(x)} ${num(bottom + (height - drawH))} cm /${name} Do Q`)
      text(page.commands, item.label, x, bottom - 11, 8, false, '5C6168')
      x += drawW + 8
      if (index === photos.length - 1) cursor = bottom - 16
    })
  }

  if (input.ackedLabel) write(input.ackedLabel, 10, true, '17191D')
  else if (input.conformeUrl) {
    write('Conforme', 8, true, '5C6168')
    const qr = input.qr ? jpegSize(input.qr) : null
    if (input.qr && qr) {
      const side = 78
      need(side + 6)
      const bottom = cursor - side
      const name = `Im${page.images.length + 1}`
      page.images.push({ name, data: input.qr, width: qr.width, height: qr.height })
      page.commands.push(`q ${num(side)} 0 0 ${num(side)} ${num(MARGIN)} ${num(bottom)} cm /${name} Do Q`)
      cursor = bottom - 6
      write('Escanea el código con el celular o abre este enlace:', 9, false, '5C6168')
    }
    write(input.conformeUrl, 9, false, '17191D')
  }
  gap(8)
  write(`PUP'S · Pet Shop y Grooming · Constancia #${input.folio}`, 8, false, '5C6168')

  return build(pages, `Constancia #${input.folio} · ${input.petName}`)

  function section(title: string, lines: string[]) {
    if (!lines.length) return
    write(title, 8, true, '5C6168')
    for (const line of lines) write(line, 10, false, '17191D')
    gap(6)
  }
}

type GridCell = { text: string; align?: 'left' | 'right' | 'center'; bold?: boolean }
type GridRow = { cells: GridCell[]; fill?: number; size?: number }

function fitLine(value: string, size: number, width: number) {
  const clean = value.trim()
  if (!clean || measure(clean, size) <= width) return clean
  let out = ''
  for (const char of clean) {
    if (measure(`${out}${char}...`, size) > width) return `${out}...`
    out += char
  }
  return out
}

function paintGrid(commands: string[], x: number, top: number, widths: number[], rows: GridRow[], rowH = 15) {
  const width = widths.reduce((sum, item) => sum + item, 0)
  let y = top
  for (const row of rows) {
    const height = rowH
    y -= height
    if (row.fill != null) commands.push(`${row.fill} ${row.fill} ${row.fill} rg ${num(x)} ${num(y)} ${num(width)} ${num(height)} re f`)
    commands.push(`0.28 0.28 0.28 RG 0.6 w ${num(x)} ${num(y)} ${num(width)} ${num(height)} re S`)
    let cursor = x
    const size = row.size ?? 7
    widths.forEach((cellWidth, index) => {
      if (index > 0) commands.push(`0.28 0.28 0.28 RG 0.45 w ${num(cursor)} ${num(y)} m ${num(cursor)} ${num(y + height)} l S`)
      const cell = row.cells[index] ?? { text: '' }
      const shown = fitLine(cell.text, size, cellWidth - 6)
      if (shown) {
        const textWidth = measure(shown, size)
        const align = cell.align ?? 'left'
        const left = align === 'right' ? cursor + cellWidth - 3 - textWidth : align === 'center' ? cursor + (cellWidth - textWidth) / 2 : cursor + 3
        text(commands, shown, left, y + 4.2, size, Boolean(cell.bold), '17191D')
      }
      cursor += cellWidth
    })
  }
  return y
}

const qtyText = (value: number) => (value ? String(value) : '')
const amountText = (value: number, keepZero = true) => (value || keepZero ? money(value) : '')

function docRows(rows: FormRow[], totalLabel: string): GridRow[] {
  const qty = rows.reduce((sum, row) => sum + row.qty, 0)
  const amount = rows.reduce((sum, row) => sum + row.amount, 0)
  return [
    ...rows.map((row) => ({ cells: [{ text: row.label }, { text: qtyText(row.qty), align: 'right' as const }, { text: amountText(row.amount), align: 'right' as const }] })),
    { fill: 0.9, cells: [{ text: totalLabel, bold: true }, { text: qtyText(qty), align: 'right', bold: true }, { text: money(amount), align: 'right', bold: true }] },
  ]
}

function expenseRows(rows: ExpenseRow[], total: number): GridRow[] {
  const shown = rows.slice(0, 12)
  const body: GridRow[] = shown.map((row) => ({ cells: [{ text: row.concept }, { text: money(row.amount), align: 'right' }] }))
  if (rows.length > shown.length) {
    const rest = rows.slice(shown.length).reduce((sum, row) => sum + row.amount, 0)
    body.push({ cells: [{ text: `Y ${rows.length - shown.length} gastos más` }, { text: money(rest), align: 'right' }] })
  }
  if (!body.length) body.push({ cells: [{ text: 'Sin gastos este día' }, { text: '', align: 'right' }] })
  body.push({ cells: [{ text: 'TOTAL GASTOS', bold: true }, { text: money(total), align: 'right', bold: true }] })
  return body
}

/** Una hoja por día, con la tabla del cierre que se llena en el local. */
export function cashClosePdf(input: { title: string; days: CloseFormDay[] }) {
  const pages: Page[] = []
  let page: Page = { commands: [], images: [] }
  const open = () => {
    page = { commands: [], images: [] }
    pages.push(page)
  }
  const commands = () => page.commands

  if (!input.days.length) {
    open()
    text(commands(), "PUP'S · Pet Shop y Grooming", MARGIN, PAGE_H - MARGIN, 12, true, '17191D')
    text(commands(), 'Todavía no hay cortes.', MARGIN, PAGE_H - MARGIN - 22, 11, false, '17191D')
    return build(pages, input.title)
  }

  for (const day of input.days) drawForm(day)
  return build(pages, input.title)

  function drawForm(day: CloseFormDay) {
    open()
    const draw = commands()
    const title = 'PUPS PETSHOP & GROOMING'
    text(draw, title, (PAGE_W - measure(title, 13)) / 2, 748, 13, true, '17191D')

    const headTop = 732
    const headH = 42
    const leftX = 36
    const leftW = 268
    const rightX = 320
    const rightW = 256
    paintGrid(draw, leftX, headTop, [92, leftW - 92], [
      { cells: [{ text: 'CORTE DE CAJA No.', bold: true }, { text: day.number, align: 'center', bold: true }] },
      { cells: [{ text: 'FECHA:', bold: true }, { text: day.pending ? `${day.when} (sin cerrar)` : day.when }] },
    ], headH / 2)
    paintGrid(draw, rightX, headTop, [112, rightW - 112], [
      { cells: [{ text: 'CAJA REGISTRADORA No.', bold: true }, { text: day.register, align: 'center', bold: true }] },
      { cells: [{ text: 'RESPONSABLE:', bold: true }, { text: day.responsable }] },
    ], headH / 2)

    const columns = [148, 50, 70]
    let left = 676
    left = paintGrid(draw, leftX, left, [leftW], [{ fill: 0.84, cells: [{ text: 'DOCUMENTOS', align: 'center', bold: true }] }])
    left = paintGrid(draw, leftX, left, columns, [
      { fill: 0.92, cells: [{ text: 'DOCUMENTOS', bold: true }, { text: 'CANTIDAD', align: 'center', bold: true }, { text: 'IMPORTE', align: 'center', bold: true }] },
      ...docRows(day.documents, 'TOTALES:'),
    ])
    left -= 12
    left = paintGrid(draw, leftX, left, [leftW], [{ fill: 0.84, cells: [{ text: 'DETALLE DE CHEQUES Y TARJETAS', align: 'center', bold: true }] }])
    left = paintGrid(draw, leftX, left, columns, [
      { fill: 0.92, cells: [{ text: 'DOCUMENTOS', bold: true }, { text: 'CANTIDAD', align: 'center', bold: true }, { text: 'IMPORTE', align: 'center', bold: true }] },
      ...docRows(day.payments, 'TOTALES:'),
    ])
    left -= 12
    left = paintGrid(draw, leftX, left, [158, leftW - 158], [
      { fill: 0.92, cells: [{ text: 'FONDO DE SENCILLO:', bold: true }, { text: money(day.float), align: 'right', bold: true }] },
    ])
    left -= 12
    left = paintGrid(draw, leftX, left, [leftW], [{ fill: 0.84, cells: [{ text: 'GASTOS DEL DÍA', align: 'center', bold: true }] }])
    const gastosBottom = paintGrid(draw, leftX, left, [188, leftW - 188], [
      { fill: 0.92, cells: [{ text: 'CONCEPTO', bold: true }, { text: 'IMPORTE', align: 'center', bold: true }] },
      ...expenseRows(day.expenses, day.expenseTotal).map((row, index, all) => (index === all.length - 1 ? { ...row, fill: 0.9 } : row)),
    ])
    left = gastosBottom - 12
    left = paintGrid(draw, leftX, left, [leftW], [{ fill: 0.84, cells: [{ text: 'CUENTAS DE DEPÓSITO', align: 'center', bold: true }] }])
    const accountBottom = paintGrid(draw, leftX, left, [118, leftW - 118], [
      { fill: 0.92, cells: [{ text: 'CUENTA', bold: true }, { text: 'NÚMERO', align: 'center', bold: true }] },
      ...day.accounts.map((row) => ({ cells: [{ text: row.name }, { text: row.number }] })),
    ])

    const billAmount = (value: number) => (value ? value.toLocaleString('es-GT', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '')
    const billW = [58, 22, 48, 58, 22, 48]
    let right = 676
    right = paintGrid(draw, rightX, right, [rightW], [{ fill: 0.84, cells: [{ text: 'DETALLE DE BILLETES Y MONEDAS', align: 'center', bold: true }] }])
    const billRows: GridRow[] = Array.from({ length: Math.max(day.bills.length, day.coins.length) }, (_, index) => {
      const bill = day.bills[index] ?? { label: '', qty: 0, amount: 0 }
      const coin = day.coins[index] ?? { label: '', qty: 0, amount: 0 }
      return {
        cells: [
          { text: bill.label },
          { text: qtyText(bill.qty), align: 'right' },
          { text: billAmount(bill.amount), align: 'right' },
          { text: coin.label },
          { text: qtyText(coin.qty), align: 'right' },
          { text: billAmount(coin.amount), align: 'right' },
        ],
      }
    })
    const cents = (rows: { amount: number }[]) => rows.reduce((sum, row) => sum + Math.round(row.amount * 100), 0) / 100
    const billTotal = cents(day.bills)
    const coinTotal = cents(day.coins)
    right = paintGrid(draw, rightX, right, billW, [
      {
        fill: 0.92,
        size: 6,
        cells: [
          { text: 'BILLETES', align: 'center', bold: true },
          { text: 'CANT.', align: 'center', bold: true },
          { text: 'IMPORTE', align: 'center', bold: true },
          { text: 'MONEDAS', align: 'center', bold: true },
          { text: 'CANT.', align: 'center', bold: true },
          { text: 'IMPORTE', align: 'center', bold: true },
        ],
      },
      ...billRows,
      {
        fill: 0.9,
        cells: [
          { text: 'TOTAL', align: 'center', bold: true },
          { text: '' },
          { text: billAmount(billTotal) || '0.00', align: 'right', bold: true },
          { text: 'TOTAL', align: 'center', bold: true },
          { text: '' },
          { text: billAmount(coinTotal) || '0.00', align: 'right', bold: true },
        ],
      },
    ])

    const summaryTop = right - 14
    const summaryBottom = paintGrid(draw, rightX, summaryTop, [164, rightW - 164], [
      { cells: [{ text: 'VENTA TOTAL', bold: true }, { text: money(day.ventaTotal), align: 'right', bold: true }] },
      { size: 5.5, cells: [{ text: '(-) CHEQUES, TARJETAS, DEPÓSITOS, TRANSFERENCIAS' }, { text: money(day.nonCash), align: 'right' }] },
      { size: 5.5, cells: [{ text: '(-) GASTOS PAGADOS EN EFECTIVO' }, { text: money(day.cashExpenseTotal), align: 'right' }] },
      { cells: [{ text: 'TOTAL PRODUCTOS', bold: true }, { text: money(day.productos), align: 'right', bold: true }] },
      { fill: 0.84, cells: [{ text: 'TOTAL A ENTREGAR', bold: true }, { text: money(day.entregar), align: 'right', bold: true }] },
    ], 18)

    const sign = (value: string, center: number, y: number, size: number, bold: boolean, color: string) => {
      const shown = fitLine(value, size, 200)
      if (!shown.trim()) return
      text(draw, shown, center - measure(shown, size) / 2, y, size, bold, color)
    }
    const signBase = Math.min(accountBottom, summaryBottom) - 28
    sign(day.entrega, 150, signBase, 9, true, '17191D')
    sign('ENTREGA', 150, signBase - 14, 8, false, '5C6168')
    sign(day.recibe, 450, signBase, 9, true, '17191D')
    sign('RECIBE', 450, signBase - 14, 8, false, '5C6168')
    sign('REVISÓ: CONTABILIDAD', PAGE_W / 2, signBase - 36, 8, false, '5C6168')
  }
}

/** Una página con el corte del día para entregar al administrador: logo, cifras clave y firmas. */
export function dailyCutPdf(input: { cut: DailyCut; number?: string; responsable?: string; recibe?: string; logo?: Uint8Array | null; accounts?: { name: string; number: string }[] }) {
  const { cut } = input
  const page: Page = { commands: [], images: [] }
  const draw = page.commands
  const NAVY = '123376'
  const DEEP = '0B1F4D'
  const AQUA = '5CE1E6'
  const INK = '17191D'
  const MUTED = '5C6168'
  const box = (x: number, y: number, w: number, h: number, hex: string) => {
    const [r, g, b] = rgb(hex)
    draw.push(`${num(r)} ${num(g)} ${num(b)} rg ${num(x)} ${num(y)} ${num(w)} ${num(h)} re f`)
  }
  const frame = (x: number, y: number, w: number, h: number, hex: string) => {
    const [r, g, b] = rgb(hex)
    draw.push(`${num(r)} ${num(g)} ${num(b)} RG 0.8 w ${num(x)} ${num(y)} ${num(w)} ${num(h)} re S`)
  }
  const right = (value: string, edge: number, y: number, size: number, bold: boolean, hex: string) => {
    text(draw, value, edge - measure(value, size) * 1.08, y, size, bold, hex)
  }
  const center = (value: string, mid: number, y: number, size: number, bold: boolean, hex: string) => {
    text(draw, value, mid - (measure(value, size) * 1.08) / 2, y, size, bold, hex)
  }

  // Banda de marca con el logo.
  const bandH = 118
  box(0, PAGE_H - bandH, PAGE_W, bandH, NAVY)
  box(0, PAGE_H - bandH - 4, PAGE_W, 4, AQUA)
  const logo = input.logo ? jpegSize(input.logo) : null
  const logoSide = 84
  const logoX = MARGIN
  const logoY = PAGE_H - bandH + (bandH - logoSide) / 2
  box(logoX - 3, logoY - 3, logoSide + 6, logoSide + 6, 'FFFFFF')
  if (input.logo && logo) {
    const scale = Math.min(logoSide / logo.width, logoSide / logo.height)
    const w = logo.width * scale
    const h = logo.height * scale
    page.images.push({ name: 'Im1', data: input.logo, width: logo.width, height: logo.height })
    draw.push(`q ${num(w)} 0 0 ${num(h)} ${num(logoX + (logoSide - w) / 2)} ${num(logoY + (logoSide - h) / 2)} cm /Im1 Do Q`)
  }
  const textX = logoX + logoSide + 22
  text(draw, "PUP'S · PET SHOP Y GROOMING", textX, PAGE_H - 44, 9.5, true, AQUA)
  text(draw, 'Corte diario', textX, PAGE_H - 76, 30, true, 'FFFFFF')
  text(draw, longDate(cut.date), textX, PAGE_H - 98, 11, false, 'FFFFFF')
  if (input.number) right(`No. ${input.number}`, PAGE_W - MARGIN, PAGE_H - 46, 11, true, 'FFFFFF')
  right(cut.close ? 'Corte cerrado' : 'SIN CERRAR', PAGE_W - MARGIN, PAGE_H - 62, 9, true, cut.close ? AQUA : 'FFD166')

  // Cifra principal.
  let top = PAGE_H - bandH - 28
  const heroH = 74
  box(MARGIN, top - heroH, CONTENT_W, heroH, DEEP)
  box(MARGIN, top - heroH, 6, heroH, AQUA)
  text(draw, 'TOTAL A LIQUIDO A DEPOSITAR', MARGIN + 24, top - 28, 9.5, true, AQUA)
  text(draw, 'Efectivo del día menos los gastos pagados en efectivo', MARGIN + 24, top - 46, 8.5, false, 'C9D3EA')
  right(money(cut.liquido), PAGE_W - MARGIN - 20, top - 52, 30, true, 'FFFFFF')
  top -= heroH + 18

  // Actividad del día.
  const tiles: [string, number][] = [['SERVICIOS', cut.servicios], ['VENTAS', cut.ventas], ['DOMICILIOS', cut.domicilios], ['HOSPEDAJE', cut.hospedaje]]
  const gapX = 10
  const tileW = (CONTENT_W - gapX * 3) / 4
  const tileH = 58
  tiles.forEach(([label, value], index) => {
    const x = MARGIN + index * (tileW + gapX)
    box(x, top - tileH, tileW, tileH, 'F2F6FB')
    box(x, top - 3, tileW, 3, index % 2 === 0 ? NAVY : '0B7C84')
    center(String(value), x + tileW / 2, top - 38, 26, true, NAVY)
    center(label, x + tileW / 2, top - 52, 7.5, true, MUTED)
  })
  top -= tileH + 22

  // Tabla del cuadre.
  text(draw, 'TIPO DE CUADRE', MARGIN, top - 10, 9, true, MUTED)
  text(draw, 'TOTAL', PAGE_W - MARGIN - 40, top - 10, 9, true, MUTED)
  top -= 18
  const rows: { label: string; value: string; tone?: 'plain' | 'strong' | 'bad' | 'final' }[] = [
    { label: 'Efectivo', value: money(cut.efectivo) },
    { label: 'Tarjetas / transferencias', value: money(cut.tarjetasTransferencias) },
    { label: 'TOTAL VENTAS', value: money(cut.totalVentas), tone: 'strong' },
    ...(cut.otrosEfectivo ? [{ label: 'Otros ingresos en efectivo (aportes, préstamos)', value: money(cut.otrosEfectivo) }] : []),
    { label: 'Gastos pagados en efectivo', value: `- ${money(cut.gastos)}`, tone: 'bad' as const },
    { label: 'TOTAL EFECTIVO', value: money(cut.totalEfectivo), tone: 'strong' },
    { label: 'TOTAL A LIQUIDO A DEPOSITAR', value: money(cut.liquido), tone: 'final' },
  ]
  const rowH = 26
  rows.forEach((row, index) => {
    const y = top - rowH
    if (row.tone === 'final') box(MARGIN, y, CONTENT_W, rowH, NAVY)
    else if (row.tone === 'strong') box(MARGIN, y, CONTENT_W, rowH, 'DCE6F5')
    else if (index % 2 === 0) box(MARGIN, y, CONTENT_W, rowH, 'F7F9FC')
    const hex = row.tone === 'final' ? 'FFFFFF' : row.tone === 'bad' ? 'B3261E' : INK
    const bold = row.tone === 'strong' || row.tone === 'final'
    text(draw, row.label, MARGIN + 12, y + 9, bold ? 10.5 : 10, bold, hex)
    right(row.value, PAGE_W - MARGIN - 12, y + 9, bold ? 11.5 : 10.5, bold, hex)
    top = y
  })
  frame(MARGIN, top, CONTENT_W, rows.length * rowH, 'C5D0E4')
  top -= 22

  // Detalle de gastos.
  text(draw, 'DETALLE DE GASTOS', MARGIN, top - 8, 9, true, MUTED)
  top -= 16
  const shown = cut.expenses.slice(0, 8)
  if (!shown.length) {
    text(draw, 'Sin gastos este día', MARGIN + 4, top - 10, 9.5, false, MUTED)
    top -= 18
  }
  for (const item of shown) {
    const label = fitLine(`${item.concept}${item.cash ? '' : ` · ${item.method.toLocaleLowerCase('es')} (no resta)`}`, 9.5, CONTENT_W - 110)
    text(draw, label, MARGIN + 4, top - 10, 9.5, false, INK)
    right(money(item.amount), PAGE_W - MARGIN - 4, top - 10, 9.5, false, INK)
    draw.push(`0.85 0.88 0.93 RG 0.4 w ${num(MARGIN)} ${num(top - 15)} m ${num(PAGE_W - MARGIN)} ${num(top - 15)} l S`)
    top -= 17
  }
  if (cut.expenses.length > shown.length) {
    const more = cut.expenses.slice(shown.length)
    text(draw, `Y ${more.length} gastos más`, MARGIN + 4, top - 10, 9.5, false, MUTED)
    right(money(more.reduce((sum, item) => sum + item.amount, 0)), PAGE_W - MARGIN - 4, top - 10, 9.5, false, MUTED)
    top -= 17
  }
  if (cut.close) {
    top -= 8
    const diff = cut.close.difference
    const note = diff === 0 ? 'cuadró exacto' : diff > 0 ? `sobran ${money(diff)}` : `faltan ${money(-diff)}`
    text(draw, `Conteo de caja: ${money(cut.close.counted)} contados de ${money(cut.close.expected)} esperados (${note}).`, MARGIN + 4, top - 10, 9, false, MUTED)
    top -= 18
  }
  for (const account of (input.accounts ?? []).filter((item) => item.number)) {
    text(draw, `Cuenta de depósito: ${account.name} · ${account.number}`, MARGIN + 4, top - 10, 8.5, false, MUTED)
    top -= 14
  }

  // Firmas.
  const signY = Math.min(top - 46, 150)
  const line = (cx: number) => draw.push(`0.09 0.1 0.11 RG 0.8 w ${num(cx - 110)} ${num(signY)} m ${num(cx + 110)} ${num(signY)} l S`)
  line(150)
  line(PAGE_W - 150)
  if (input.responsable?.trim()) center(fitLine(input.responsable.trim(), 10, 210), 150, signY + 6, 10, true, INK)
  center(fitLine((input.recibe ?? 'Monica Martinez').trim(), 10, 210), PAGE_W - 150, signY + 6, 10, true, INK)
  center('ENTREGA', 150, signY - 14, 8, false, MUTED)
  center('RECIBE', PAGE_W - 150, signY - 14, 8, false, MUTED)
  box(0, 0, PAGE_W, 30, NAVY)
  center("PUP'S · Pet Shop y Grooming · Corte diario", PAGE_W / 2, 11, 8, false, 'FFFFFF')

  return build([page], `Corte diario ${cut.date}`)
}

/** El cuadre guardado de varios días: cada día, las boletas del depósito y la diferencia. */
export function settlementPdf(input: { settlement: DepositSettlement; deposits: { reference: string; bank: string; amount: number }[]; by?: string; recibe?: string; logo?: Uint8Array | null }) {
  const { settlement: item } = input
  const page: Page = { commands: [], images: [] }
  const draw = page.commands
  const NAVY = '123376'
  const AQUA = '5CE1E6'
  const INK = '17191D'
  const MUTED = '5C6168'
  const box = (x: number, y: number, w: number, h: number, hex: string) => {
    const [r, g, b] = rgb(hex)
    draw.push(`${num(r)} ${num(g)} ${num(b)} rg ${num(x)} ${num(y)} ${num(w)} ${num(h)} re f`)
  }
  const right = (value: string, edge: number, y: number, size: number, bold: boolean, hex: string) => text(draw, value, edge - measure(value, size) * 1.08, y, size, bold, hex)
  const center = (value: string, mid: number, y: number, size: number, bold: boolean, hex: string) => text(draw, value, mid - (measure(value, size) * 1.08) / 2, y, size, bold, hex)

  const bandH = 104
  box(0, PAGE_H - bandH, PAGE_W, bandH, NAVY)
  box(0, PAGE_H - bandH - 4, PAGE_W, 4, AQUA)
  const logo = input.logo ? jpegSize(input.logo) : null
  const side = 72
  const ly = PAGE_H - bandH + (bandH - side) / 2
  box(MARGIN - 3, ly - 3, side + 6, side + 6, 'FFFFFF')
  if (input.logo && logo) {
    const scale = Math.min(side / logo.width, side / logo.height)
    const w = logo.width * scale
    const h = logo.height * scale
    page.images.push({ name: 'Im1', data: input.logo, width: logo.width, height: logo.height })
    draw.push(`q ${num(w)} 0 0 ${num(h)} ${num(MARGIN + (side - w) / 2)} ${num(ly + (side - h) / 2)} cm /Im1 Do Q`)
  }
  const tx = MARGIN + side + 20
  text(draw, "PUP'S · PET SHOP Y GROOMING", tx, PAGE_H - 40, 9.5, true, AQUA)
  text(draw, 'Cuadre de depósito', tx, PAGE_H - 70, 26, true, 'FFFFFF')
  text(draw, `${longDate(item.from)} al ${longDate(item.to)}`, tx, PAGE_H - 90, 10.5, false, 'FFFFFF')
  right(`No. ${String(item.number).padStart(2, '0')}`, PAGE_W - MARGIN, PAGE_H - 42, 11, true, 'FFFFFF')

  let top = PAGE_H - bandH - 24
  const cards: [string, string, string][] = [
    ['A DEPOSITAR', money(item.toDeposit), NAVY],
    ['DEPOSITADO', money(item.deposited), '0B7C84'],
    [item.gap === 0 ? 'DIFERENCIA' : item.gap > 0 ? 'QUEDA EN CAJA' : 'DIFERENCIA', money(item.gap), item.gap === 0 ? '2E7D32' : 'B3261E'],
  ]
  const gapX = 10
  const cardW = (CONTENT_W - gapX * 2) / 3
  cards.forEach(([label, value, hex], index) => {
    const x = MARGIN + index * (cardW + gapX)
    box(x, top - 60, cardW, 60, 'F2F6FB')
    box(x, top - 3, cardW, 3, hex)
    center(value, x + cardW / 2, top - 36, 18, true, hex)
    center(label, x + cardW / 2, top - 51, 7.5, true, MUTED)
  })
  top -= 82

  const columns = [MARGIN + 6, MARGIN + 100, MARGIN + 170, MARGIN + 240, MARGIN + 312, MARGIN + 384, MARGIN + 458]
  const heads = ['DÍA', 'COBRADO EF.', 'SALIDAS EF.', 'EFECT. NETO', 'TARJETA', 'TRANSFER.', 'DIF. CONTEO']
  box(MARGIN, top - 22, CONTENT_W, 22, NAVY)
  heads.forEach((label, index) => text(draw, label, columns[index], top - 15, 7.5, true, 'FFFFFF'))
  top -= 22
  if (item.opening) {
    box(MARGIN, top - 19, CONTENT_W, 19, 'FFF7E0')
    text(draw, fitLine(`Saldo inicial · servicios ${money(item.opening.servicios)} + ventas ${money(item.opening.ventas)}`, 8.5, 330), columns[0], top - 13, 8.5, true, INK)
    right(money(item.opening.servicios + item.opening.ventas), PAGE_W - MARGIN - 10, top - 13, 8.5, true, INK)
    top -= 19
  }
  const days = item.days.slice(0, 22)
  days.forEach((day, index) => {
    if (index % 2 === 0) box(MARGIN, top - 19, CONTENT_W, 19, 'F7F9FC')
    const diff = day.difference
    const cells = [longDate(day.date), money(day.cash + day.expenses), money(day.expenses ? -day.expenses : 0), money(day.cash), money(day.card), money(day.transfer), diff === null ? 'sin corte' : diff === 0 ? 'exacto' : money(diff)]
    cells.forEach((value, col) => text(draw, fitLine(value, 8.5, col === 0 ? 90 : 68), columns[col], top - 13, 8.5, false, col === 6 && diff !== null && diff !== 0 ? 'B3261E' : INK))
    top -= 19
  })
  if (item.days.length > days.length) {
    const rest = item.days.slice(days.length)
    text(draw, `Y ${rest.length} días más · efectivo ${money(rest.reduce((sum, day) => sum + day.cash, 0))}`, columns[0], top - 13, 8.5, false, MUTED)
    top -= 19
  }
  box(MARGIN, top - 22, CONTENT_W, 22, 'DCE6F5')
  text(draw, 'TOTAL DE LOS DÍAS', columns[0], top - 15, 9, true, INK)
  right(money(item.toDeposit), PAGE_W - MARGIN - 10, top - 15, 10, true, INK)
  top -= 34

  // Acumulado administrativo de servicios y ventas (con el saldo inicial), por día, semana y mes.
  {
    const cols = [MARGIN + 6, MARGIN + 104, MARGIN + 164, MARGIN + 224, MARGIN + 296, MARGIN + 368, MARGIN + 448]
    const part = (amount: number, qty: number) => (qty || amount ? `${money(amount)} · ${qty}` : '-')
    const table = (title: string, kind: 'day' | 'week' | 'month') => {
      const periods = periodTotals(item.days, item.opening ?? null, kind).slice(0, 12)
      box(MARGIN, top - 20, CONTENT_W, 20, NAVY)
      ;[title, 'SERVICIOS', 'VENTAS', 'DOMICILIOS', 'HOSPEDAJE', 'ACUM. SERV.', 'ACUM. VENTAS'].forEach((label, index) => text(draw, label, cols[index], top - 14, 7.5, true, 'FFFFFF'))
      top -= 20
      const rows: string[][] = []
      if (item.opening && kind === 'day') rows.push(['Saldo inicial', money(item.opening.servicios), money(item.opening.ventas), '-', '-', money(item.opening.servicios), money(item.opening.ventas)])
      for (const row of periods) {
        const name =
          kind === 'day' ? longDate(row.start) : kind === 'week' ? `Sem. ${longDate(row.start)}` : new Date(`${row.start}T12:00:00`).toLocaleDateString('es-GT', { month: 'long', year: 'numeric' })
        rows.push([name, money(row.servicios), money(row.ventas), part(row.domicilios, row.domiciliosQty), part(row.hospedaje, row.hospedajeQty), money(row.accServicios), money(row.accVentas)])
      }
      rows.forEach((cells, index) => {
        if (index % 2 === 0) box(MARGIN, top - 17, CONTENT_W, 17, 'F7F9FC')
        cells.forEach((value, col) => text(draw, fitLine(value, 8, col === 0 ? 92 : 68), cols[col], top - 12, 8, col >= 5, INK))
        top -= 17
      })
      top -= 12
    }
    table('DÍA', 'day')
    if (item.days.length > 1) {
      table('SEMANA', 'week')
      if (new Set(item.days.map((day) => day.date.slice(0, 7))).size > 1) table('MES', 'month')
    }
  }

  text(draw, 'BOLETAS DEL DEPÓSITO', MARGIN, top, 9, true, MUTED)
  top -= 16
  for (const deposit of input.deposits) {
    text(draw, fitLine(`Boleta ${deposit.reference} · ${deposit.bank}`, 10, CONTENT_W - 120), MARGIN + 4, top, 10, false, INK)
    right(money(deposit.amount), PAGE_W - MARGIN - 4, top, 10, true, INK)
    top -= 17
  }
  if (item.note.trim()) {
    top -= 6
    for (const row of wrap(`Nota: ${item.note.trim()}`, 9, CONTENT_W - 8).slice(0, 4)) {
      text(draw, row, MARGIN + 4, top, 9, false, MUTED)
      top -= 13
    }
  }

  const signY = Math.min(top - 50, 130)
  const line = (cx: number) => draw.push(`0.09 0.1 0.11 RG 0.8 w ${num(cx - 110)} ${num(signY)} m ${num(cx + 110)} ${num(signY)} l S`)
  line(150)
  line(PAGE_W - 150)
  if (input.by?.trim()) center(fitLine(input.by.trim(), 10, 210), 150, signY + 6, 10, true, INK)
  center(fitLine((input.recibe ?? 'Monica Martinez').trim(), 10, 210), PAGE_W - 150, signY + 6, 10, true, INK)
  center('ENTREGA', 150, signY - 14, 8, false, MUTED)
  center('RECIBE', PAGE_W - 150, signY - 14, 8, false, MUTED)
  box(0, 0, PAGE_W, 30, NAVY)
  center("PUP'S · Pet Shop y Grooming · Cuadre de depósito", PAGE_W / 2, 11, 8, false, 'FFFFFF')
  return build([page], `Cuadre de depósito ${String(item.number).padStart(2, '0')}`)
}

/** Lista para el proveedor: productos y cantidades, sin costos ni precios de venta. */
export function supplierOrderPdf(input: { number: string; when: string; supplier: string; contact: string; lines: { name: string; qty: number }[] }) {
  const pages: Page[] = []
  let page: Page = { commands: [], images: [] }
  let cursor = PAGE_H - MARGIN
  const open = () => {
    page = { commands: [], images: [] }
    pages.push(page)
    cursor = PAGE_H - MARGIN
  }
  const need = (height: number) => {
    if (cursor - height < BOTTOM) open()
  }
  const write = (value: string, size: number, bold: boolean, color: string, x = MARGIN, width = CONTENT_W) => {
    for (const line of wrap(value, size, width)) {
      need(size + 3)
      cursor -= size
      text(page.commands, line, x, cursor, size, bold, color)
      cursor -= 3
    }
  }

  open()
  write("PUP'S · Pet Shop y Grooming", 9, true, '5C6168')
  write('Pedido al proveedor', 18, true, '17191D')
  write(`${input.number} · ${input.when}`, 10, false, '5C6168')
  cursor -= 8
  rule(page.commands, cursor)
  cursor -= 14
  write('Proveedor', 8, true, '5C6168')
  write(input.supplier || '—', 12, true, '17191D')
  if (input.contact.trim()) write(input.contact.trim(), 10, false, '5C6168')
  cursor -= 10
  need(14)
  cursor -= 11
  text(page.commands, 'Producto', MARGIN, cursor, 8, true, '5C6168')
  const qtyLabel = 'Cant.'
  text(page.commands, qtyLabel, PAGE_W - MARGIN - measure(qtyLabel, 8), cursor, 8, true, '5C6168')
  cursor -= 6
  rule(page.commands, cursor)
  cursor -= 12
  for (const line of input.lines) {
    const rows = wrap(line.name, 11, CONTENT_W - 56)
    rows.forEach((row, index) => {
      need(15)
      cursor -= 12
      text(page.commands, row, MARGIN, cursor, 11, false, '17191D')
      if (index === 0) {
        const qty = String(line.qty)
        text(page.commands, qty, PAGE_W - MARGIN - measure(qty, 11), cursor, 11, true, '17191D')
      }
      cursor -= 3
    })
  }
  cursor -= 10
  write('Este pedido no incluye precios.', 10, false, '5C6168')
  return build(pages, `Pedido ${input.number} · ${input.supplier}`)
}

export function jpegFromDataUrl(value: string) {
  const match = /^data:image\/jpe?g;base64,([A-Za-z0-9+/=]+)$/i.exec(value.trim())
  if (!match) return null
  const binary = atob(match[1])
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return jpegSize(bytes) ? bytes : null
}

function bytesOf(buffer: ArrayBuffer) {
  const bytes = new Uint8Array(buffer)
  return jpegSize(bytes) ? bytes : null
}

/**
 * Foto lista para el PDF. Acepta la recién tomada (data URL) y la ya guardada en el servidor (`/api/media/…`),
 * que se descarga; si no es JPEG se convierte. Si no se puede leer devuelve null.
 */
export async function loadJpeg(value: string): Promise<Uint8Array | null> {
  const source = value?.trim()
  if (!source) return null
  const direct = jpegFromDataUrl(source)
  if (direct) return direct
  try {
    const response = await fetch(source)
    if (!response.ok) return null
    const blob = await response.blob()
    const raw = bytesOf(await blob.arrayBuffer())
    if (raw) return raw
    const url = URL.createObjectURL(blob)
    try {
      const image = await new Promise<HTMLImageElement>((resolve, reject) => {
        const element = new Image()
        element.onload = () => resolve(element)
        element.onerror = () => reject(new Error('foto'))
        element.src = url
      })
      const canvas = document.createElement('canvas')
      canvas.width = image.naturalWidth
      canvas.height = image.naturalHeight
      const context = canvas.getContext('2d')
      if (!context) return null
      context.fillStyle = '#ffffff'
      context.fillRect(0, 0, canvas.width, canvas.height)
      context.drawImage(image, 0, 0)
      return jpegFromDataUrl(canvas.toDataURL('image/jpeg', 0.8))
    } finally {
      URL.revokeObjectURL(url)
    }
  } catch {
    return null
  }
}

/** En el celular instalado abre el menú para guardar el archivo. Si no, lo descarga. */
export async function saveConstanciaPdf(bytes: Uint8Array, filename: string) {
  const copy = new Uint8Array(bytes)
  const blob = new Blob([copy], { type: 'application/pdf' })
  const file = new File([copy], filename, { type: 'application/pdf' })
  const mobile = window.matchMedia('(max-width: 900px)').matches || installedApp()
  if (mobile && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: filename })
      return 'shared' as const
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return 'cancel' as const
    }
  }
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.append(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
  return 'saved' as const
}

export function jpegSize(bytes: Uint8Array) {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null
  let offset = 2
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) return null
    const marker = bytes[offset + 1]
    if (marker === 0xd8 || marker === 0xd9) {
      offset += 2
      continue
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2
      continue
    }
    const length = (bytes[offset + 2] << 8) | bytes[offset + 3]
    if (length < 2) return null
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: (bytes[offset + 5] << 8) | bytes[offset + 6], width: (bytes[offset + 7] << 8) | bytes[offset + 8] }
    }
    offset += 2 + length
  }
  return null
}

function rule(commands: string[], y: number) {
  commands.push(`0.09 0.1 0.11 RG 1.2 w ${num(MARGIN)} ${num(y)} m ${num(PAGE_W - MARGIN)} ${num(y)} l S`)
}

function text(commands: string[], value: string, x: number, y: number, size: number, bold: boolean, hex: string) {
  const [r, g, b] = rgb(hex)
  commands.push(`${num(r)} ${num(g)} ${num(b)} rg`)
  commands.push(`BT /${bold ? 'F2' : 'F1'} ${num(size)} Tf 1 0 0 1 ${num(x)} ${num(y)} Tm <${hexText(value)}> Tj ET`)
}

function wrap(value: string, size: number, width: number) {
  const words = value.trim().split(/\s+/).filter(Boolean)
  if (!words.length) return ['']
  const lines: string[] = []
  let line = ''
  for (const word of words) {
    const next = line ? `${line} ${word}` : word
    if (line && measure(next, size) > width) {
      lines.push(line)
      line = word
    } else line = next
  }
  if (line) lines.push(line)
  return lines
}

function measure(value: string, size: number) {
  let units = 0
  for (const char of value) units += char === ' ' ? 280 : 500
  return (units * size) / 1000
}

function build(pages: Page[], title: string) {
  const objects: Uint8Array[] = []
  const pageIds: number[] = []
  const contentIds: number[] = []
  const imageIds = new Map<ImageUse, number>()
  let next = 3
  for (const item of pages) {
    pageIds.push(next)
    next += 1
    contentIds.push(next)
    next += 1
    for (const image of item.images) {
      imageIds.set(image, next)
      next += 1
    }
  }
  const fontRegular = next
  const fontBold = next + 1
  const info = next + 2
  objects.push(bytes(`<< /Type /Catalog /Pages 2 0 R >>`))
  objects.push(bytes(`<< /Type /Pages /Count ${pages.length} /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] >>`))
  pages.forEach((item, index) => {
    const xobjects = item.images.map((image) => `/${image.name} ${imageIds.get(image)} 0 R`).join(' ')
    objects.push(
      bytes(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Contents ${contentIds[index]} 0 R /Resources << /Font << /F1 ${fontRegular} 0 R /F2 ${fontBold} 0 R >> /XObject << ${xobjects} >> >> >>`,
      ),
    )
    const stream = item.commands.join('\n')
    objects.push(bytes(`<< /Length ${asciiLength(stream)} >>\nstream\n${stream}\nendstream`))
    for (const image of item.images) {
      const header = bytes(
        `<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${image.data.length} >>\nstream\n`,
      )
      const footer = bytes(`\nendstream`)
      objects.push(concat([header, image.data, footer]))
    }
  })
  objects.push(bytes('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'))
  objects.push(bytes('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>'))
  objects.push(bytes(`<< /Title <${hexText(title)}> /Author <${hexText("PUP'S Pet Shop y Grooming")}> /Creator <${hexText("PUP'S")}> >>`))

  const header = bytes('%PDF-1.4\n')
  const chunks: Uint8Array[] = [header]
  let offset = header.length
  const offsets = [0]
  objects.forEach((body, index) => {
    const wrapped = concat([bytes(`${index + 1} 0 obj\n`), body, bytes('\nendobj\n')])
    offsets.push(offset)
    chunks.push(wrapped)
    offset += wrapped.length
  })
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (let index = 1; index < offsets.length; index += 1) xref += `${String(offsets[index]).padStart(10, '0')} 00000 n \n`
  xref += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info ${info} 0 R >>\nstartxref\n${offset}\n%%EOF`
  chunks.push(bytes(xref))
  return concat(chunks)
}

function rgb(hex: string): [number, number, number] {
  const value = Number.parseInt(hex, 16)
  return [((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255]
}

function num(value: number) {
  return Number(value.toFixed(2)).toString()
}

const WIN: Record<string, number> = {
  á: 0xe1, é: 0xe9, í: 0xed, ó: 0xf3, ú: 0xfa, ñ: 0xf1, ü: 0xfc, '·': 0xb7,
  Á: 0xc1, É: 0xc9, Í: 0xcd, Ó: 0xd3, Ú: 0xda, Ñ: 0xd1, Ü: 0xdc, '¿': 0xbf, '¡': 0xa1,
}

function hexText(value: string) {
  let hex = ''
  for (const char of value) {
    const code = char.charCodeAt(0)
    const byte = code < 128 ? code : (WIN[char] ?? 0x3f)
    hex += byte.toString(16).padStart(2, '0')
  }
  return hex
}

function asciiLength(value: string) {
  return bytes(value).length
}

function bytes(value: string) {
  const out = new Uint8Array(value.length)
  for (let index = 0; index < value.length; index += 1) out[index] = value.charCodeAt(index) & 255
  return out
}

function concat(parts: Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0))
  let cursor = 0
  for (const part of parts) {
    out.set(part, cursor)
    cursor += part.length
  }
  return out
}
