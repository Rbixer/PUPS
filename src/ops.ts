import { EXPENSE_METHODS } from './catalog'
import { isGroomingCharge } from './grooming'
import { addDays, isoDate, money, newId, normalizePhone } from './format'
import { appointmentDue } from './visit'
import { specialAmounts } from './dailyCut'
import { cleanSalesTiers, cleanServiceRates } from './payroll'
import { fold, matchProduct, type InventoryImportRow } from './inventoryImport'
import { applyShopOrder, categoryNames, normalizeCategory, shelfOf, type ShopLine } from './shop'
import type {
  Appointment,
  AppState,
  Attendance,
  CashClose,
  CashCount,
  CashDeposit,
  CashSplit,
  CloseSlip,
  DepositKind,
  CatalogItem,
  ExpenseArea,
  ExpenseAuth,
  DailyExpense,
  DepositSettlement,
  FixedCost,
  SettlementDay,
  SpecialKind,
  Lead,
  Movement,
  Payable,
  PayrollLine,
  PayrollRun,
  ProductUse,
  Purchase,
  PurchaseLine,
  Sale,
  ShopCategoryName,
  StockKind,
  StockMove,
  Supplier,
  Task,
  TaskStatus,
  User,
} from './types'

export type Op<T> = { ok: true; patch: Partial<AppState>; value: T } | { ok: false; error: string }

const fail = (error: string) => ({ ok: false as const, error })

export const round2 = (value: number) => Math.round(value * 100) / 100

/** Servicios básicos que se pagan cada mes. */
export const UTILITIES = ['Internet', 'Agua', 'Luz', 'Teléfono móvil'] as const

export const EXPENSE_CATEGORIES = [
  'Alquiler',
  ...UTILITIES,
  'Insumos de grooming',
  'Mantenimiento',
  'Publicidad',
  'Impuestos',
  'Pago de impuestos SAT',
  'Transporte',
  'Anticipo a empleado',
  'Prestaciones laborales',
  'Pago de préstamo',
  'Otros gastos',
] as const

export const PETTY_CASH = 'Caja chica'
/** Pasa dinero de la caja o del banco a la caja chica. No es gasto: el gasto se registra cuando sale de la caja chica. */
export const PETTY_REFILL = 'Reposición de caja chica'

export const EXPENSE_AREAS: { id: ExpenseArea; label: string }[] = [
  { id: 'administrativo', label: 'Administrativos' },
  { id: 'venta', label: 'Venta' },
  { id: 'servicio', label: 'Servicio' },
]

/** Rubro sugerido para una categoría; quien registra el gasto puede cambiarlo. */
export function defaultArea(category: string): ExpenseArea {
  if (category === 'Insumos de grooming') return 'servicio'
  if (category === 'Publicidad' || category === 'Transporte') return 'venta'
  return 'administrativo'
}

export function areaLabel(area?: ExpenseArea) {
  return EXPENSE_AREAS.find((item) => item.id === area)?.label ?? 'Sin rubro'
}

/** Lo que queda en la caja chica: reposiciones menos lo que se pagó con ella. */
export function pettyBalance(movements: Movement[]) {
  let balance = 0
  for (const item of movements) {
    if (item.type !== 'egreso') continue
    if (item.category === PETTY_REFILL) balance += item.amount
    else if (item.method === PETTY_CASH) balance -= item.amount
  }
  return round2(balance)
}

/** Un gasto con caja chica no puede pasar de lo que hay en ella. */
export function pettyShort(movements: Movement[], method: string, amount: number) {
  if (method !== PETTY_CASH) return null
  const balance = pettyBalance(movements)
  return amount > balance ? `La caja chica solo tiene ${money(balance)}. Repónla antes de registrar este gasto.` : null
}

/** Ingresos que no son venta: no generan IVA ni impuesto del pequeño contribuyente. */
export const INCOME_CATEGORIES = ['Servicio', 'Aporte de capital', 'Préstamo recibido', 'Otro ingreso no gravado'] as const

export const PENDING_ORDER = 'Por cobrar al entregar.'
export const AUTO_CHARGE = 'Cobro al completar la cita.'
export const IVA_RATE = 0.12

/** Régimen vigente en una fecha. Sin historial, el régimen elegido aplica a todo. */
export function regimeOn(settings: AppState['settings'], date: string) {
  const history = settings.taxHistory ?? []
  if (history.length === 0) return settings.taxRegime
  let regime: AppState['settings']['taxRegime']
  for (const item of [...history].sort((a, b) => a.from.localeCompare(b.from))) if (item.from <= date) regime = item.regime
  return regime
}

/**
 * Cambia el régimen desde el primer día del mes en curso, porque el impuesto se liquida por mes completo.
 * El primer régimen que se elige aplica a todo lo anterior.
 */
export function changeRegime(settings: AppState['settings'], regime: AppState['settings']['taxRegime'], today = isoDate()): AppState['settings'] {
  const history = settings.taxHistory?.length ? [...settings.taxHistory] : settings.taxRegime ? [{ from: '0000-01-01', regime: settings.taxRegime }] : []
  const start = history.some((item) => item.regime) ? `${today.slice(0, 7)}-01` : '0000-01-01'
  const kept = history.filter((item) => item.from < start)
  return { ...settings, taxRegime: regime, taxHistory: [...kept, { from: start, regime }] }
}

const sequence = (value: string) => Number(value.replace(/\D/g, '')) || 0

/** Siguiente ING o EG. Con el estado completo respeta los números ya usados aunque el movimiento se haya borrado. */
export function nextDocument(source: AppState | Movement[], type: Movement['type']) {
  const movements = Array.isArray(source) ? source : source.movements
  const prefix = type === 'egreso' ? 'EG' : 'ING'
  const floor = Array.isArray(source) ? 0 : source.counters?.[prefix] ?? 0
  const seq = movements
    .filter((item) => item.type === type)
    .reduce((max, item) => Math.max(max, sequence(item.document)), Math.max(floor, type === 'egreso' ? 12 : 100))
  return `${prefix}-${String(seq + 1).padStart(3, '0')}`
}

function nextSerial(items: { number: string }[], prefix: string, floor = 0) {
  const seq = items.reduce((max, item) => Math.max(max, sequence(item.number)), floor)
  return `${prefix}-${String(seq + 1).padStart(4, '0')}`
}

/** Guarda el número más alto de cada serie para que un documento anulado o borrado no se repita. */
export function withCounters(state: AppState): AppState {
  const counters = { ...(state.counters ?? {}) }
  const keep = (prefix: string, value: number) => {
    if (value > (counters[prefix] ?? 0)) counters[prefix] = value
  }
  for (const item of state.movements) keep(item.type === 'egreso' ? 'EG' : 'ING', sequence(item.document))
  for (const item of state.sales ?? []) keep('VEN', sequence(item.number))
  for (const item of state.purchases ?? []) keep('COM', sequence(item.number))
  for (const item of state.payables ?? []) keep('CXP', sequence(item.number))
  for (const item of state.appointments) keep('FOLIO', item.folio)
  const changed = Object.keys(counters).some((key) => counters[key] !== state.counters?.[key])
  return changed ? { ...state, counters } : state
}

export function nextFolio(state: AppState) {
  return Math.max(state.counters?.FOLIO ?? 0, state.appointments.reduce((max, item) => Math.max(max, item.folio), 900)) + 1
}

export function closedOn(state: Pick<AppState, 'cashCloses'>, date: string) {
  return (state.cashCloses ?? []).some((item) => (item.from ?? item.date) <= date && date <= item.date)
}

function newestClose(state: Pick<AppState, 'cashCloses'>) {
  return [...(state.cashCloses ?? [])].sort((a, b) => b.date.localeCompare(a.date) || (b.closedAt || '').localeCompare(a.closedAt || ''))[0]
}

/** El día del último corte puede cerrarse otra vez. Los días anteriores siguen cerrados. */
export function openAfterClose(state: Pick<AppState, 'cashCloses'>, date: string) {
  const latest = newestClose(state)
  return Boolean(latest && latest.date === date)
}

export type ChargeNote = { document: string; amount: number; created: boolean; removed?: boolean }

/**
 * Deja el ingreso de una cita al día con su estado: lo crea al completarla, lo ajusta si cambia el costo
 * y lo quita si deja de estar completada. Mover dinero pide permiso de caja y un día sin corte.
 */
export function chargeAppointment(
  state: AppState,
  appointment: Appointment,
  method: string | undefined,
  canCash: boolean,
  invoiced = false,
): Op<ChargeNote | null> {
  const movements = state.movements
  const unchanged = { ok: true as const, value: null, patch: {} }
  if (method === 'Pedido') return fail('Elige cómo pagó el cliente.')
  const auto = movements.find((item) => item.type === 'ingreso' && item.folio === appointment.folio && item.notes === AUTO_CHARGE)
  const guard = (date: string) => {
    if (!canCash) return 'Cobrar o cambiar el cobro de una cita necesita permiso de caja.'
    if (closedOn(state, date)) return `La caja del ${date} ya se cerró. Ese cobro ya no se puede cambiar.`
    return null
  }
  if (appointment.status !== 'completada' || appointmentDue(appointment) <= 0) {
    if (!auto) return unchanged
    const problem = guard(auto.date)
    if (problem) return fail(problem)
    return {
      ok: true,
      value: { document: auto.document, amount: auto.amount, created: false, removed: true },
      patch: { movements: movements.filter((item) => item.id !== auto.id) },
    }
  }
  const existing = movements.find((item) => item.type === 'ingreso' && item.folio === appointment.folio && !item.reverses)
  if (!existing) {
    // Sin permiso de cobro la cita igual puede quedar completada; el cobro lo registra quien sí puede.
    if (!canCash) return unchanged
    const date = closedOn(state, appointment.date) ? isoDate() : appointment.date
    const problem = guard(date)
    if (problem) return fail(problem)
    const created: Movement = {
      id: newId(),
      type: 'ingreso',
      date,
      at: new Date().toISOString(),
      concept: chargeConcept(appointment),
      amount: appointmentDue(appointment),
      method: method ?? 'Efectivo',
      notes: AUTO_CHARGE,
      document: nextDocument(state, 'ingreso'),
      folio: appointment.folio,
      invoiced,
      ...(appointment.special ? { special: appointment.special } : {}),
    }
    return { ok: true, value: { document: created.document, amount: created.amount, created: true }, patch: { movements: [created, ...movements] } }
  }
  const nextMethod = method && existing.notes === AUTO_CHARGE ? method : existing.method
  const due = appointmentDue(appointment)
  const concept = chargeConcept(appointment)
  const conceptDrift = Boolean(appointment.coatRecovery) !== existing.concept.includes('Recuperación de manto')
  const specialDrift = (existing.special ?? null) !== (appointment.special ?? null) && existing.notes === AUTO_CHARGE
  if (existing.amount === due && nextMethod === existing.method && !conceptDrift && !specialDrift) return unchanged
  const problem = guard(existing.date)
  if (problem) return fail(problem)
  return {
    ok: true,
    value: { document: existing.document, amount: due, created: false },
    patch: {
      movements: movements.map((item) =>
        item.id === existing.id
          ? { ...item, amount: due, method: nextMethod, ...(conceptDrift ? { concept } : {}), ...(specialDrift ? { special: appointment.special } : {}) }
          : item,
      ),
    },
  }
}

function chargeConcept(appointment: Appointment) {
  const base = `Servicio cita #${appointment.folio}`
  return appointment.coatRecovery ? `${base} · Recuperación de manto` : base
}

/** Mueve existencia sobre una copia del catálogo y devuelve el registro del kárdex. */
function shift(products: CatalogItem[], productId: string, qty: number, kind: StockKind, reference: string, note: string, date: string, unitCost?: number) {
  const item = products.find((product) => product.id === productId)
  if (!item) return null
  const costBefore = item.cost
  item.stock += qty
  const move: StockMove = {
    id: newId(),
    date,
    at: new Date().toISOString(),
    productId,
    qty,
    kind,
    reference,
    note,
    balance: item.stock,
    unitCost: unitCost ?? item.cost,
    ...(costBefore !== undefined ? { costBefore } : {}),
  }
  return move
}

function lineSummary(lines: { name: string; qty: number; price: number; employeeCode?: string }[]) {
  return lines
    .map((line) => {
      const who = line.employeeCode ? ` · código ${line.employeeCode}` : ''
      return `· ${line.name} × ${line.qty} — ${money(line.price * line.qty)}${who}`
    })
    .join('\n')
}

function groomerByCode(users: AppState['users'], code: string) {
  const trimmed = code.trim()
  if (!trimmed) return undefined
  return users.find((user) => user.active && user.employeeCode === trimmed)
}

export type SaleInput = {
  clientName: string
  phone: string
  lines: { productId?: string; name: string; qty: number; price: number; employeeCode?: string }[]
  discount: number
  method: string
  date?: string
  userId?: string
  invoiced?: boolean
  /** NIT del cliente; vacío es consumidor final. */
  nit?: string
  /** Domicilio u hospedaje, para contarlo en el corte diario. */
  special?: SpecialKind
}

/** NIT en mayúsculas y sin espacios ni guiones sobrantes; sin nada es consumidor final. */
export function cleanNit(value?: string) {
  const nit = (value ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '')
  if (!nit || nit === 'CF') return 'CF'
  return nit.length > 1 ? `${nit.slice(0, -1)}-${nit.slice(-1)}` : nit
}

export function recordSale(state: AppState, input: SaleInput): Op<Sale> {
  if (!input.method || input.method === 'Pedido') return fail('Elige cómo pagó el cliente.')
  const date = input.date || isoDate()
  if (closedOn(state, date)) return fail('La caja de ese día ya se cerró.')
  const wanted = input.lines
    .map((line) => ({ ...line, name: line.name.trim(), qty: Math.floor(line.qty), price: round2(line.price) }))
    .filter((line) => line.qty > 0)
  if (wanted.length === 0) return fail('Agrega al menos un producto o servicio.')
  const products = shelfOf(state.products).map((item) => ({ ...item }))
  const number = nextSerial(state.sales ?? [], 'VEN', state.counters?.VEN)
  const moves: StockMove[] = []
  const lines: Sale['lines'] = []
  const seller = state.users.find((user) => user.id === input.userId)?.name ?? ''
  for (const line of wanted) {
    if (!Number.isFinite(line.price) || line.price < 0) return fail(`El precio de ${line.name || 'una línea'} no es válido.`)
    if (line.productId) {
      const item = products.find((product) => product.id === line.productId)
      if (!item) return fail('Un producto ya no está en el catálogo.')
      if (item.kind === 'insumo') return fail(`${item.name} es un insumo y no se vende.`)
      if (line.qty > item.stock) return fail(`Solo quedan ${item.stock} de ${item.name}.`)
      const move = shift(products, item.id, -line.qty, 'venta', number, input.clientName.trim() || 'Mostrador', date)
      if (move) moves.push(move)
      const changed = round2(item.price) !== line.price
      lines.push({
        productId: item.id,
        name: item.name,
        qty: line.qty,
        price: line.price,
        cost: item.cost,
        ...(changed ? { listPrice: round2(item.price), priceBy: input.userId, priceByName: seller } : {}),
      })
    } else {
      if (!line.name) return fail('Cada servicio necesita un nombre.')
      if (isGroomingCharge(line.name)) {
        const code = (line.employeeCode ?? '').trim()
        if (!code) return fail('En un grooming escribe el código de quien lo hizo.')
        const worker = groomerByCode(state.users, code)
        if (!worker?.employeeCode) return fail('Ese código no es de un trabajador activo.')
        lines.push({
          name: line.name,
          qty: line.qty,
          price: line.price,
          employeeCode: worker.employeeCode,
          employeeId: worker.id,
          employeeName: fullName(worker),
        })
      } else {
        lines.push({ name: line.name, qty: line.qty, price: line.price })
      }
    }
  }
  const subtotal = round2(lines.reduce((sum, line) => sum + line.qty * line.price, 0))
  const discount = round2(Math.max(0, input.discount || 0))
  if (discount > subtotal) return fail('El descuento es mayor que la venta.')
  const total = round2(subtotal - discount)
  if (total <= 0) return fail('La venta debe ser mayor a cero.')
  const client = input.clientName.trim()
  const sale: Sale = {
    id: newId(),
    number,
    date,
    at: new Date().toISOString(),
    channel: 'mostrador',
    clientName: client,
    nit: cleanNit(input.nit),
    phone: input.phone.trim() ? normalizePhone(input.phone) : '',
    lines,
    discount,
    total,
    method: input.method,
    status: 'pagada',
    document: nextDocument(state, 'ingreso'),
    userId: input.userId,
    invoiced: Boolean(input.invoiced),
    ...(input.special === 'domicilio' || input.special === 'hospedaje' ? { special: input.special } : {}),
  }
  const repriced = lines
    .filter((line) => line.listPrice !== undefined)
    .map((line) => `Precio modificado por ${line.priceByName || 'el vendedor'}: ${line.name} de ${money(line.listPrice ?? 0)} a ${money(line.price)}`)
  const movement: Movement = {
    id: newId(),
    type: 'ingreso',
    date,
    at: new Date().toISOString(),
    concept: client ? `Venta ${number} · ${client}` : `Venta ${number}`,
    amount: total,
    method: input.method,
    notes: [lineSummary(lines), discount ? `Descuento ${money(discount)}` : '', ...repriced].filter(Boolean).join('\n'),
    document: sale.document,
    category: 'Venta de mostrador',
    saleId: sale.id,
    invoiced: sale.invoiced,
    ...(sale.special ? { special: sale.special } : {}),
  }
  return {
    ok: true,
    value: sale,
    patch: {
      products,
      sales: [sale, ...(state.sales ?? [])],
      stockMoves: [...moves, ...(state.stockMoves ?? [])],
      movements: [movement, ...state.movements],
    },
  }
}

export function placeOrder(state: AppState, input: { name: string; phone: string; lines: ShopLine[] }): Op<{ document: string; total: number }> {
  const client = input.name.trim()
  const phone = normalizePhone(input.phone)
  if (!client || !phone) return fail('Nombre y teléfono son obligatorios.')
  const catalog = shelfOf(state.products)
  if (input.lines.some((line) => catalog.find((item) => item.id === line.id)?.kind === 'insumo')) return fail('Un producto ya no está en la tienda.')
  const applied = applyShopOrder(catalog, input.lines)
  if (!applied.ok) return applied
  const date = isoDate()
  const number = nextSerial(state.sales ?? [], 'VEN', state.counters?.VEN)
  const document = nextDocument(state, 'ingreso')
  const lines: Sale['lines'] = []
  const moves: StockMove[] = []
  for (const line of input.lines) {
    const qty = Math.floor(line.qty)
    if (qty <= 0) continue
    const item = applied.products.find((product) => product.id === line.id)
    if (!item) continue
    lines.push({ productId: item.id, name: item.name, qty, price: item.price, cost: item.cost })
    moves.push({
      id: newId(),
      date,
      at: new Date().toISOString(),
      productId: item.id,
      qty: -qty,
      kind: 'pedido',
      reference: number,
      note: client,
      balance: item.stock,
      unitCost: item.cost,
    })
  }
  const summary = applied.sold.map((item) => `· ${item.name} × ${item.qty} — ${money(item.amount)}`).join('\n')
  const sale: Sale = {
    id: newId(),
    number,
    date,
    at: new Date().toISOString(),
    channel: 'tienda',
    clientName: client,
    phone,
    lines,
    discount: 0,
    total: round2(applied.total),
    method: 'Pedido',
    status: 'por cobrar',
    document,
  }
  const lead: Lead = {
    id: newId(),
    createdAt: new Date().toISOString(),
    name: client,
    phone,
    message: ['Pedido de tienda', summary, `Total ${money(round2(applied.total))}`].join('\n'),
  }
  const movement: Movement = {
    id: newId(),
    type: 'ingreso',
    date,
    concept: `Tienda · ${client}`,
    amount: round2(applied.total),
    method: 'Pedido',
    notes: `${PENDING_ORDER}\n${phone}\n${summary}`,
    document,
    category: 'Tienda en línea',
    saleId: sale.id,
  }
  return {
    ok: true,
    value: { document, total: round2(applied.total) },
    patch: {
      products: applied.products,
      sales: [sale, ...(state.sales ?? [])],
      stockMoves: [...moves, ...(state.stockMoves ?? [])],
      leads: [lead, ...state.leads],
      movements: [movement, ...state.movements],
    },
  }
}

/** Cobra un pedido de la tienda. El pedido entra a la contabilidad el día del cobro, nunca antes. */
export function settleOrder(state: AppState, movementId: string, method: string, date = isoDate(), invoiced = false): Op<Movement> {
  const movement = state.movements.find((item) => item.id === movementId)
  if (!movement || movement.method !== 'Pedido' || movement.type !== 'ingreso') return fail('Ese pedido ya no está por cobrar.')
  if (!method || method === 'Pedido') return fail('Elige cómo pagó el cliente.')
  if (closedOn(state, date)) return fail('La caja de hoy ya se cerró.')
  const next: Movement = {
    ...movement,
    date,
    at: new Date().toISOString(),
    method,
    notes: movement.notes.replace(PENDING_ORDER, `Cobrado el ${date}.`),
    invoiced,
  }
  return {
    ok: true,
    value: next,
    patch: {
      movements: state.movements.map((item) => (item.id === movementId ? next : item)),
      sales: (state.sales ?? []).map((item) => (item.id === movement.saleId ? { ...item, status: 'pagada' as const, method, invoiced } : item)),
    },
  }
}

/**
 * Anula una venta. Si ya se cobró, deja un egreso de devolución con fecha de hoy y el mes original queda intacto.
 * Un pedido de la tienda que nunca se cobró simplemente se cancela.
 */
export function voidSale(state: AppState, saleId: string, reason: string, date = isoDate()): Op<Sale> {
  const sale = (state.sales ?? []).find((item) => item.id === saleId)
  if (!sale || sale.status === 'anulada') return fail('Esa venta ya no se puede anular.')
  if (!reason.trim()) return fail('Escribe el motivo de la anulación.')
  const movement = state.movements.find((item) => item.saleId === saleId && item.type === 'ingreso' && !item.reverses)
  const collected = Boolean(movement && movement.method !== 'Pedido')
  if (collected && closedOn(state, date)) return fail('La caja de hoy ya se cerró. La devolución se registra mañana.')
  const products = shelfOf(state.products).map((item) => ({ ...item }))
  const moves: StockMove[] = []
  for (const line of sale.lines) {
    if (!line.productId) continue
    const item = products.find((product) => product.id === line.productId)
    const before = Math.max(item?.stock ?? 0, 0)
    const move = shift(products, line.productId, line.qty, 'anulación', sale.number, reason.trim(), date, line.cost)
    if (item && line.cost !== undefined) {
      const cost = line.cost
      item.cost = round2(before + line.qty > 0 ? (before * (item.cost ?? cost) + line.qty * cost) / (before + line.qty) : cost)
    }
    if (move) moves.push(move)
  }
  const next: Sale = { ...sale, status: 'anulada' }
  let movements = state.movements
  if (movement && !collected) movements = movements.filter((item) => item.id !== movement.id)
  if (movement && collected) {
    movements = [
      {
        id: newId(),
        type: 'egreso',
        date,
        at: new Date().toISOString(),
        concept: `Devolución ${sale.number}${sale.clientName ? ` · ${sale.clientName}` : ''}`,
        amount: movement.amount,
        method: movement.method,
        notes: reason.trim(),
        document: nextDocument(state, 'egreso'),
        category: 'Devolución de venta',
        saleId,
        reverses: movement.id,
        invoiced: movement.invoiced,
      },
      ...movements,
    ]
  }
  return {
    ok: true,
    value: next,
    patch: {
      products,
      sales: (state.sales ?? []).map((item) => (item.id === saleId ? next : item)),
      stockMoves: [...moves, ...(state.stockMoves ?? [])],
      movements,
    },
  }
}

/** Alta o edición de un producto. La existencia solo se fija al darlo de alta; después se mueve con compras, ventas o ajustes. */
export function saveProduct(state: AppState, product: CatalogItem, canCost = true): Op<CatalogItem> {
  const name = product.name.trim()
  if (!name) return fail('El nombre es obligatorio.')
  if (!product.category) return fail('Elige una categoría.')
  if (!Number.isFinite(product.price) || product.price < 0) return fail('El precio no es válido.')
  if (!Number.isFinite(product.stock) || product.stock < 0) return fail('La existencia no es válida.')
  if (product.cost !== undefined && (!Number.isFinite(product.cost) || product.cost < 0)) return fail('El costo no es válido.')
  if (product.kind !== 'insumo' && product.active !== false && !product.image.trim()) return fail('El producto necesita una foto para salir en la portada.')
  const expiresOn = product.expiresOn?.trim() ?? ''
  if (product.expiresOn !== undefined && expiresOn && !/^\d{4}-\d{2}-\d{2}$/.test(expiresOn)) return fail('La fecha de vencimiento no es válida.')
  const products = shelfOf(state.products).map((item) => ({ ...item }))
  const previous = products.find((item) => item.id === product.id)
  const code = product.sku?.trim().toLowerCase() ?? ''
  if (code && code !== (previous?.sku?.trim().toLowerCase() ?? '') && products.some((item) => item.id !== product.id && item.sku?.trim().toLowerCase() === code)) {
    return fail('Ese código de barras ya es de otro producto.')
  }
  if (previous && product.cost !== undefined && round2(product.cost) !== (previous.cost ?? undefined) && !canCost) {
    return fail('Cambiar el costo necesita permiso para ajustar stock y costos.')
  }
  const next: CatalogItem = {
    ...product,
    id: product.id || newId(),
    name,
    detail: product.detail.trim(),
    unit: product.unit.trim() || 'pieza',
    price: round2(product.price),
    stock: previous ? previous.stock : 0,
    image: product.image.trim(),
    active: product.kind === 'insumo' ? false : product.active !== false,
    cost: product.cost !== undefined ? round2(product.cost) : previous?.cost,
    minStock: product.minStock !== undefined && Number.isFinite(product.minStock) ? Math.max(0, Math.floor(product.minStock)) : previous?.minStock,
    sku: product.sku?.trim() || undefined,
    expiresOn: product.expiresOn === undefined ? previous?.expiresOn : expiresOn || undefined,
  }
  const index = products.findIndex((item) => item.id === next.id)
  if (index >= 0) products[index] = next
  else products.unshift(next)
  const moves: StockMove[] = []
  const initial = Math.floor(product.stock)
  if (!previous && initial > 0) {
    const move = shift(products, next.id, initial, 'inicial', 'Alta', 'Existencia inicial', isoDate())
    if (move) moves.push(move)
  }
  return {
    ok: true,
    value: products.find((item) => item.id === next.id) ?? next,
    patch: { products, stockMoves: [...moves, ...(state.stockMoves ?? [])] },
  }
}

export type InventoryImportResult = { created: number; updated: number; unchanged: number }

/** Deja la existencia de cada fila y marca si el producto es de venta o de servicio. */
export function importInventory(state: AppState, rows: InventoryImportRow[]): Op<InventoryImportResult> {
  if (rows.length === 0) return fail('El archivo no tiene productos.')
  if (rows.length > 2000) return fail('El archivo trae más de 2000 productos. Divídelo para subirlo.')
  const names = new Set<string>()
  for (const row of rows) {
    const name = row.name.trim()
    if (!name) return fail('Hay un producto sin nombre.')
    const key = fold(name)
    if (names.has(key)) return fail(`${name} está repetido en el archivo.`)
    names.add(key)
    if (!Number.isInteger(row.qty) || row.qty < 0) return fail(`La existencia de ${name} tiene que ser un número entero.`)
    if (row.use !== 'venta' && row.use !== 'insumo') return fail(`Define si ${name} va a ventas o a servicio.`)
    if (row.cost !== undefined && (!Number.isFinite(row.cost) || row.cost < 0)) return fail(`El costo de ${name} no es válido.`)
    if (row.price !== undefined && (!Number.isFinite(row.price) || row.price < 0)) return fail(`El precio de ${name} no es válido.`)
    if (row.expiresOn !== undefined && row.expiresOn !== '' && !/^\d{4}-\d{2}-\d{2}$/.test(row.expiresOn)) return fail(`La fecha de vencimiento de ${name} no es válida.`)
    if (row.minStock !== undefined && (!Number.isInteger(row.minStock) || row.minStock < 0)) return fail(`El mínimo de ${name} tiene que ser un número entero.`)
  }

  const products = shelfOf(state.products).map((item) => ({ ...item }))
  const seen = new Map<string, string>()
  for (const row of rows) {
    const found = matchProduct(products, row)
    if (!found) continue
    const previous = seen.get(found.id)
    if (previous) return fail(`${row.name.trim()} y ${previous} son el mismo producto.`)
    seen.set(found.id, found.name)
  }

  const moves: StockMove[] = []
  const today = isoDate()
  const known = new Set(categoryNames(state.settings).map((item) => fold(item)))
  const extras = [...(state.settings.productCategories ?? [])]
  let created = 0
  let updated = 0
  let unchanged = 0

  const rememberCategory = (category: string | undefined) => {
    if (!category) return
    const name = normalizeCategory(category)
    const key = fold(name)
    if (known.has(key)) return
    extras.push(name)
    known.add(key)
  }

  for (const row of rows) {
    const name = row.name.trim()
    const found = matchProduct(products, row)
    rememberCategory(row.category)
    if (!found) {
      const item: CatalogItem = {
        id: newId(),
        name,
        detail: row.detail?.trim() || '',
        category: normalizeCategory(row.category || 'Consumible'),
        price: row.use === 'insumo' ? 0 : round2(row.price ?? 0),
        unit: row.unit?.trim() || 'pieza',
        stock: 0,
        image: row.image || '',
        active: false,
        kind: row.use,
        ...(row.sku?.trim() ? { sku: row.sku.trim() } : {}),
        ...(row.cost !== undefined ? { cost: round2(row.cost) } : {}),
        ...(row.minStock !== undefined ? { minStock: row.minStock } : {}),
        ...(row.expiresOn ? { expiresOn: row.expiresOn } : {}),
      }
      products.unshift(item)
      if (row.qty > 0) {
        const move = shift(products, item.id, row.qty, 'inicial', 'Excel', 'Carga de inventario', today, item.cost)
        if (move) moves.push(move)
      }
      created += 1
      continue
    }

    const snapshot = () =>
      JSON.stringify({
        kind: found.kind ?? 'venta',
        category: found.category,
        unit: found.unit,
        sku: found.sku ?? '',
        detail: found.detail,
        image: found.image ? '1' : '',
        cost: found.cost ?? null,
        price: found.price,
        expiresOn: found.expiresOn ?? '',
        minStock: found.minStock ?? null,
        stock: found.stock,
        active: found.active !== false,
      })
    const before = snapshot()
    found.kind = row.use
    if (row.use === 'insumo') found.active = false
    if (row.category) found.category = normalizeCategory(row.category)
    if (row.unit?.trim()) found.unit = row.unit.trim()
    if (row.detail?.trim() && !found.detail.trim()) found.detail = row.detail.trim()
    if (row.image && !found.image) found.image = row.image
    if (row.sku?.trim() && fold(row.sku) !== fold(found.sku ?? '')) found.sku = row.sku.trim()
    if (row.cost !== undefined) found.cost = round2(row.cost)
    if (row.price !== undefined && row.use !== 'insumo') found.price = round2(row.price)
    if (row.expiresOn) found.expiresOn = row.expiresOn
    if (row.minStock !== undefined) found.minStock = row.minStock
    const delta = row.qty - found.stock
    if (delta !== 0) {
      const move = shift(products, found.id, delta, 'ajuste', 'Excel', 'Carga de inventario', today)
      if (!move) return fail(`No se pudo actualizar ${name}.`)
      moves.push(move)
    }
    if (snapshot() === before) unchanged += 1
    else updated += 1
  }

  const patch: Partial<AppState> = { products, stockMoves: [...moves, ...(state.stockMoves ?? [])] }
  if (extras.length !== (state.settings.productCategories ?? []).length) {
    patch.settings = { ...state.settings, productCategories: extras }
  }
  return { ok: true, value: { created, updated, unchanged }, patch }
}

export function adjustStock(state: AppState, input: { productId: string; qty: number; kind: 'ajuste' | 'consumo'; note: string }): Op<StockMove> {
  const qty = Math.trunc(input.qty)
  if (!qty) return fail('Indica una cantidad distinta de cero.')
  if (!input.note.trim()) return fail('Anota el motivo del movimiento.')
  const products = shelfOf(state.products).map((item) => ({ ...item }))
  const item = products.find((product) => product.id === input.productId)
  if (!item) return fail('Producto no encontrado.')
  const signed = input.kind === 'consumo' ? -Math.abs(qty) : qty
  if (item.stock + signed < 0) return fail(`Solo hay ${item.stock} de ${item.name}.`)
  const move = shift(products, item.id, signed, input.kind, input.kind === 'consumo' ? 'Consumo' : 'Ajuste', input.note.trim(), isoDate())
  if (!move) return fail('Producto no encontrado.')
  return { ok: true, value: move, patch: { products, stockMoves: [move, ...(state.stockMoves ?? [])] } }
}

export function saveSupplier(state: AppState, supplier: Supplier): Op<Supplier> {
  const name = supplier.name.trim()
  if (!name) return fail('El nombre del proveedor es obligatorio.')
  const list = state.suppliers ?? []
  if (list.some((item) => item.id !== supplier.id && item.name.toLowerCase() === name.toLowerCase())) return fail('Ese proveedor ya existe.')
  const next: Supplier = {
    id: supplier.id || newId(),
    name,
    nit: supplier.nit.trim().toUpperCase(),
    phone: supplier.phone.trim() ? normalizePhone(supplier.phone) : '',
    email: supplier.email.trim(),
    contact: supplier.contact.trim(),
    notes: supplier.notes.trim(),
  }
  const exists = list.some((item) => item.id === next.id)
  return {
    ok: true,
    value: next,
    patch: { suppliers: exists ? list.map((item) => (item.id === next.id ? next : item)) : [next, ...list] },
  }
}

/** Producto que se da de alta desde la compra. */
export type NewProduct = { kind: ProductUse; unit: string; price: number; category: ShopCategoryName }

export type PurchaseInput = {
  date: string
  supplierId?: string
  invoice: string
  withTax: boolean
  lines: (PurchaseLine & { create?: NewProduct })[]
  terms: 'contado' | 'credito'
  method?: string
  dueDate?: string
  notes: string
}

export function recordPurchase(state: AppState, input: PurchaseInput): Op<Purchase> {
  const supplier = (state.suppliers ?? []).find((item) => item.id === input.supplierId)
  if (!supplier) return fail('Elige el proveedor.')
  const lines = input.lines
    .map((line) => ({ ...line, description: line.description.trim(), qty: Math.floor(line.qty), cost: round2(line.cost) }))
    .filter((line) => line.qty > 0)
  if (lines.length === 0) return fail('Agrega al menos una línea a la compra.')
  if (lines.some((line) => !Number.isFinite(line.cost) || line.cost < 0)) return fail('Revisa los costos de la compra.')
  if (lines.some((line) => !line.productId && !line.description)) return fail('Cada línea necesita producto o descripción.')
  if (input.terms === 'contado' && (!input.method || input.method === 'Pedido')) return fail('Elige cómo se pagó.')
  if (input.terms === 'contado' && closedOn(state, input.date)) return fail('La caja de ese día ya se cerró.')
  const total = round2(lines.reduce((sum, line) => sum + line.qty * line.cost, 0))
  if (total <= 0) return fail('La compra debe ser mayor a cero.')
  const short = input.terms === 'contado' ? pettyShort(state.movements, input.method ?? '', total) : null
  if (short) return fail(short)
  const credit = regimeOn(state.settings, input.date) === 'general' && input.withTax
  const number = nextSerial(state.purchases ?? [], 'COM', state.counters?.COM)
  const products = shelfOf(state.products).map((item) => ({ ...item }))
  for (const line of lines) {
    if (!line.create) continue
    const name = line.description
    if (products.some((item) => item.name.trim().toLowerCase() === name.toLowerCase())) return fail(`${name} ya existe: elígelo de la lista.`)
    const price = round2(line.create.price)
    if (line.create.kind === 'venta' && (!Number.isFinite(price) || price < 0)) return fail(`Revisa el precio de venta de ${name}.`)
    const item: CatalogItem = {
      id: newId(),
      name,
      detail: '',
      category: line.create.kind === 'insumo' ? 'Insumos' : line.create.category,
      price: line.create.kind === 'insumo' ? 0 : price,
      unit: line.create.unit.trim() || 'pieza',
      stock: 0,
      image: '',
      // Sin foto no se publica; se muestra en la tienda cuando le pongan foto.
      active: false,
      kind: line.create.kind,
    }
    products.unshift(item)
    line.productId = item.id
  }
  for (const line of lines) {
    delete line.create
    if (line.productId) line.use = products.find((item) => item.id === line.productId)?.kind ?? 'venta'
  }
  const moves: StockMove[] = []
  for (const line of lines) {
    if (!line.productId) continue
    const item = products.find((product) => product.id === line.productId)
    if (!item) return fail('Un producto de la compra ya no existe.')
    const unit = credit ? line.cost / (1 + IVA_RATE) : line.cost
    const before = Math.max(item.stock, 0)
    const cost = round2(before + line.qty > 0 ? (before * (item.cost ?? unit) + line.qty * unit) / (before + line.qty) : unit)
    const move = shift(products, item.id, line.qty, 'compra', number, supplier.name, input.date, round2(unit))
    item.cost = cost
    if (move) moves.push(move)
  }
  const purchase: Purchase = {
    id: newId(),
    number,
    date: input.date,
    supplierId: supplier.id,
    supplierName: supplier.name,
    invoice: input.invoice.trim(),
    withTax: credit,
    lines,
    total,
    terms: input.terms,
    notes: input.notes.trim(),
  }
  const patch: Partial<AppState> = {
    products,
    stockMoves: [...moves, ...(state.stockMoves ?? [])],
  }
  if (input.terms === 'contado') {
    const document = nextDocument(state, 'egreso')
    purchase.method = input.method
    purchase.document = document
    patch.movements = [
      {
        id: newId(),
        type: 'egreso',
        date: input.date,
        at: new Date().toISOString(),
        concept: `Compra ${number} · ${supplier.name}`,
        amount: total,
        method: input.method ?? 'Efectivo',
        notes: [purchase.invoice ? `Factura ${purchase.invoice}` : '', ...lines.map((line) => `· ${line.description} × ${line.qty}`)].filter(Boolean).join('\n'),
        document,
        category: 'Compras',
        purchaseId: purchase.id,
      },
      ...state.movements,
    ]
  } else {
    const payable: Payable = {
      id: newId(),
      number: nextSerial(state.payables ?? [], 'CXP', state.counters?.CXP),
      date: input.date,
      dueDate: input.dueDate || addDays(input.date, 30),
      supplierId: supplier.id,
      supplierName: supplier.name,
      invoice: purchase.invoice,
      concept: `Compra ${number}`,
      category: 'Compras',
      amount: total,
      payments: [],
      purchaseId: purchase.id,
    }
    purchase.dueDate = payable.dueDate
    purchase.payableId = payable.id
    patch.payables = [payable, ...(state.payables ?? [])]
  }
  patch.purchases = [purchase, ...(state.purchases ?? [])]
  return { ok: true, value: purchase, patch }
}

export type SupplierOrderInput = {
  /** Si viene, se corrige ese pedido. Tiene que estar en borrador o por llegar. */
  id?: string
  date: string
  supplierId?: string
  notes: string
  lines: { productId?: string; description: string; qty: number }[]
}

function orderLines(state: AppState, rawLines: SupplierOrderInput['lines']): Op<PurchaseLine[]> {
  const products = shelfOf(state.products)
  const lines: PurchaseLine[] = []
  const seen = new Set<string>()
  for (const raw of rawLines) {
    if (!Number.isInteger(raw.qty)) return fail('La cantidad tiene que ser un número entero.')
    if (raw.qty <= 0) continue
    const named = raw.productId ? products.find((item) => item.id === raw.productId) : matchProduct(products, { name: raw.description })
    if (raw.productId && !named) return fail('Un producto del pedido ya no existe.')
    const description = (named?.name ?? raw.description).trim()
    if (!description) return fail('Cada línea necesita un producto.')
    const key = named ? `id:${named.id}` : `name:${fold(description)}`
    if (seen.has(key)) return fail(`${description} está repetido en el pedido.`)
    seen.add(key)
    lines.push({
      ...(named ? { productId: named.id, use: named.kind ?? 'venta' } : {}),
      description,
      qty: raw.qty,
      cost: 0,
    })
  }
  if (lines.length === 0) return fail('Agrega al menos un producto al pedido.')
  return { ok: true, value: lines, patch: {} }
}

/** Lista para el proveedor, sin precios y sin tocar existencia. El ingreso al inventario ocurre al recibirla. */
export function placeSupplierOrder(state: AppState, input: SupplierOrderInput): Op<Purchase> {
  const supplier = (state.suppliers ?? []).find((item) => item.id === input.supplierId)
  if (!supplier) return fail('Elige el proveedor.')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) return fail('La fecha no es válida.')
  const built = orderLines(state, input.lines)
  if (!built.ok) return built
  const lines = built.value
  if (input.id) {
    const current = (state.purchases ?? []).find((item) => item.id === input.id)
    if (!current) return fail('Ese pedido ya no está.')
    if (current.stage === 'recibida') return fail('La mercadería ya entró al inventario. Ese pedido ya no se puede corregir.')
    if (current.stage !== 'borrador' && current.stage !== 'pedida') return fail('Una compra con factura no vuelve a borrador.')
    const purchase: Purchase = {
      ...current,
      date: input.date,
      supplierId: supplier.id,
      supplierName: supplier.name,
      notes: input.notes.trim(),
      lines,
      total: 0,
      invoice: '',
      withTax: false,
      stage: 'pedida',
    }
    return {
      ok: true,
      value: purchase,
      patch: { purchases: (state.purchases ?? []).map((item) => (item.id === purchase.id ? purchase : item)) },
    }
  }
  const purchase: Purchase = {
    id: newId(),
    number: nextSerial(state.purchases ?? [], 'COM', state.counters?.COM),
    date: input.date,
    supplierId: supplier.id,
    supplierName: supplier.name,
    invoice: '',
    withTax: false,
    lines,
    total: 0,
    terms: 'contado',
    notes: input.notes.trim(),
    stage: 'pedida',
  }
  return { ok: true, value: purchase, patch: { purchases: [purchase, ...(state.purchases ?? [])] } }
}

/** El pedido confirmado vuelve a borrador mientras la mercadería no haya llegado. No toca existencia ni caja. */
export function reopenSupplierOrder(state: AppState, purchaseId: string): Op<Purchase> {
  const purchase = (state.purchases ?? []).find((item) => item.id === purchaseId)
  if (!purchase) return fail('Ese pedido ya no está.')
  if (purchase.stage === 'borrador') return { ok: true, value: purchase, patch: {} }
  if (purchase.stage === 'recibida') return fail('La mercadería ya entró al inventario. Ese pedido ya no se puede corregir.')
  if (purchase.stage !== 'pedida') return fail('Una compra con factura no vuelve a borrador.')
  const next: Purchase = { ...purchase, stage: 'borrador' }
  return {
    ok: true,
    value: next,
    patch: { purchases: (state.purchases ?? []).map((item) => (item.id === next.id ? next : item)) },
  }
}

export type ReceiveChoice = { index: number; use: ProductUse; category?: string }

/** Al llegar la mercadería, cada línea entra al inventario como consumible o como producto de la tienda. */
export function receiveSupplierOrder(state: AppState, purchaseId: string, choices: ReceiveChoice[]): Op<Purchase> {
  const purchase = (state.purchases ?? []).find((item) => item.id === purchaseId)
  if (!purchase || purchase.stage !== 'pedida') return fail('Este pedido ya no está pendiente de llegar.')
  const choiceOf = new Map<number, ReceiveChoice>()
  for (const choice of choices) {
    if (choice.use !== 'venta' && choice.use !== 'insumo') return fail('Elige si cada producto es consumible o para la tienda en línea.')
    if (choiceOf.has(choice.index)) return fail('Hay un producto repetido al recibir el pedido.')
    choiceOf.set(choice.index, choice)
  }
  if (purchase.lines.some((_, index) => !choiceOf.has(index))) return fail('Falta definir el destino de cada producto.')

  const products = shelfOf(state.products).map((item) => ({ ...item }))
  const moves: StockMove[] = []
  const today = isoDate()
  const known = new Set(categoryNames(state.settings).map((item) => fold(item)))
  const extras = [...(state.settings.productCategories ?? [])]
  const remember = (category: string) => {
    const name = normalizeCategory(category)
    const key = fold(name)
    if (known.has(key)) return name
    extras.push(name)
    known.add(key)
    return name
  }
  const lines: PurchaseLine[] = []
  const seen = new Set<string>()
  for (let index = 0; index < purchase.lines.length; index += 1) {
    const line = purchase.lines[index]
    const choice = choiceOf.get(index)!
    let found = line.productId ? products.find((item) => item.id === line.productId) : matchProduct(products, { name: line.description })
    if (line.productId && !found) return fail(`${line.description} ya no está en el inventario.`)
    if (!found) {
      const category = choice.use === 'insumo' ? 'Consumible' : remember(choice.category || categoryNames(state.settings)[0] || 'Accesorios')
      found = {
        id: newId(),
        name: line.description.trim(),
        detail: '',
        category,
        price: 0,
        unit: 'pieza',
        stock: 0,
        image: '',
        active: false,
        kind: choice.use,
      }
      products.unshift(found)
    } else {
      found.kind = choice.use
      if (choice.use === 'insumo') found.active = false
    }
    if (seen.has(found.id)) return fail(`${found.name} está repetido en el pedido.`)
    seen.add(found.id)
    const move = shift(products, found.id, line.qty, 'compra', purchase.number, purchase.supplierName, today)
    if (!move) return fail(`No se pudo ingresar ${found.name}.`)
    moves.push(move)
    lines.push({ ...line, productId: found.id, use: choice.use })
  }

  const next: Purchase = { ...purchase, stage: 'recibida', receivedOn: today, lines }
  const patch: Partial<AppState> = {
    products,
    stockMoves: [...moves, ...(state.stockMoves ?? [])],
    purchases: (state.purchases ?? []).map((item) => (item.id === purchase.id ? next : item)),
  }
  if (extras.length !== (state.settings.productCategories ?? []).length) {
    patch.settings = { ...state.settings, productCategories: extras }
  }
  return { ok: true, value: next, patch }
}

function netUnit(purchase: Purchase, cost: number) {
  return round2(purchase.withTax ? cost / (1 + IVA_RATE) : cost)
}

/** Ajusta el costo del kárdex y, si esa compra sigue siendo el último movimiento, el costo promedio. */
function retouchPurchaseCost(products: CatalogItem[], moves: StockMove[], purchase: Purchase, lines: PurchaseLine[]) {
  const indexes = new Map<string, number[]>()
  lines.forEach((line, index) => {
    if (!line.productId) return
    const list = indexes.get(line.productId) ?? []
    list.push(index)
    indexes.set(line.productId, list)
  })
  for (const [productId, lineIndexes] of indexes) {
    const item = products.find((product) => product.id === productId)
    const own = moves.filter((move) => move.productId === productId && move.reference === purchase.number && move.kind === 'compra')
    if (!item || own.length === 0) continue
    const tail = item.stock === own[own.length - 1].balance
    let qty = own[0].balance - own[0].qty
    let cost = own[0].costBefore
    own.forEach((move, at) => {
      const line = lines[lineIndexes[at] ?? -1]
      if (!line) return
      const unit = netUnit(purchase, line.cost)
      move.unitCost = unit
      if (!tail) return
      const nextQty = qty + line.qty
      cost = round2(nextQty > 0 ? (qty * (cost ?? unit) + line.qty * unit) / nextQty : unit)
      qty = nextQty
    })
    if (tail && cost !== undefined) item.cost = cost
  }
}

/** Costo que tenía el producto antes de esta compra, si nadie movió la existencia después. */
function costBeforePurchase(product: CatalogItem, moves: StockMove[], purchase: Purchase) {
  const own = moves.filter((move) => move.productId === product.id && move.reference === purchase.number && move.kind === 'compra')
  if (own.length === 0 || product.stock !== own[own.length - 1].balance) return undefined
  return own[0].costBefore
}

/**
 * Corrige el costo de una compra con factura. El pedido sin precios se corrige en Pedido.
 * No toca un pago de un día ya cerrado, ni deja la deuda por debajo de lo ya pagado.
 */
export function correctPurchasePrices(state: AppState, purchaseId: string, costs: number[]): Op<Purchase> {
  const purchase = (state.purchases ?? []).find((item) => item.id === purchaseId)
  if (!purchase) return fail('Esa compra ya no está.')
  if (purchase.stage) return fail('Un pedido no lleva precios. Se corrige en Pedido, o se cancela si ya no va.')
  if (costs.length !== purchase.lines.length) return fail('Falta el costo de una línea.')
  const lines = purchase.lines.map((line, index) => ({ ...line, cost: round2(costs[index]) }))
  if (lines.some((line) => !Number.isFinite(line.cost) || line.cost < 0)) return fail('Revisa los costos de la compra.')
  const total = round2(lines.reduce((sum, line) => sum + line.qty * line.cost, 0))
  if (total <= 0) return fail('La compra debe ser mayor a cero.')
  if (total === round2(purchase.total) && lines.every((line, index) => line.cost === round2(purchase.lines[index].cost))) {
    return fail('El precio es el mismo.')
  }

  const patch: Partial<AppState> = {}
  if (purchase.terms === 'contado') {
    const movement = state.movements.find((item) => item.purchaseId === purchase.id && item.type === 'egreso' && !item.reverses)
    if (!movement) return fail('No está el pago de esa compra.')
    if (closedOn(state, movement.date)) return fail('La caja de ese día ya se cerró. El pago no se puede cambiar.')
    if (movement.method === PETTY_CASH && total > movement.amount) {
      const short = pettyShort(state.movements, movement.method, round2(total - movement.amount))
      if (short) return fail(short)
    }
    const notes = [purchase.invoice ? `Factura ${purchase.invoice}` : '', ...lines.map((line) => `· ${line.description} × ${line.qty}`)].filter(Boolean).join('\n')
    patch.movements = state.movements.map((item) => (item.id === movement.id ? { ...item, amount: total, notes } : item))
  } else {
    const payable = (state.payables ?? []).find((item) => item.id === purchase.payableId)
    if (!payable) return fail('No está la deuda de esa compra.')
    const paid = round2(payable.payments.reduce((sum, item) => sum + item.amount, 0))
    if (total < paid) return fail(`Ya se pagaron ${money(paid)}. El total no puede quedar por debajo.`)
    patch.payables = (state.payables ?? []).map((item) => (item.id === payable.id ? { ...item, amount: total } : item))
  }

  const products = (state.products ?? []).map((item) => ({ ...item }))
  const stockMoves = (state.stockMoves ?? []).map((item) => ({ ...item }))
  retouchPurchaseCost(products, stockMoves, purchase, lines)
  const next: Purchase = { ...purchase, lines, total }
  patch.products = products
  patch.stockMoves = stockMoves
  patch.purchases = (state.purchases ?? []).map((item) => (item.id === next.id ? next : item))
  return { ok: true, value: next, patch }
}

/** Quita una compra o cancela un pedido. Revierte la existencia y el pago solo si el día sigue abierto y la deuda no tiene abonos. */
export function cancelPurchase(state: AppState, purchaseId: string): Op<Purchase> {
  const purchase = (state.purchases ?? []).find((item) => item.id === purchaseId)
  if (!purchase) return fail('Esa compra ya no está.')
  const purchases = (state.purchases ?? []).filter((item) => item.id !== purchase.id)
  if (purchase.stage === 'borrador' || purchase.stage === 'pedida') {
    return { ok: true, value: purchase, patch: { purchases } }
  }

  if (!purchase.stage && purchase.terms === 'contado') {
    const movement = state.movements.find((item) => item.purchaseId === purchase.id && item.type === 'egreso' && !item.reverses)
    if (!movement) return fail('No está el pago de esa compra.')
    if (closedOn(state, movement.date)) return fail('La caja de ese día ya se cerró. Esa compra no se puede eliminar.')
  }
  if (!purchase.stage && purchase.terms === 'credito') {
    const payable = (state.payables ?? []).find((item) => item.id === purchase.payableId)
    if (!payable) return fail('No está la deuda de esa compra.')
    if (payable.payments.length > 0) return fail('Esa compra ya tiene pagos. No se puede eliminar.')
  }

  const products = (state.products ?? []).map((item) => ({ ...item }))
  const needed = new Map<string, { qty: number; name: string }>()
  for (const line of purchase.lines) {
    if (!line.productId || line.qty <= 0) continue
    const current = needed.get(line.productId) ?? { qty: 0, name: line.description }
    current.qty += line.qty
    needed.set(line.productId, current)
  }
  const reversals: StockMove[] = []
  for (const [productId, need] of needed) {
    const item = products.find((product) => product.id === productId)
    if (!item || item.stock < need.qty) return fail(`Ya no hay suficiente existencia de ${need.name} para eliminar la compra.`)
    const restore = costBeforePurchase(item, state.stockMoves ?? [], purchase)
    const move = shift(products, productId, -need.qty, 'anulación', purchase.number, 'Compra cancelada', isoDate())
    if (!move) return fail(`No se pudo sacar ${need.name} del inventario.`)
    if (restore !== undefined) item.cost = restore
    reversals.push(move)
  }

  const patch: Partial<AppState> = {
    purchases,
    products,
    stockMoves: [...reversals, ...(state.stockMoves ?? [])],
  }
  if (!purchase.stage && purchase.terms === 'contado') patch.movements = state.movements.filter((item) => item.purchaseId !== purchase.id)
  if (!purchase.stage && purchase.terms === 'credito') patch.payables = (state.payables ?? []).filter((item) => item.id !== purchase.payableId)
  return { ok: true, value: purchase, patch }
}

export type PurchaseSplit = { venta: number; insumo: number; gasto: number }

/** Lo comprado para vender, lo que se usa en los servicios y lo que no entra a inventario. Compras viejas toman el tipo actual del producto. */
export function purchaseSplit(purchases: Purchase[], products?: CatalogItem[]): PurchaseSplit {
  const kinds = new Map(shelfOf(products).map((item) => [item.id, item.kind ?? 'venta']))
  const split: PurchaseSplit = { venta: 0, insumo: 0, gasto: 0 }
  for (const purchase of purchases) {
    for (const line of purchase.lines) {
      const use = line.productId ? (line.use ?? kinds.get(line.productId) ?? 'venta') : 'gasto'
      split[use] = round2(split[use] + line.qty * line.cost)
    }
  }
  return split
}

export function payableBalance(payable: Payable) {
  return round2(payable.amount - payable.payments.reduce((sum, item) => sum + item.amount, 0))
}

export function savePayable(
  state: AppState,
  input: { date: string; dueDate: string; supplierId?: string; supplierName: string; invoice: string; concept: string; category: string; amount: number; withTax?: boolean },
): Op<Payable> {
  const amount = round2(input.amount)
  const supplier = (state.suppliers ?? []).find((item) => item.id === input.supplierId)
  const supplierName = supplier?.name ?? input.supplierName.trim()
  if (!supplierName) return fail('Indica a quién se le debe.')
  if (!input.concept.trim()) return fail('Escribe el concepto de la factura.')
  if (!Number.isFinite(amount) || amount <= 0) return fail('El monto debe ser mayor a cero.')
  if (!input.dueDate) return fail('Indica la fecha de vencimiento.')
  const payable: Payable = {
    id: newId(),
    number: nextSerial(state.payables ?? [], 'CXP', state.counters?.CXP),
    date: input.date,
    dueDate: input.dueDate,
    supplierId: supplier?.id,
    supplierName,
    invoice: input.invoice.trim(),
    concept: input.concept.trim(),
    category: input.category || 'Otros gastos',
    amount,
    payments: [],
    ...(input.withTax ? { withTax: true } : {}),
  }
  return { ok: true, value: payable, patch: { payables: [payable, ...(state.payables ?? [])] } }
}

export function payPayable(state: AppState, input: { payableId: string; amount: number; method: string; date: string }): Op<Movement> {
  const payable = (state.payables ?? []).find((item) => item.id === input.payableId)
  if (!payable) return fail('Factura no encontrada.')
  const balance = payableBalance(payable)
  const amount = round2(input.amount)
  if (balance <= 0) return fail('Esa factura ya está pagada.')
  if (!Number.isFinite(amount) || amount <= 0) return fail('El pago debe ser mayor a cero.')
  if (amount > balance) return fail(`El saldo es ${money(balance)}.`)
  if (!input.method || input.method === 'Pedido') return fail('Elige cómo se pagó.')
  if (closedOn(state, input.date)) return fail('La caja de ese día ya se cerró.')
  const short = pettyShort(state.movements, input.method, amount)
  if (short) return fail(short)
  const document = nextDocument(state, 'egreso')
  const movement: Movement = {
    id: newId(),
    type: 'egreso',
    date: input.date,
    at: new Date().toISOString(),
    concept: `Pago ${payable.number} · ${payable.supplierName}`,
    amount,
    method: input.method,
    notes: [payable.concept, payable.invoice ? `Factura ${payable.invoice}` : '', amount < balance ? `Abono. Saldo ${money(balance - amount)}` : 'Liquida la factura.'].filter(Boolean).join('\n'),
    document,
    category: payable.category,
    payableId: payable.id,
  }
  const next: Payable = { ...payable, payments: [...payable.payments, { id: newId(), date: input.date, amount, method: input.method, document }] }
  return {
    ok: true,
    value: movement,
    patch: {
      movements: [movement, ...state.movements],
      payables: (state.payables ?? []).map((item) => (item.id === payable.id ? next : item)),
    },
  }
}

export function saveFixedCost(state: AppState, item: FixedCost): Op<FixedCost> {
  const name = item.name.trim()
  const amount = round2(item.amount)
  if (!name) return fail('Escribe el nombre del gasto fijo.')
  if (!Number.isFinite(amount) || amount <= 0) return fail('El monto debe ser mayor a cero.')
  const day = Math.min(28, Math.max(1, Math.floor(item.day) || 1))
  const next: FixedCost = { ...item, id: item.id || newId(), name, amount, day, category: item.category || 'Otros gastos' }
  const list = state.fixedCosts ?? []
  const exists = list.some((entry) => entry.id === next.id)
  return { ok: true, value: next, patch: { fixedCosts: exists ? list.map((entry) => (entry.id === next.id ? next : entry)) : [...list, next] } }
}

export function payFixedCost(state: AppState, input: { fixedId: string; period: string; amount: number; method: string; date: string; withTax?: boolean }): Op<Movement> {
  const fixed = (state.fixedCosts ?? []).find((item) => item.id === input.fixedId)
  if (!fixed) return fail('Gasto fijo no encontrado.')
  if (state.movements.some((item) => item.fixedId === fixed.id && item.period === input.period)) return fail(`${fixed.name} ya se pagó ese mes.`)
  const amount = round2(input.amount)
  if (!Number.isFinite(amount) || amount <= 0) return fail('El monto debe ser mayor a cero.')
  if (!input.method || input.method === 'Pedido') return fail('Elige cómo se pagó.')
  if (closedOn(state, input.date)) return fail('La caja de ese día ya se cerró.')
  const short = pettyShort(state.movements, input.method, amount)
  if (short) return fail(short)
  const movement: Movement = {
    id: newId(),
    type: 'egreso',
    date: input.date,
    at: new Date().toISOString(),
    concept: `${fixed.name} · ${input.period}`,
    area: fixed.area ?? defaultArea(fixed.category),
    amount,
    method: input.method,
    notes: 'Gasto fijo del mes.',
    document: nextDocument(state, 'egreso'),
    category: fixed.category,
    fixedId: fixed.id,
    period: input.period,
    ...(input.withTax ?? fixed.withTax ? { withTax: true } : {}),
  }
  return { ok: true, value: movement, patch: { movements: [movement, ...state.movements] } }
}

/** Plantilla de un gasto que se repite todos los días. */
export function saveDailyExpense(state: AppState, item: DailyExpense): Op<DailyExpense> {
  const name = item.name.trim()
  const amount = round2(item.amount)
  if (!name) return fail('Escribe el nombre del gasto.')
  if (name.length > 80) return fail('El nombre del gasto es demasiado largo.')
  if (!Number.isFinite(amount) || amount <= 0) return fail('El monto habitual debe ser mayor a cero.')
  if (!(EXPENSE_METHODS as readonly string[]).includes(item.method)) return fail('Elige cómo se paga.')
  const category = item.category || 'Otros gastos'
  const next: DailyExpense = { ...item, id: item.id || newId(), name, amount, category, active: item.active !== false, area: item.area ?? defaultArea(category) }
  const list = state.dailyExpenses ?? []
  const exists = list.some((entry) => entry.id === next.id)
  return { ok: true, value: next, patch: { dailyExpenses: exists ? list.map((entry) => (entry.id === next.id ? next : entry)) : [...list, next] } }
}

/** Quién y cuándo puede registrar un gasto diario: solo hoy o un día abierto, una vez por plantilla y día, y nunca por más del tope. */
function dailyError(state: AppState, template: DailyExpense | undefined, input: { date: string; amount: number; method: string }, ignore: Movement[] = []) {
  if (!template || !template.active) return 'Ese gasto diario no existe o está desactivado.'
  const amount = round2(input.amount)
  if (!Number.isFinite(amount) || amount <= 0) return 'El monto debe ser mayor a cero.'
  if (amount > round2(template.amount)) return `El monto no puede pasar de ${money(template.amount)}, que es el tope de este gasto.`
  if (!(EXPENSE_METHODS as readonly string[]).includes(input.method)) return 'Elige cómo se pagó.'
  if (!input.date || input.date > isoDate()) return 'La fecha no puede ser futura.'
  if (closedOn(state, input.date)) return 'La caja de ese día ya se cerró.'
  if ([...state.movements, ...ignore].some((item) => item.dailyId === template.id && item.date === input.date && item.type === 'egreso')) {
    return `${template.name} ya se registró ese día.`
  }
  return pettyShort(state.movements, input.method, amount)
}

function dailyMovement(state: AppState, template: DailyExpense, input: { id?: string; date: string; amount: number; method: string; at?: string; document?: string }): Movement {
  let document = input.document?.trim() || nextDocument(state, 'egreso')
  if (state.movements.some((item) => item.document === document)) document = nextDocument(state, 'egreso')
  return {
    id: input.id || newId(),
    type: 'egreso',
    date: input.date,
    at: input.at || new Date().toISOString(),
    concept: `${template.name} · gasto diario`,
    area: template.area ?? defaultArea(template.category),
    amount: round2(input.amount),
    method: input.method,
    notes: 'Gasto fijo diario.',
    document,
    category: template.category,
    dailyId: template.id,
  }
}

/** Registra el gasto diario de hoy en un toque. Baja el efectivo del corte si se pagó en efectivo. */
export function payDailyExpense(state: AppState, input: { dailyId: string; date?: string; amount?: number; method?: string }): Op<Movement> {
  const template = (state.dailyExpenses ?? []).find((item) => item.id === input.dailyId)
  const date = input.date || isoDate()
  const amount = input.amount ?? template?.amount ?? 0
  const method = input.method || template?.method || ''
  const problem = dailyError(state, template, { date, amount, method })
  if (problem) return fail(problem)
  const movement = dailyMovement(state, template!, { date, amount, method })
  return { ok: true, value: movement, patch: { movements: [movement, ...state.movements] } }
}

/** El servidor deja pasar solo los egresos nuevos que vienen de una plantilla y los reescribe con los datos de la plantilla. */
function acceptDailyExpenses(current: AppState, incoming: Movement[]) {
  const known = new Set(current.movements.map((item) => item.id))
  const accepted: Movement[] = []
  for (const item of incoming) {
    if (!item || typeof item.id !== 'string' || known.has(item.id) || item.type !== 'egreso' || typeof item.dailyId !== 'string') continue
    const template = (current.dailyExpenses ?? []).find((entry) => entry.id === item.dailyId)
    const input = { date: String(item.date ?? ''), amount: Number(item.amount), method: String(item.method ?? '') }
    if (dailyError(current, template, input, accepted)) continue
    accepted.push(dailyMovement(current, template!, { ...input, id: item.id, at: item.at, document: item.document }))
  }
  return accepted
}

/** Egresos de gasto diario que un usuario con acceso al corte puede sumar aunque no maneje gastos. */
export function dailyExpensesFrom(current: AppState, incoming: Movement[] | undefined) {
  return acceptDailyExpenses(current, Array.isArray(incoming) ? incoming : [])
}

export type WorkerPatch = Pick<User, 'serviceRates' | 'salesCommission' | 'commissionRate' | 'bonus' | 'incentive' | 'salaryAdvance' | 'workerExpense' | 'hiredAt' | 'salary' | 'salesGoal' | 'servicesGoal'>

export function updateWorker(state: AppState, id: string, patch: WorkerPatch): Op<User> {
  const target = state.users.find((item) => item.id === id)
  if (!target) return fail('Trabajador no encontrado.')
  for (const value of [patch.commissionRate, patch.bonus, patch.incentive, patch.salaryAdvance, patch.workerExpense, patch.salary, patch.salesGoal, patch.servicesGoal]) {
    if (value !== undefined && (!Number.isFinite(value) || value < 0)) return fail('Revisa los montos del trabajador.')
  }
  if (patch.commissionRate !== undefined && patch.commissionRate > 100) return fail('La comisión no puede pasar de 100 %.')
  const next: User = { ...target, ...patch, serviceRates: cleanServiceRates(patch.serviceRates), salesCommission: cleanSalesTiers(patch.salesCommission) ?? [], hiredAt: patch.hiredAt || undefined }
  return { ok: true, value: next, patch: { users: state.users.map((item) => (item.id === id ? next : item)) } }
}

export function payPayroll(state: AppState, input: { period: string; lines: PayrollLine[]; method: string; date: string }): Op<PayrollRun> {
  if ((state.payrolls ?? []).some((item) => item.period === input.period)) return fail('La planilla de ese mes ya se pagó.')
  const lines = input.lines.filter((line) => line.net > 0 || line.salary > 0)
  if (lines.length === 0) return fail('No hay trabajadores con salario para este mes.')
  const negative = lines.find((line) => line.net < 0)
  if (negative) return fail(`El líquido de ${negative.name} queda negativo. Revisa sus descuentos.`)
  if (!input.method || input.method === 'Pedido') return fail('Elige cómo se pagó.')
  if (closedOn(state, input.date)) return fail('La caja de ese día ya se cerró.')
  const net = round2(lines.reduce((sum, line) => sum + line.net, 0))
  const igss = round2(lines.reduce((sum, line) => sum + line.igss + line.employerIgss, 0))
  const run: PayrollRun = {
    id: newId(),
    period: input.period,
    paidAt: input.date,
    method: input.method,
    document: nextDocument(state, 'egreso'),
    lines,
  }
  const movement: Movement = {
    id: newId(),
    type: 'egreso',
    date: input.date,
    at: new Date().toISOString(),
    concept: `Planilla ${input.period}`,
    amount: net,
    method: input.method,
    notes: lines.map((line) => `· ${line.name}: ${money(line.net)}`).join('\n'),
    document: run.document,
    category: 'Planilla',
    payrollId: run.id,
  }
  const patch: Partial<AppState> = { movements: [movement, ...state.movements] }
  if (igss > 0) {
    const [year, month] = input.period.split('-').map(Number)
    const due = isoDate(new Date(year, month, 20))
    const payable: Payable = {
      id: newId(),
      number: nextSerial(state.payables ?? [], 'CXP', state.counters?.CXP),
      date: input.date,
      dueDate: due,
      supplierName: 'IGSS',
      invoice: '',
      concept: `Cuotas IGSS laboral y patronal · ${input.period}`,
      category: 'IGSS',
      amount: igss,
      payments: [],
      payrollId: run.id,
    }
    run.payableId = payable.id
    patch.payables = [payable, ...(state.payables ?? [])]
  }
  patch.payrolls = [run, ...(state.payrolls ?? [])]
  return { ok: true, value: run, patch }
}

export function voidPayroll(state: AppState, id: string): Op<null> {
  const run = (state.payrolls ?? []).find((item) => item.id === id)
  if (!run) return fail('Planilla no encontrada.')
  const payable = (state.payables ?? []).find((item) => item.id === run.payableId)
  if (payable && payable.payments.length > 0) return fail('Las cuotas del IGSS de esa planilla ya tienen pagos.')
  const movement = state.movements.find((item) => item.payrollId === id)
  if (movement && closedOn(state, movement.date)) return fail('La caja de ese día ya se cerró.')
  return {
    ok: true,
    value: null,
    patch: {
      payrolls: (state.payrolls ?? []).filter((item) => item.id !== id),
      movements: state.movements.filter((item) => item.payrollId !== id),
      payables: (state.payables ?? []).filter((item) => item.id !== run.payableId),
    },
  }
}

export function saveTask(state: AppState, task: Omit<Task, 'createdAt'> & { createdAt?: string }, userId?: string): Op<Task> {
  const title = task.title.trim()
  if (!title) return fail('Escribe la tarea.')
  const list = state.tasks ?? []
  const previous = list.find((item) => item.id === task.id)
  const next: Task = {
    ...task,
    id: task.id || newId(),
    title,
    detail: task.detail.trim(),
    assigneeId: task.assigneeId || undefined,
    dueDate: task.dueDate || undefined,
    createdBy: previous?.createdBy ?? userId,
    createdAt: previous?.createdAt ?? new Date().toISOString(),
  }
  return { ok: true, value: next, patch: { tasks: previous ? list.map((item) => (item.id === next.id ? next : item)) : [next, ...list] } }
}

export function setTaskStatus(state: AppState, id: string, status: TaskStatus): Op<Task> {
  const task = (state.tasks ?? []).find((item) => item.id === id)
  if (!task) return fail('Tarea no encontrada.')
  const next: Task = { ...task, status, doneAt: status === 'hecha' ? new Date().toISOString() : undefined }
  return { ok: true, value: next, patch: { tasks: (state.tasks ?? []).map((item) => (item.id === id ? next : item)) } }
}

export function removeTask(state: AppState, id: string): Op<null> {
  if (!(state.tasks ?? []).some((item) => item.id === id)) return fail('Tarea no encontrada.')
  return { ok: true, value: null, patch: { tasks: (state.tasks ?? []).filter((item) => item.id !== id) } }
}

export type CashSummary = {
  date: string
  from: string
  opening: number
  byMethod: Record<string, number>
  income: number
  expense: number
  cashIn: number
  cashOut: number
  deposited: number
  expected: number
  pending: number
  split: CashSplit
  movements: Movement[]
}

/** Unifica mayúsculas y espacios para que «tarjeta» y «Tarjeta» sean el mismo medio. */
export function canonicalMethod(method: string) {
  const key = method.trim().toLocaleLowerCase('es')
  if (key === 'efectivo') return 'Efectivo'
  if (key === 'tarjeta') return 'Tarjeta'
  if (key === 'transferencia') return 'Transferencia'
  if (key === 'pedido') return 'Pedido'
  return method.trim() || 'Sin medio'
}

/** Reposición que sale del banco, no de la gaveta. No es un cobro ni un gasto del corte. */
export function isBankRefill(item: Pick<Movement, 'type' | 'category' | 'method'>) {
  return item.type === 'egreso' && item.category === PETTY_REFILL && canonicalMethod(item.method) !== 'Efectivo'
}

/** Cobros de venta o de servicio, separados por factura. Las devoluciones restan; aportes y préstamos no entran. */
export function cashSplit(movements: Movement[], only?: string): CashSplit {
  const split: CashSplit = { facturado: { ventas: 0, servicios: 0 }, sinFactura: { ventas: 0, servicios: 0 } }
  const wanted = only ? canonicalMethod(only) : ''
  for (const item of movements) {
    const method = canonicalMethod(item.method)
    if (method === 'Pedido') continue
    if (wanted && method !== wanted) continue
    const refund = item.type === 'egreso' && Boolean(item.reverses && item.saleId)
    if (item.type === 'egreso' && !refund) continue
    const kind = item.saleId ? 'ventas' : item.folio != null || !item.category || item.category === 'Servicio' ? 'servicios' : null
    if (!kind) continue
    const bucket = split[item.invoiced ? 'facturado' : 'sinFactura']
    bucket[kind] = round2(bucket[kind] + (refund ? -item.amount : item.amount))
  }
  return split
}

export type MethodRow = { method: string; ventas: number; servicios: number; otros: number; egresos: number; neto: number }

/** Cobros y salidas de cada forma de pago (efectivo, tarjeta, transferencia…) separados en ventas, servicios y otros ingresos. */
export function methodBreakdown(movements: Movement[]): MethodRow[] {
  const rows = new Map<string, MethodRow>()
  for (const method of ['Efectivo', 'Tarjeta', 'Transferencia']) rows.set(method, { method, ventas: 0, servicios: 0, otros: 0, egresos: 0, neto: 0 })
  for (const item of movements) {
    const method = canonicalMethod(item.method)
    if (method === 'Pedido' || item.method === PETTY_CASH || isBankRefill(item)) continue
    const row = rows.get(method) ?? { method, ventas: 0, servicios: 0, otros: 0, egresos: 0, neto: 0 }
    const refund = item.type === 'egreso' && Boolean(item.reverses && item.saleId)
    if (item.type === 'egreso' && !refund) row.egresos = round2(row.egresos + item.amount)
    else {
      const kind = item.saleId ? 'ventas' : item.folio != null || !item.category || item.category === 'Servicio' ? 'servicios' : 'otros'
      row[kind] = round2(row[kind] + (refund ? -item.amount : item.amount))
    }
    row.neto = round2(row.ventas + row.servicios + row.otros - row.egresos)
    rows.set(method, row)
  }
  return [...rows.values()].sort((a, b) => (a.method === 'Efectivo' ? -1 : b.method === 'Efectivo' ? 1 : a.method.localeCompare(b.method)))
}

/** Billetes (Q) que se cuentan en el corte. */
export const BILLS = [200, 100, 50, 20, 10, 5, 1] as const
/** Monedas (Q) que se cuentan aparte de los billetes. */
export const COINS = [1, 0.5, 0.25, 0.1, 0.05] as const

export const emptyCount = (): CashCount => ({ bills: {}, coins: {} })

/** Centavos enteros de una fila: la cantidad por el valor de ese billete o moneda. */
export function lineCents(value: number, qty: number) {
  return Math.round(Number(value) * 100) * Math.max(0, Math.floor(Number(qty) || 0))
}

export function lineAmount(value: number, qty: number) {
  return lineCents(value, qty) / 100
}

export function countTotals(count?: CashCount) {
  const centsOf = (part: Record<string, number> | undefined) =>
    Object.entries(part ?? {}).reduce((total, [value, qty]) => total + lineCents(Number(value), qty), 0)
  const bills = centsOf(count?.bills)
  const coins = centsOf(count?.coins)
  return { bills: bills / 100, coins: coins / 100, total: (bills + coins) / 100 }
}

/** Corte anterior al día. El cierre de un día ya no arranca con ese efectivo: la suma vive en el depósito. */
export function cashPeriod(state: Pick<AppState, 'cashCloses' | 'settings'>, date: string) {
  const previous = (state.cashCloses ?? [])
    .filter((item) => item.date < date)
    .sort((a, b) => b.date.localeCompare(a.date) || (b.closedAt || '').localeCompare(a.closedAt || ''))[0]
  return {
    previous,
    from: date,
    opening: previous ? round2(previous.counted - (previous.depositedAtClose ?? 0)) : (state.settings.cashFloat ?? 0),
  }
}

/** Un cierre es solo ese día. Si ese día ya se cerró y es el último, el otro corte cuenta lo que entró después. */
export function closeWindow(state: AppState, date: string, _openingInput = 0) {
  const again = openAfterClose(state, date)
  const previous = again ? newestClose(state) : undefined
  const since = previous?.closedAt || ''
  const movements = again && previous ? state.movements.filter((item) => item.date === date && item.at && item.at >= since) : state.movements
  return { again, previous, summary: cashSummary(movements, date, 0, { from: date }) }
}

/**
 * Resumen de caja de `from` a `date`. El efectivo se acumula de un corte al siguiente
 * y solo baja con gastos en efectivo o depósitos al banco.
 */
export function cashSummary(
  movements: Movement[],
  date: string,
  opening: number,
  options: { from?: string; deposits?: CashDeposit[] } = {},
): CashSummary {
  const from = options.from && options.from < date ? options.from : date
  const inRange = (day: string) => from <= day && day <= date
  const today = movements.filter((item) => inRange(item.date))
  const deposited = round2((options.deposits ?? []).filter((item) => inRange(item.date)).reduce((sum, item) => sum + item.amount, 0))
  const byMethod: Record<string, number> = {}
  let income = 0
  let expense = 0
  let cashIn = 0
  let cashOut = 0
  let pending = 0
  for (const item of today) {
    const method = canonicalMethod(item.method)
    if (method === 'Pedido') {
      if (item.type === 'ingreso') pending += item.amount
      continue
    }
    if (item.method === PETTY_CASH || isBankRefill(item)) continue
    const signed = item.type === 'ingreso' ? item.amount : -item.amount
    byMethod[method] = round2((byMethod[method] ?? 0) + signed)
    if (item.type === 'ingreso') income += item.amount
    else expense += item.amount
    if (method === 'Efectivo') {
      if (item.type === 'ingreso') cashIn += item.amount
      else cashOut += item.amount
    }
  }
  return {
    date,
    from,
    opening: round2(opening),
    byMethod,
    income: round2(income),
    expense: round2(expense),
    cashIn: round2(cashIn),
    cashOut: round2(cashOut),
    deposited,
    expected: round2(opening + cashIn - cashOut - deposited),
    pending: round2(pending),
    split: cashSplit(today),
    movements: today,
  }
}

/**
 * Lo que va en cada boleta. Lo cobrado en efectivo baja por los gastos y los depósitos
 * que ya salieron de la gaveta. El fondo con el que empezó el corte se queda en caja.
 */
export function depositSuggestion(
  summary: { opening: number; expected: number },
  parts: { servicios: number; ventas: number },
) {
  const servicios = Math.max(0, Math.round(parts.servicios * 100))
  const ventas = Math.max(0, Math.round(parts.ventas * 100))
  const room = Math.max(0, Math.round((summary.expected - summary.opening) * 100))
  const target = Math.min(servicios + ventas, room)
  let cut = servicios + ventas - target
  const fromServicios = Math.min(servicios, cut)
  cut -= fromServicios
  const fromVentas = Math.min(ventas, cut)
  return {
    servicios: (servicios - fromServicios) / 100,
    ventas: (ventas - fromVentas) / 100,
    withheld: (fromServicios + fromVentas) / 100,
  }
}

/** Un resumen por día, sin arrastrar el efectivo de los días anteriores. */
export function dailyCash(movements: Movement[], deposits: CashDeposit[], from: string, to: string, opening: number) {
  const days: CashSummary[] = []
  if (!from || !to || from > to) return days
  for (let day = from; days.length < 400 && day <= to; day = addDays(day, 1)) {
    days.push(cashSummary(movements, day, day === from ? opening : 0, { deposits }))
  }
  return days
}

/** Cierra de un golpe todos los días desde el corte anterior; arranca con el efectivo que ese corte contó. */
export type SlipInput = {
  kind: DepositKind
  accountId: string
  reference: string
  amount: number
  /** Foto o archivo de la boleta. */
  photo?: string
  /** Motivo cuando ese tipo no se deposita en este corte. */
  reason?: string
}

/** Cuentas que se ofrecen para cada tipo de depósito. */
export function accountsFor(settings: Pick<AppState['settings'], 'bankAccounts'>, kind: DepositKind) {
  return (settings.bankAccounts ?? []).filter((item) => item.active && (item.use === kind || item.use === 'ambas'))
}

export function closeCash(
  state: AppState,
  input: { date: string; opening: number; counted: number; note: string; userId?: string; count?: CashCount; slips?: SlipInput[] },
): Op<CashClose> {
  if (input.date > isoDate()) return fail('No se puede cerrar un día que todavía no llega.')
  const { summary } = closeWindow(state, input.date, input.opening)
  const opening = summary.opening
  if (!Number.isFinite(opening) || opening < 0) return fail('El fondo de caja no es válido.')
  let count: CashCount | undefined
  if (input.count) {
    const clean = (part: Record<string, number>) =>
      Object.fromEntries(Object.entries(part).map(([key, qty]) => [key, Math.floor(Number(qty) || 0)]).filter(([, qty]) => (qty as number) > 0))
    count = { bills: clean(input.count.bills), coins: clean(input.count.coins) }
    const allowed = new Set([...BILLS.map(String), ...COINS.map(String)])
    const keys = [...Object.keys(count.bills), ...Object.keys(count.coins)]
    if (keys.some((key) => !allowed.has(key))) return fail('Hay una denominación que no existe.')
  }
  const counted = count ? countTotals(count).total : input.counted
  if (!Number.isFinite(counted) || counted < 0) return fail('Escribe el efectivo contado.')
  const difference = round2(counted - summary.expected)
  if (difference !== 0 && !input.note.trim()) return fail('Hay diferencia: anota el motivo antes de cerrar.')

  const id = newId()
  const closedAt = new Date().toISOString()
  const slips: CloseSlip[] = []
  const deposits: CashDeposit[] = []
  if (input.slips) {
    const kinds = new Set(input.slips.map((slip) => slip.kind))
    if (!kinds.has('servicios') || !kinds.has('ventas')) return fail('El corte lleva una boleta de servicios y otra de ventas.')
    for (const slip of input.slips) {
      const label = slip.kind === 'servicios' ? 'servicios' : 'ventas'
      const amount = round2(slip.amount || 0)
      if (!Number.isFinite(amount) || amount < 0) return fail(`El monto de la boleta de ${label} no es válido.`)
      if (amount === 0) {
        if (!slip.reason?.trim()) return fail(`Anota por qué no se depositó lo de ${label}.`)
        slips.push({ kind: slip.kind, amount: 0, reason: slip.reason.trim() })
        continue
      }
      const account = accountsFor(state.settings, slip.kind).find((item) => item.id === slip.accountId)
      if (!account) return fail(`Elige la cuenta de la boleta de ${label}. Si no hay, el administrador la agrega en Cuentas.`)
      if (!slip.reference.trim()) return fail(`Anota el número de la boleta de ${label}.`)
      if (slip.photo && !slip.photo.startsWith('data:image/') && !slip.photo.startsWith('data:application/pdf;')) return fail(`La boleta de ${label} debe ser una foto o un PDF.`)
      const deposit: CashDeposit = {
        id: newId(),
        date: input.date,
        amount,
        bank: account.bank || account.name,
        reference: slip.reference.trim(),
        note: `Corte · ${label}`,
        userId: input.userId,
        at: closedAt,
        kind: slip.kind,
        accountId: account.id,
        closeId: id,
        ...(slip.photo ? { photo: slip.photo } : {}),
      }
      deposits.push(deposit)
      slips.push({ kind: slip.kind, depositId: deposit.id, accountName: account.name, reference: deposit.reference, amount, ...(slip.reason?.trim() ? { reason: slip.reason.trim() } : {}) })
    }
  }
  const depositedAtClose = round2(deposits.reduce((sum, item) => sum + item.amount, 0))
  if (depositedAtClose > round2(counted)) return fail('Las boletas suman más que el efectivo contado.')

  const close: CashClose = {
    id,
    date: input.date,
    ...(summary.from !== input.date ? { from: summary.from } : {}),
    opening: summary.opening,
    cashIn: summary.cashIn,
    cashOut: summary.cashOut,
    deposited: summary.deposited,
    expected: summary.expected,
    counted: round2(counted),
    difference,
    byMethod: summary.byMethod,
    split: summary.split,
    closedBy: input.userId,
    closedAt,
    note: input.note.trim(),
    ...(count ? { count } : {}),
    ...(input.slips ? { slips, depositedAtClose } : {}),
  }
  return {
    ok: true,
    value: close,
    patch: {
      cashCloses: [close, ...(state.cashCloses ?? [])],
      ...(deposits.length ? { deposits: [...deposits, ...(state.deposits ?? [])] } : {}),
    },
  }
}

function sameExcept<T extends { id: string }>(before: T[], after: T[], removedId?: string) {
  const expected = removedId ? before.filter((item) => item.id !== removedId) : before
  return JSON.stringify(expected) === JSON.stringify(after)
}

function stockShiftOk(before: AppState, after: AppState, purchase: Purchase) {
  const delta = new Map<string, number>()
  for (const line of purchase.lines) {
    if (!line.productId || line.qty <= 0) continue
    delta.set(line.productId, (delta.get(line.productId) ?? 0) + line.qty)
  }
  const prior = before.products ?? []
  const next = after.products ?? []
  if (prior.length !== next.length) return false
  for (let index = 0; index < prior.length; index += 1) {
    if (prior[index].id !== next[index].id) return false
    const { stock: beforeStock, cost: beforeCost, ...beforeRest } = prior[index]
    const { stock: afterStock, cost: afterCost, ...afterRest } = next[index]
    if (JSON.stringify(beforeRest) !== JSON.stringify(afterRest)) return false
    const qty = delta.get(prior[index].id) ?? 0
    if (afterStock !== beforeStock - qty) return false
    const restore = qty > 0 ? costBeforePurchase(prior[index], before.stockMoves ?? [], purchase) : undefined
    if ((restore ?? beforeCost) !== afterCost) return false
  }
  const previous = before.stockMoves ?? []
  const added = (after.stockMoves ?? []).filter((move) => !previous.some((item) => item.id === move.id))
  const kept = (after.stockMoves ?? []).filter((move) => previous.some((item) => item.id === move.id))
  if (JSON.stringify(kept) !== JSON.stringify(previous)) return false
  if (added.length !== delta.size) return false
  for (const move of added) {
    if (move.kind !== 'anulación' || move.reference !== purchase.number || move.qty !== -(delta.get(move.productId) ?? NaN)) return false
  }
  return true
}

function purchaseRemovalOk(before: AppState, after: AppState, purchase: Purchase) {
  if (purchase.stage === 'borrador' || purchase.stage === 'pedida') {
    return (
      !before.movements.some((item) => item.purchaseId === purchase.id) &&
      JSON.stringify(before.movements) === JSON.stringify(after.movements) &&
      JSON.stringify(before.payables ?? []) === JSON.stringify(after.payables ?? []) &&
      JSON.stringify(before.stockMoves ?? []) === JSON.stringify(after.stockMoves ?? []) &&
      JSON.stringify(before.products ?? []) === JSON.stringify(after.products ?? [])
    )
  }
  if (purchase.stage === 'recibida') {
    return (
      JSON.stringify(before.movements) === JSON.stringify(after.movements) &&
      JSON.stringify(before.payables ?? []) === JSON.stringify(after.payables ?? []) &&
      stockShiftOk(before, after, purchase)
    )
  }
  if (purchase.stage) return false
  if (purchase.terms === 'contado') {
    const movement = before.movements.find((item) => item.purchaseId === purchase.id && item.type === 'egreso' && !item.reverses)
    if (!movement || closedOn(before, movement.date)) return false
    if (!sameExcept(before.movements, after.movements, movement.id)) return false
    if (JSON.stringify(before.payables ?? []) !== JSON.stringify(after.payables ?? [])) return false
  } else {
    const payable = (before.payables ?? []).find((item) => item.id === purchase.payableId)
    if (!payable || payable.payments.length > 0) return false
    if (JSON.stringify(before.movements) !== JSON.stringify(after.movements)) return false
    if (!sameExcept(before.payables ?? [], after.payables ?? [], payable.id)) return false
  }
  return stockShiftOk(before, after, purchase)
}

function purchasePriceOk(before: AppState, after: AppState, prev: Purchase, next: Purchase) {
  if (prev.stage || next.stage) return false
  if (prev.number !== next.number || prev.date !== next.date || (prev.supplierId ?? '') !== (next.supplierId ?? '')) return false
  if (prev.supplierName !== next.supplierName || prev.invoice !== next.invoice || prev.withTax !== next.withTax) return false
  if (prev.terms !== next.terms || (prev.method ?? '') !== (next.method ?? '') || (prev.payableId ?? '') !== (next.payableId ?? '')) return false
  if ((prev.document ?? '') !== (next.document ?? '') || prev.notes !== next.notes) return false
  if (prev.lines.length !== next.lines.length) return false
  for (let index = 0; index < prev.lines.length; index += 1) {
    const beforeLine = prev.lines[index]
    const afterLine = next.lines[index]
    if ((beforeLine.productId ?? '') !== (afterLine.productId ?? '') || beforeLine.description !== afterLine.description) return false
    if (beforeLine.qty !== afterLine.qty || (beforeLine.use ?? '') !== (afterLine.use ?? '')) return false
    if (!Number.isFinite(afterLine.cost) || afterLine.cost < 0) return false
  }
  const total = round2(next.lines.reduce((sum, line) => sum + line.qty * line.cost, 0))
  if (total <= 0 || round2(next.total) !== total) return false
  if (next.terms === 'contado') {
    const movement = before.movements.find((item) => item.purchaseId === prev.id && item.type === 'egreso' && !item.reverses)
    if (!movement) return false
    if (before.movements.length !== after.movements.length) return false
    for (let index = 0; index < before.movements.length; index += 1) {
      const prior = before.movements[index]
      const item = after.movements[index]
      if (prior.id !== item.id) return false
      if (prior.id !== movement.id) {
        if (JSON.stringify(prior) !== JSON.stringify(item)) return false
        continue
      }
      const { amount: beforeAmount, notes: _beforeNotes, ...beforeRest } = prior
      const { amount: afterAmount, notes: _afterNotes, ...afterRest } = item
      if (JSON.stringify(beforeRest) !== JSON.stringify(afterRest)) return false
      if (round2(afterAmount) !== total) return false
      if (round2(beforeAmount) !== round2(afterAmount) && closedOn(before, prior.date)) return false
    }
    if (JSON.stringify(before.payables ?? []) !== JSON.stringify(after.payables ?? [])) return false
  } else {
    const payable = (before.payables ?? []).find((item) => item.id === prev.payableId)
    if (!payable || JSON.stringify(before.movements) !== JSON.stringify(after.movements)) return false
    if ((before.payables ?? []).length !== (after.payables ?? []).length) return false
    for (let index = 0; index < (before.payables ?? []).length; index += 1) {
      const prior = before.payables![index]
      const item = after.payables![index]
      if (prior.id !== item.id) return false
      if (prior.id !== payable.id) {
        if (JSON.stringify(prior) !== JSON.stringify(item)) return false
        continue
      }
      const paid = round2(prior.payments.reduce((sum, payment) => sum + payment.amount, 0))
      if (total < paid || JSON.stringify(prior.payments) !== JSON.stringify(item.payments)) return false
      const { amount: _beforeAmount, ...beforeRest } = prior
      const { amount: afterAmount, ...afterRest } = item
      if (JSON.stringify(beforeRest) !== JSON.stringify(afterRest) || round2(afterAmount) !== total) return false
    }
  }
  const products = (before.products ?? []).map((item) => ({ ...item }))
  const moves = (before.stockMoves ?? []).map((item) => ({ ...item }))
  retouchPurchaseCost(products, moves, prev, next.lines)
  if (JSON.stringify(products) !== JSON.stringify(after.products ?? [])) return false
  if (JSON.stringify(moves) !== JSON.stringify(after.stockMoves ?? [])) return false
  return true
}

function purchaseLocked(item: Purchase) {
  return JSON.stringify({
    number: item.number,
    date: item.date,
    supplierId: item.supplierId ?? '',
    supplierName: item.supplierName,
    invoice: item.invoice,
    total: round2(item.total),
    terms: item.terms,
    method: item.method ?? '',
    stage: item.stage ?? '',
    receivedOn: item.receivedOn ?? '',
    payableId: item.payableId ?? '',
    lines: item.lines.map((line) => ({
      productId: line.productId ?? '',
      description: line.description,
      qty: line.qty,
      cost: round2(line.cost),
      use: line.use ?? '',
    })),
  })
}

function closeCore(close: CashClose) {
  return JSON.stringify({
    date: close.date,
    from: close.from ?? null,
    opening: round2(close.opening),
    cashIn: round2(close.cashIn),
    cashOut: round2(close.cashOut),
    deposited: round2(close.deposited ?? 0),
    expected: round2(close.expected),
    counted: round2(close.counted),
    difference: round2(close.difference),
    note: close.note ?? '',
    depositedAtClose: close.depositedAtClose ?? null,
    count: close.count ?? null,
    slips: (close.slips ?? []).map((slip) => ({
      kind: slip.kind,
      amount: round2(slip.amount),
      reason: slip.reason ?? '',
      reference: slip.reference ?? '',
      depositId: slip.depositId ?? '',
      accountName: slip.accountName ?? '',
    })),
  })
}

function priceStamp(sale: Sale) {
  return JSON.stringify(
    sale.lines.map((line) => ({
      productId: line.productId ?? '',
      name: line.name,
      qty: line.qty,
      price: round2(line.price),
      listPrice: line.listPrice ?? null,
      priceBy: line.priceBy ?? '',
      priceByName: line.priceByName ?? '',
    })),
  )
}

function groomStamp(sale: Sale) {
  return JSON.stringify(
    sale.lines.map((line) => ({
      code: line.employeeCode ?? '',
      id: line.employeeId ?? '',
      name: line.employeeName ?? '',
    })),
  )
}

function fileOfSlip(photo?: string) {
  if (!photo) return true
  return photo.startsWith('data:image/') || photo.startsWith('data:application/pdf;') || /^\/api\/media\/[0-9a-f]{32}\.(png|jpg|webp|gif|pdf)$/.test(photo)
}

/**
 * Comprueba lo que va a guardarse. Un corte nuevo tiene que cuadrar con su conteo y con la caja,
 * y un precio cambiado queda a nombre de quien está guardando. Los cortes y precios ya guardados no se reescriben.
 */
export function auditIncoming(
  user: Pick<User, 'id' | 'name'>,
  before: AppState,
  after: AppState,
  options: { canReplaceHistory?: boolean } = {},
): string | null {
  const replace = options.canReplaceHistory === true
  for (const prev of before.sales ?? []) {
    const next = (after.sales ?? []).find((item) => item.id === prev.id)
    if (!next) {
      if (!replace) return 'Una venta registrada no se puede borrar.'
      continue
    }
    if (priceStamp(prev) !== priceStamp(next)) return 'El precio de una venta ya registrada no se puede cambiar.'
    if (groomStamp(prev) !== groomStamp(next)) return 'El código del grooming de una venta ya registrada no se puede cambiar.'
  }
  for (const prev of before.cashCloses ?? []) {
    const next = (after.cashCloses ?? []).find((item) => item.id === prev.id)
    if (!next) {
      if (!replace) return 'Un corte cerrado no se puede borrar.'
      continue
    }
    if (closeCore(prev) !== closeCore(next)) return 'Un corte ya cerrado no se puede modificar.'
  }
  for (const prev of before.settlements ?? []) {
    const next = (after.settlements ?? []).find((item) => item.id === prev.id)
    if (!next) {
      if (!replace) return 'Un cuadre guardado no se puede borrar.'
      continue
    }
    if (stampSettlement(prev) !== stampSettlement(next)) return 'Un cuadre ya guardado no se puede modificar.'
  }
  if (!replace) {
    const kept = new Set((after.deposits ?? []).map((item) => item.id))
    if ((before.deposits ?? []).some((item) => item.settlementId && !kept.has(item.id))) return 'Una boleta de un cuadre guardado no se puede quitar.'
  }
  for (const prev of before.purchases ?? []) {
    const next = (after.purchases ?? []).find((item) => item.id === prev.id)
    if (!next) {
      if (!purchaseRemovalOk(before, after, prev)) return 'Una compra registrada no se puede borrar.'
      continue
    }
    if (prev.stage === 'borrador' || prev.stage === 'pedida') {
      if (next.number !== prev.number) return 'El número del pedido no se puede cambiar.'
      if (next.stage !== 'borrador' && next.stage !== 'pedida' && next.stage !== 'recibida') return 'Ese pedido ya no se puede corregir.'
      if (next.stage !== 'recibida' && (round2(next.total) !== 0 || (next.invoice ?? '').trim() !== '')) return 'El pedido no lleva precios ni factura.'
      continue
    }
    if (purchaseLocked(prev) !== purchaseLocked(next)) {
      if (purchasePriceOk(before, after, prev, next)) continue
      return prev.stage === 'recibida'
        ? 'La mercadería ya entró al inventario. Ese pedido ya no se puede corregir.'
        : 'Una compra con factura no se puede modificar.'
    }
  }

  const knownSales = new Set((before.sales ?? []).map((item) => item.id))
  const renamed = (after.users ?? []).find((item) => item.id === user.id)?.name
  for (const sale of after.sales ?? []) {
    if (knownSales.has(sale.id)) continue
    for (const line of sale.lines) {
      if (!line.productId) {
        if (line.listPrice !== undefined || line.priceBy || line.priceByName) return 'Un servicio no lleva modificación de precio de lista.'
        if (isGroomingCharge(line.name)) {
          const code = (line.employeeCode ?? '').trim()
          if (!code) return 'En un grooming escribe el código de quien lo hizo.'
          const worker = groomerByCode(after.users, code)
          if (!worker) return 'Ese código no es de un trabajador activo.'
          if ((line.employeeId && line.employeeId !== worker.id) || (line.employeeName && line.employeeName !== fullName(worker))) {
            return 'El código del grooming no coincide con el trabajador.'
          }
        } else if (line.employeeCode || line.employeeId || line.employeeName) {
          return 'Ese cargo no es un grooming y no lleva código.'
        }
        continue
      }
      if (line.employeeCode || line.employeeId || line.employeeName) return 'Un producto no lleva código de grooming.'
      const product = (before.products ?? []).find((item) => item.id === line.productId) ?? (after.products ?? []).find((item) => item.id === line.productId)
      if (!product) return 'Un producto de la venta ya no está en el catálogo.'
      const catalog = round2(product.price)
      const price = round2(line.price)
      if (!Number.isFinite(price) || price < 0) return 'El precio de una línea no es válido.'
      if (price !== catalog) {
        if (round2(line.listPrice ?? Number.NaN) !== catalog) return 'El precio de lista no coincide con el catálogo.'
        if (line.priceBy !== user.id || (line.priceByName !== user.name && line.priceByName !== renamed)) {
          return 'El cambio de precio tiene que quedar a nombre de quien cobra.'
        }
      } else if (line.listPrice !== undefined || line.priceBy || line.priceByName) {
        return 'Esa línea se cobró al precio de lista y no lleva modificación.'
      }
    }
  }

  const knownCloses = new Set((before.cashCloses ?? []).map((item) => item.id))
  for (const close of after.cashCloses ?? []) {
    if (knownCloses.has(close.id)) continue
    if (close.date > isoDate()) return 'No se puede cerrar un día que todavía no llega.'
    // Desde esta fecha el corte trae conteo y boletas. Uno anterior puede venir de un respaldo viejo.
    const detailed = close.date >= '2026-12-02'
    if (detailed && close.closedBy !== user.id) return 'El corte queda a nombre de quien lo cierra.'
    const without: AppState = {
      ...after,
      cashCloses: (after.cashCloses ?? []).filter((item) => item.id !== close.id),
      deposits: (after.deposits ?? []).filter((item) => item.closeId !== close.id),
    }
    const basis = closeWindow(without, close.date, close.opening)
    if (closedOn(without, close.date) && !basis.again) return 'Ese día ya tiene corte.'
    const summary = basis.summary
    if (basis.previous && round2(close.opening) !== summary.opening) return 'El fondo del corte no coincide con lo que quedó en el corte anterior.'
    if (round2(close.opening) !== summary.opening || round2(close.cashIn) !== summary.cashIn || round2(close.cashOut) !== summary.cashOut) {
      return 'El resumen de efectivo del corte no cuadra.'
    }
    if (round2(close.deposited ?? 0) !== summary.deposited || round2(close.expected) !== summary.expected) return 'El efectivo esperado del corte no cuadra.'
    if ((summary.from === close.date ? close.from && close.from !== close.date : close.from !== summary.from)) return 'Los días que cubre el corte no coinciden.'
    if (close.count) {
      if (typeof close.count.bills !== 'object' || typeof close.count.coins !== 'object') return 'El conteo de efectivo no es válido.'
      const bills = new Set(BILLS.map(String))
      const coins = new Set(COINS.map(String))
      const qtyOk = (part: Record<string, number>, allowed: Set<string>) => Object.entries(part).every(([key, qty]) => allowed.has(key) && Number.isInteger(qty) && qty >= 0)
      if (!qtyOk(close.count.bills, bills) || !qtyOk(close.count.coins, coins)) return 'El conteo de efectivo no es válido.'
      if (countTotals(close.count).total !== round2(close.counted)) return 'El efectivo contado no coincide con los billetes y monedas.'
    } else if (detailed) return 'El corte tiene que incluir el conteo de billetes y monedas.'
    if (round2(close.difference) !== round2(close.counted - summary.expected)) return 'La diferencia del corte no cuadra.'
    if (close.difference !== 0 && !close.note.trim()) return 'Hay diferencia: anota el motivo antes de cerrar.'
    const slips = close.slips ?? []
    const servicios = slips.filter((item) => item.kind === 'servicios')
    const ventas = slips.filter((item) => item.kind === 'ventas')
    if ((detailed || slips.length > 0) && (servicios.length !== 1 || ventas.length !== 1)) return 'El corte lleva una boleta de servicios y otra de ventas.'
    if (detailed || slips.length > 0) {
      const deposits = (after.deposits ?? []).filter((item) => item.closeId === close.id)
      const linked = new Set<string>()
      for (const slip of slips) {
        const label = slip.kind === 'servicios' ? 'servicios' : 'ventas'
        const amount = round2(slip.amount)
        if (amount < 0) return `El monto de la boleta de ${label} no es válido.`
        if (amount === 0) {
          if (!slip.reason?.trim()) return `Anota por qué no se depositó lo de ${label}.`
          continue
        }
        const deposit = deposits.find((item) => item.id === slip.depositId)
        if (!deposit || deposit.kind !== slip.kind || round2(deposit.amount) !== amount || deposit.reference !== slip.reference) {
          return `La boleta de ${label} no coincide con el depósito.`
        }
        if (!accountsFor(after.settings, slip.kind).some((item) => item.id === deposit.accountId)) return `La cuenta de la boleta de ${label} no es válida.`
        if (!fileOfSlip(deposit.photo)) return `La boleta de ${label} debe ser una foto o un PDF.`
        linked.add(deposit.id)
      }
      if (deposits.some((item) => !linked.has(item.id))) return 'Hay un depósito del corte que no corresponde a una boleta.'
      const depositedAtClose = round2(slips.reduce((sum, item) => sum + item.amount, 0))
      if (round2(close.depositedAtClose ?? Number.NaN) !== depositedAtClose) return 'Lo depositado en el corte no coincide con las boletas.'
      if (depositedAtClose > round2(close.counted)) return 'Las boletas suman más que el efectivo contado.'
    }
    for (const [method, amount] of Object.entries(summary.byMethod)) {
      if (round2(close.byMethod?.[method] ?? 0) !== round2(amount)) return 'El desglose por método de pago no cuadra.'
    }
    for (const method of Object.keys(close.byMethod ?? {})) {
      if (round2(summary.byMethod[method] ?? 0) !== round2(close.byMethod[method] ?? 0)) return 'El desglose por método de pago no cuadra.'
    }
  }
    const knownSettlements = new Set((before.settlements ?? []).map((item) => item.id))
  for (const item of after.settlements ?? []) {
    if (knownSettlements.has(item.id)) continue
    const problem = settlementProblem(user, after, item)
    if (problem) return problem
  }
  return null
}

export type DepositDay = {
  date: string
  /** Cobrado ese día, en todos los métodos. */
  sold: number
  /** Efectivo de ese día que corresponde depositar, antes de restar las boletas. */
  toDeposit: number
  deposited: number
  /** Lo que sigue sin depositar al terminar ese día. */
  accumulated: number
  /** Suma de las diferencias de los cierres de ese día. Vacío si todavía no hay cierre. */
  difference: number | null
}

/** La suma de los días. Cada cierre es de un solo día; aquí se junta lo que falta depositar. */
export function depositRollup(state: Pick<AppState, 'movements' | 'deposits' | 'cashCloses'> & Pick<Partial<AppState>, 'settlementOpenings' | 'settlements'>, today = isoDate()): { rows: DepositDay[]; sold: number; toDeposit: number } {
  // Si hay saldo inicial, el acumulado arranca ahí: lo anterior a esa fecha ya no cuenta.
  const base = state.settlementOpenings?.[0]
  const start = base?.date ?? ''
  const dates = new Set<string>()
  for (const item of state.movements) if (start <= item.date && item.date <= today) dates.add(item.date)
  for (const item of state.deposits ?? []) if (start <= item.date && item.date <= today) dates.add(item.date)
  for (const item of state.cashCloses ?? []) if (start <= item.date && item.date <= today) dates.add(item.date)
  let accumulated = base ? round2(base.servicios + base.ventas) : 0
  const rows = [...dates].sort().map((date) => {
    const summary = cashSummary(state.movements, date, 0, { deposits: state.deposits })
    const toDeposit = round2(summary.cashIn - summary.cashOut)
    accumulated = round2(accumulated + toDeposit - summary.deposited)
    const closes = (state.cashCloses ?? []).filter((item) => item.date === date)
    return {
      date,
      sold: summary.income,
      toDeposit,
      deposited: summary.deposited,
      accumulated,
      difference: closes.length ? round2(closes.reduce((sum, item) => sum + item.difference, 0)) : null,
    }
  })
  return { rows, sold: round2(rows.reduce((sum, row) => sum + row.sold, 0)), toDeposit: accumulated }
}

/** Efectivo que todavía no se ha depositado, sumando cada día por separado. */
export function cashOnHand(state: AppState, today = isoDate()) {
  return Math.max(0, depositRollup(state, today).toDeposit)
}

/** Cobrado desde el día siguiente al último depósito, para saber qué cubre el próximo. */
export function sinceDeposit(state: AppState, today = isoDate()) {
  const start = state.settlementOpenings?.[0]?.date ?? ''
  const last = [...(state.deposits ?? [])].filter((item) => item.date >= start).sort((a, b) => b.date.localeCompare(a.date))[0]
  const first = start || state.movements.reduce((min, item) => (item.date < min ? item.date : min), today)
  const from = last ? addDays(last.date, 1) : first
  const movements = state.movements.filter((item) => from <= item.date && item.date <= today)
  return { last, from, split: cashSplit(movements) }
}

export function recordDeposit(state: AppState, input: { date: string; amount: number; bank: string; reference: string; note: string; userId?: string }): Op<CashDeposit> {
  const amount = round2(input.amount)
  if (!Number.isFinite(amount) || amount <= 0) return fail('Escribe el monto depositado.')
  if (!input.date || input.date > isoDate()) return fail('Elige la fecha del depósito.')
  if (closedOn(state, input.date)) return fail('La caja de ese día ya se cerró. Registra el depósito con la fecha de hoy.')
  if (!input.reference.trim()) return fail('Anota el número de boleta para ubicar el depósito.')
  const hand = cashOnHand(state, input.date)
  if (amount > hand) {
    return fail(`En la gaveta hay ${money(hand)} en efectivo. La tarjeta y la transferencia ya están en el banco y no se depositan como efectivo.`)
  }
  const deposit: CashDeposit = {
    id: newId(),
    date: input.date,
    amount,
    bank: input.bank.trim(),
    reference: input.reference.trim(),
    note: input.note.trim(),
    userId: input.userId,
    at: new Date().toISOString(),
  }
  return { ok: true, value: deposit, patch: { deposits: [deposit, ...(state.deposits ?? [])] } }
}

export function removeDeposit(state: AppState, id: string): Op<null> {
  const deposit = (state.deposits ?? []).find((item) => item.id === id)
  if (!deposit) return fail('Ese depósito ya no existe.')
  if (deposit.settlementId) return fail('Ese depósito es de un cuadre guardado y no se puede quitar.')
  if (closedOn(state, deposit.date)) return fail('Ese depósito ya entró en un corte y no se puede quitar.')
  return { ok: true, value: null, patch: { deposits: (state.deposits ?? []).filter((item) => item.id !== id) } }
}

const stampSettlement = (item: DepositSettlement) =>
  JSON.stringify({
    number: item.number,
    from: item.from,
    to: item.to,
    days: item.days.map((day) => [day.date, round2(day.cash), round2(day.card), round2(day.transfer), round2(day.servicios ?? 0), round2(day.ventas ?? 0), round2(day.domicilios ?? 0), day.domiciliosQty ?? 0, round2(day.hospedaje ?? 0), day.hospedajeQty ?? 0, round2(day.expenses), round2(day.deposited), day.difference === null ? null : round2(day.difference)]),
    opening: item.opening ? [round2(item.opening.servicios), round2(item.opening.ventas)] : null,
    toDeposit: round2(item.toDeposit),
    deposited: round2(item.deposited),
    gap: round2(item.gap),
    depositIds: [...item.depositIds].sort(),
    note: item.note,
    by: item.by,
  })

export type PendingSettlement = {
  from: string
  to: string
  days: SettlementDay[]
  /** Días con cobros o gastos que todavía no tienen corte. */
  open: string[]
  /** Saldo inicial que entra en este cuadre (solo mientras no haya ninguno guardado). */
  opening: { servicios: number; ventas: number } | null
  /** Efectivo de esos días menos lo que ya salió en los cierres. */
  toDeposit: number
}

/** Primer día que el siguiente cuadre cubre: el que sigue al último cuadre, o al último depósito si todavía no hay ninguno. */
export function settlementStart(state: Pick<AppState, 'movements' | 'deposits' | 'settlements' | 'settlementOpenings'>, today = isoDate()) {
  const last = [...(state.settlements ?? [])].sort((a, b) => b.to.localeCompare(a.to))[0]
  if (last) return addDays(last.to, 1)
  const opening = (state.settlementOpenings ?? [])[0]
  if (opening) return opening.date
  const deposit = [...(state.deposits ?? [])].sort((a, b) => b.date.localeCompare(a.date))[0]
  if (deposit) return addDays(deposit.date, 1)
  return state.movements.reduce((min, item) => (item.date < min ? item.date : min), today)
}

/** Lo que falta cuadrar desde el último cuadre hasta `to`, día por día. Es lo que se guarda al hacer el cuadre. */
export function pendingSettlement(state: AppState, to = isoDate()): PendingSettlement {
  const from = settlementStart(state, to)
  const dates = new Set<string>()
  const own = (state.deposits ?? []).filter((item) => !item.settlementId)
  for (const item of state.movements) if (from <= item.date && item.date <= to) dates.add(item.date)
  for (const item of own) if (from <= item.date && item.date <= to) dates.add(item.date)
  const days: SettlementDay[] = [...dates].sort().map((date) => {
    const summary = cashSummary(state.movements, date, 0, { deposits: own })
    const rows = methodBreakdown(summary.movements)
    const collected = (method: string) => {
      const row = rows.find((item) => item.method === method)
      return row ? round2(row.servicios + row.ventas + row.otros) : 0
    }
    const closes = (state.cashCloses ?? []).filter((item) => item.date === date)
    const special = specialAmounts(state, date)
    return {
      date,
      cash: round2(summary.cashIn - summary.cashOut),
      card: collected('Tarjeta'),
      transfer: collected('Transferencia'),
      servicios: round2(rows.reduce((sum, row) => sum + row.servicios, 0)),
      ventas: round2(rows.reduce((sum, row) => sum + row.ventas, 0)),
      domicilios: special.domicilios.amount,
      domiciliosQty: special.domicilios.qty,
      hospedaje: special.hospedaje.amount,
      hospedajeQty: special.hospedaje.qty,
      expenses: round2(summary.cashOut),
      deposited: summary.deposited,
      difference: closes.length ? round2(closes.reduce((sum, item) => sum + item.difference, 0)) : null,
    }
  })
  const open = [...new Set(state.movements.filter((item) => from <= item.date && item.date <= to).map((item) => item.date))]
    .filter((date) => !(state.cashCloses ?? []).some((item) => (item.from ?? item.date) <= date && date <= item.date))
    .sort()
  const base = (state.settlementOpenings ?? [])[0]
  const opening = base && (state.settlements ?? []).length === 0 ? { servicios: round2(base.servicios), ventas: round2(base.ventas) } : null
  const carry = opening ? opening.servicios + opening.ventas : 0
  return { from, to, days, open, opening, toDeposit: round2(carry + days.reduce((sum, day) => sum + day.cash - day.deposited, 0)) }
}

export type PeriodRow = {
  /** Primer día del periodo: el día mismo, el lunes de la semana o el 1 del mes. */
  start: string
  days: number
  servicios: number
  ventas: number
  domicilios: number
  domiciliosQty: number
  hospedaje: number
  hospedajeQty: number
  /** Lo acumulado hasta el final de este periodo, con el saldo inicial. */
  accServicios: number
  accVentas: number
}

/** Junta los días de un cuadre por día, semana (lunes a domingo) o mes, con el acumulado corrido. */
export function periodTotals(days: SettlementDay[], opening: { servicios: number; ventas: number } | null, kind: 'day' | 'week' | 'month'): PeriodRow[] {
  const startOf = (date: string) => {
    if (kind === 'day') return date
    if (kind === 'month') return `${date.slice(0, 7)}-01`
    const weekday = new Date(`${date}T12:00:00`).getDay()
    return addDays(date, -((weekday + 6) % 7))
  }
  const rows: PeriodRow[] = []
  let accServicios = opening?.servicios ?? 0
  let accVentas = opening?.ventas ?? 0
  for (const day of [...days].sort((a, b) => a.date.localeCompare(b.date))) {
    const start = startOf(day.date)
    let row = rows[rows.length - 1]
    if (!row || row.start !== start) {
      row = { start, days: 0, servicios: 0, ventas: 0, domicilios: 0, domiciliosQty: 0, hospedaje: 0, hospedajeQty: 0, accServicios: 0, accVentas: 0 }
      rows.push(row)
    }
    row.days += 1
    row.servicios = round2(row.servicios + (day.servicios ?? 0))
    row.ventas = round2(row.ventas + (day.ventas ?? 0))
    row.domicilios = round2(row.domicilios + (day.domicilios ?? 0))
    row.domiciliosQty += day.domiciliosQty ?? 0
    row.hospedaje = round2(row.hospedaje + (day.hospedaje ?? 0))
    row.hospedajeQty += day.hospedajeQty ?? 0
    accServicios = round2(accServicios + (day.servicios ?? 0))
    accVentas = round2(accVentas + (day.ventas ?? 0))
    row.accServicios = accServicios
    row.accVentas = accVentas
  }
  return rows
}

export type SettlementSlip = { accountId: string; reference: string; amount: number; photo?: string }

/** Guarda el cuadre de los días pendientes y registra las boletas con las que se depositó. */
export function createSettlement(state: AppState, input: { to: string; slips: SettlementSlip[]; note: string; userId?: string }): Op<DepositSettlement> {
  if (!input.userId) return fail('Vuelve a entrar al panel.')
  if (!input.to || input.to > isoDate()) return fail('Elige hasta qué día cuadras.')
  const pending = pendingSettlement(state, input.to)
  if (pending.days.length === 0 && !pending.opening) return fail('No hay días pendientes de cuadrar hasta esa fecha.')
  if (pending.open.length) return fail(`Cierra primero el corte del ${pending.open[0]}. Un cuadre solo junta días ya cerrados.`)
  const slips = input.slips.map((item) => ({ ...item, amount: round2(item.amount), reference: item.reference.trim() })).filter((item) => item.amount > 0)
  const deposited = round2(slips.reduce((sum, item) => sum + item.amount, 0))
  if (slips.length === 0) return fail('Agrega la boleta con lo que se depositó.')
  for (const slip of slips) {
    const account = (state.settings.bankAccounts ?? []).find((item) => item.id === slip.accountId)
    if (!account) return fail('Elige la cuenta de la boleta.')
    if (!slip.reference) return fail('Anota el número de cada boleta.')
  }
  if (deposited > Math.max(0, pending.toDeposit)) {
    return fail(`Las boletas suman ${money(deposited)} y el cuadre pide ${money(Math.max(0, pending.toDeposit))}. No se deposita más de lo que hay.`)
  }
  const gap = round2(pending.toDeposit - deposited)
  const note = input.note.trim()
  if (gap !== 0 && !note) return fail(`Quedan ${money(gap)} sin depositar. Anota por qué para guardar el cuadre.`)
  const id = newId()
  const now = new Date().toISOString()
  const deposits: CashDeposit[] = slips.map((slip) => {
    const account = (state.settings.bankAccounts ?? []).find((item) => item.id === slip.accountId)!
    return {
      id: newId(),
      date: isoDate(),
      amount: slip.amount,
      bank: account.bank,
      reference: slip.reference,
      note: `Cuadre del ${pending.from} al ${pending.to}`,
      userId: input.userId,
      at: now,
      accountId: account.id,
      settlementId: id,
      ...(slip.photo ? { photo: slip.photo } : {}),
    }
  })
  const settlement: DepositSettlement = {
    id,
    number: (state.settlements ?? []).reduce((max, item) => Math.max(max, item.number), 0) + 1,
    from: pending.from,
    to: pending.to,
    days: pending.days,
    ...(pending.opening ? { opening: pending.opening } : {}),
    toDeposit: pending.toDeposit,
    deposited,
    gap,
    depositIds: deposits.map((item) => item.id),
    note,
    by: input.userId,
    at: now,
  }
  return {
    ok: true,
    value: settlement,
    patch: { settlements: [settlement, ...(state.settlements ?? [])], deposits: [...deposits, ...(state.deposits ?? [])] },
  }
}

/** Reglas del servidor para un cuadre nuevo: se recalcula con los movimientos y debe dar lo mismo. */
function settlementProblem(user: Pick<User, 'id'>, after: AppState, item: DepositSettlement): string | null {
  const without: AppState = {
    ...after,
    settlements: (after.settlements ?? []).filter((entry) => entry.id !== item.id),
    deposits: (after.deposits ?? []).filter((entry) => entry.settlementId !== item.id),
  }
  if (item.by !== user.id) return 'El cuadre queda a nombre de quien lo guarda.'
  if (!item.to || item.to > isoDate()) return 'No se puede cuadrar un día que todavía no llega.'
  if (!Array.isArray(item.days) || !Array.isArray(item.depositIds)) return 'El cuadre no es válido.'
  const basis = pendingSettlement(without, item.to)
  if (basis.open.length) return 'Un cuadre solo junta días con corte cerrado.'
  if (item.from !== basis.from) return 'El cuadre no empieza donde terminó el anterior.'
  if (round2(item.toDeposit) !== basis.toDeposit) return 'El total a depositar no coincide con los cobros de esos días.'
  const wanted = stampSettlement({ ...item, days: basis.days, toDeposit: basis.toDeposit, ...(basis.opening ? { opening: basis.opening } : { opening: undefined }) })
  if (stampSettlement(item) !== wanted) return 'El detalle por día del cuadre no coincide con la caja.'
  const linked = (after.deposits ?? []).filter((entry) => entry.settlementId === item.id)
  if (linked.length === 0 || linked.length !== item.depositIds.length || linked.some((entry) => !item.depositIds.includes(entry.id))) return 'Las boletas del cuadre no coinciden.'
  for (const deposit of linked) {
    if (!(round2(deposit.amount) > 0) || !deposit.reference?.trim()) return 'Cada boleta del cuadre lleva monto y número.'
    if (!(after.settings.bankAccounts ?? []).some((account) => account.id === deposit.accountId)) return 'La cuenta de una boleta del cuadre no es válida.'
  }
  const total = round2(linked.reduce((sum, entry) => sum + entry.amount, 0))
  if (total !== round2(item.deposited)) return 'Lo depositado no coincide con las boletas.'
  if (total > Math.max(0, basis.toDeposit)) return 'Las boletas suman más de lo que hay por depositar.'
  if (round2(item.gap) !== round2(basis.toDeposit - total)) return 'La diferencia del cuadre no coincide.'
  if (round2(item.gap) !== 0 && !String(item.note ?? '').trim()) return 'Un cuadre con diferencia lleva el motivo.'
  if (item.number !== (without.settlements ?? []).reduce((max, entry) => Math.max(max, entry.number), 0) + 1) return 'El número del cuadre no es el que sigue.'
  return null
}

/** Forma de pago de una compra de trabajador que se cobra en la siguiente planilla (legado). */
export const PAYROLL_DEDUCTION = 'Descuento en planilla'
/** Compra de empleado a crédito: baja inventario y queda por cobrar, sin planilla. */
export const EMPLOYEE_CREDIT = 'Crédito empleado'

export function fullName(user: Pick<User, 'name' | 'lastName'>) {
  return [user.name, user.lastName].filter(Boolean).join(' ')
}

/** Crédito pendiente del trabajador más compras viejas aún no descontadas en planilla. */
export function employeeOwed(state: Pick<AppState, 'sales' | 'payrolls'>, userId: string) {
  const credit = (state.sales ?? [])
    .filter((item) => item.employeeId === userId && item.method === EMPLOYEE_CREDIT && item.status === 'por cobrar')
    .reduce((sum, item) => sum + item.total, 0)
  const bought = (state.sales ?? [])
    .filter((item) => item.employeeId === userId && item.method === PAYROLL_DEDUCTION && item.status !== 'anulada')
    .reduce((sum, item) => sum + item.total, 0)
  const paid = (state.payrolls ?? []).flatMap((run) => run.lines).filter((line) => line.userId === userId).reduce((sum, line) => sum + (line.purchases ?? 0), 0)
  return round2(credit + Math.max(0, bought - paid))
}

export function recordEmployeePurchase(
  state: AppState,
  input: Omit<SaleInput, 'clientName' | 'phone' | 'invoiced'> & { employeeId: string; credit?: boolean },
): Op<Sale> {
  const worker = state.users.find((item) => item.id === input.employeeId && item.active)
  if (!worker) return fail('Elige al trabajador.')
  if (input.lines.some((line) => !line.productId)) return fail('Las compras de trabajadores son solo de productos de la tienda.')
  if (input.credit) {
    const draft = recordSale(state, {
      ...input,
      method: 'Efectivo',
      clientName: fullName(worker),
      phone: worker.phone ?? '',
      invoiced: false,
    })
    if (!draft.ok) return draft
    const sale: Sale = { ...draft.value, employeeId: worker.id, method: EMPLOYEE_CREDIT, status: 'por cobrar' }
    return {
      ok: true,
      value: sale,
      patch: {
        products: draft.patch.products,
        stockMoves: draft.patch.stockMoves,
        sales: [sale, ...(state.sales ?? [])],
      },
    }
  }
  const result = recordSale(state, { ...input, clientName: fullName(worker), phone: worker.phone ?? '', invoiced: false })
  if (!result.ok) return result
  const sale: Sale = { ...result.value, employeeId: worker.id }
  return {
    ok: true,
    value: sale,
    patch: {
      ...result.patch,
      sales: (result.patch.sales ?? []).map((item) => (item.id === sale.id ? sale : item)),
      movements: (result.patch.movements ?? []).map((item) =>
        item.saleId === sale.id ? { ...item, concept: `Compra de trabajador ${sale.number} · ${sale.clientName}` } : item,
      ),
    },
  }
}

/** Cobra una compra de empleado que estaba a crédito. */
export function settleEmployeeCredit(state: AppState, saleId: string, method: string, date = isoDate()): Op<Movement> {
  if (!method || method === 'Pedido' || method === EMPLOYEE_CREDIT || method === PAYROLL_DEDUCTION) return fail('Elige cómo pagó.')
  if (closedOn(state, date)) return fail('La caja de ese día ya se cerró.')
  const sale = (state.sales ?? []).find((item) => item.id === saleId)
  if (!sale || !sale.employeeId || sale.method !== EMPLOYEE_CREDIT || sale.status !== 'por cobrar') {
    return fail('Esa compra ya no está por cobrar.')
  }
  const movement: Movement = {
    id: newId(),
    type: 'ingreso',
    date,
    at: new Date().toISOString(),
    concept: `Cobro compra trabajador ${sale.number} · ${sale.clientName}`,
    amount: sale.total,
    method,
    notes: lineSummary(sale.lines),
    document: nextDocument(state, 'ingreso'),
    category: 'Cobro de crédito empleado',
    saleId: sale.id,
    invoiced: false,
  }
  return {
    ok: true,
    value: movement,
    patch: {
      movements: [movement, ...state.movements],
      sales: (state.sales ?? []).map((item) => (item.id === sale.id ? { ...item, status: 'pagada' as const, method } : item)),
    },
  }
}

/** Registro abierto de hoy: marcó entrada y todavía no la salida. */
export function openShift(records: Attendance[] | undefined, userId: string, date = isoDate()) {
  return (records ?? []).find((item) => item.userId === userId && item.date === date && !item.outAt)
}

export function clockIn(state: AppState, userId: string, now = new Date()): Op<Attendance> {
  if (!state.users.some((item) => item.id === userId && item.active)) return fail('Tu usuario no está activo.')
  const date = isoDate(now)
  if (openShift(state.attendance, userId, date)) return fail('Ya marcaste tu entrada. Marca la salida cuando termines.')
  const record: Attendance = { id: newId(), userId, date, inAt: now.toISOString() }
  return { ok: true, value: record, patch: { attendance: [record, ...(state.attendance ?? [])] } }
}

export function clockOut(state: AppState, userId: string, now = new Date()): Op<Attendance> {
  const open = openShift(state.attendance, userId, isoDate(now))
  if (!open) return fail('Primero marca tu entrada.')
  const record: Attendance = { ...open, outAt: now.toISOString() }
  return { ok: true, value: record, patch: { attendance: (state.attendance ?? []).map((item) => (item.id === open.id ? record : item)) } }
}

/** Corrección de un registro por quien lleva la planilla. */
export function saveAttendance(state: AppState, record: Attendance): Op<Attendance> {
  if (!state.users.some((item) => item.id === record.userId)) return fail('Elige al trabajador.')
  if (!record.date || Number.isNaN(Date.parse(record.inAt))) return fail('Escribe la hora de entrada.')
  if (record.outAt && Number.isNaN(Date.parse(record.outAt))) return fail('La hora de salida no es válida.')
  if (record.outAt && record.outAt <= record.inAt) return fail('La salida debe ser después de la entrada.')
  const next: Attendance = { ...record, outAt: record.outAt || undefined, note: record.note?.trim() || undefined }
  const list = state.attendance ?? []
  const exists = list.some((item) => item.id === next.id)
  return { ok: true, value: next, patch: { attendance: exists ? list.map((item) => (item.id === next.id ? next : item)) : [next, ...list] } }
}

/** Horas de una jornada ordinaria; lo que pase de aquí es tiempo extra. */
export const SHIFT_HOURS = 8

export function shiftHours(record: Attendance) {
  if (!record.outAt) return 0
  return round2(Math.max(0, new Date(record.outAt).getTime() - new Date(record.inAt).getTime()) / 3_600_000)
}

/** Horas transcurridas de un turno (usa `now` si todavía no hay salida). */
export function elapsedHours(record: Attendance, now = new Date()) {
  if (record.outAt) return shiftHours(record)
  return round2(Math.max(0, now.getTime() - new Date(record.inAt).getTime()) / 3_600_000)
}

/** Horas por encima de la jornada ordinaria (0 si aún no la supera). */
export function overtimeHours(hours: number) {
  return round2(Math.max(0, hours - SHIFT_HOURS))
}

/** Días con asistencia y horas trabajadas de un mes (AAAA-MM). `open` son días pasados que quedaron sin salida. */
export function attendanceOf(records: Attendance[] | undefined, userId: string, period: string, today = isoDate()) {
  const mine = (records ?? []).filter((item) => item.userId === userId && item.date.startsWith(period))
  return {
    days: new Set(mine.map((item) => item.date)).size,
    hours: round2(mine.reduce((sum, item) => sum + shiftHours(item), 0)),
    open: mine.filter((item) => !item.outAt && item.date < today).length,
    records: mine.sort((a, b) => b.inAt.localeCompare(a.inAt)),
  }
}

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const AUTH_AMOUNT_CAP = 1_000_000

export type ExpenseAuthDraft = {
  concept: string
  amount: number
  category: string
  area: ExpenseArea
  by?: string
}

export type ExpenseReport = {
  code: string
  amount: number
  concept: string
  notes?: string
  date: string
  method: string
  by?: string
}

/** Deja el código en mayúsculas y sin espacios para compararlo. */
export function normalizeExpenseCode(value: string) {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, '')
}

export function makeExpenseCode(taken: Iterable<string>, random: () => number = Math.random) {
  const used = new Set([...taken].map((item) => normalizeExpenseCode(item)))
  for (let attempt = 0; attempt < 40; attempt += 1) {
    let code = ''
    for (let index = 0; index < 4; index += 1) code += CODE_CHARS[Math.floor(random() * CODE_CHARS.length)] ?? 'A'
    if (!used.has(code)) return code
  }
  return `A${Date.now().toString(36).toUpperCase().slice(-3)}`
}

export function findExpenseAuth(state: AppState, code: string) {
  const key = normalizeExpenseCode(code)
  if (!key) return undefined
  return (state.expenseAuths ?? []).find((item) => item.code === key)
}

function validCalendarDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [year, month, day] = value.split('-').map(Number)
  const parsed = new Date(year, month - 1, day)
  return parsed.getFullYear() === year && parsed.getMonth() === month - 1 && parsed.getDate() === day
}

function notesWithCode(code: string, notes: string) {
  const clean = notes.trim().slice(0, 240)
  if (clean.toUpperCase().includes(code)) return clean
  return clean ? `Código ${code}. ${clean}` : `Código ${code}`
}

function expenseReportError(state: AppState, auth: ExpenseAuth, input: { amount: number; concept: unknown; date: unknown; method: unknown }) {
  if (auth.status === 'anulado') return 'Esa autorización se anuló.'
  if (auth.status === 'usado') return 'Ese código ya se usó.'
  const concept = typeof input.concept === 'string' ? input.concept.trim() : ''
  if (!concept) return 'Escribe qué se compró.'
  if (concept.length > 160) return 'El concepto es demasiado largo.'
  if (!Number.isFinite(input.amount) || input.amount <= 0) return 'El monto tiene que ser mayor a cero.'
  if (round2(input.amount) > round2(auth.amount)) return `El monto no puede pasar de ${money(auth.amount)}, que es lo autorizado.`
  const date = typeof input.date === 'string' ? input.date : ''
  if (!validCalendarDate(date)) return 'La fecha no es válida.'
  if (date > isoDate()) return 'La fecha no puede ser futura.'
  const method = typeof input.method === 'string' ? input.method : ''
  if (!(EXPENSE_METHODS as readonly string[]).includes(method)) return 'Elige el medio de pago.'
  if (closedOn(state, date)) return 'La caja de ese día ya se cerró.'
  return pettyShort(state.movements, method, round2(input.amount))
}

function movementFromReport(state: AppState, auth: ExpenseAuth, proposed: Movement): Movement {
  const amount = round2(proposed.amount)
  let document = proposed.document?.trim() || nextDocument(state, 'egreso')
  if (state.movements.some((item) => item.id !== proposed.id && item.document === document)) document = nextDocument(state, 'egreso')
  return {
    id: proposed.id,
    type: 'egreso',
    date: proposed.date,
    concept: proposed.concept.trim(),
    amount,
    method: proposed.method,
    notes: notesWithCode(auth.code, proposed.notes ?? ''),
    document,
    category: auth.category,
    area: auth.area,
    expenseAuthId: auth.id,
  }
}

function cleanIssued(item: ExpenseAuth, taken: Set<string>): ExpenseAuth | null {
  const code = normalizeExpenseCode(typeof item.code === 'string' ? item.code : '')
  const concept = typeof item.concept === 'string' ? item.concept.trim() : ''
  const amount = round2(item.amount)
  if (!item.id || code.length < 4 || code.length > 8) return null
  if (!concept || concept.length > 160) return null
  if (!Number.isFinite(amount) || amount <= 0 || amount > AUTH_AMOUNT_CAP) return null
  if (!(EXPENSE_CATEGORIES as readonly string[]).includes(item.category)) return null
  if (!EXPENSE_AREAS.some((area) => area.id === item.area)) return null
  if (item.status !== 'pendiente') return null
  if (taken.has(code)) return null
  return {
    id: item.id,
    code,
    concept,
    amount,
    category: item.category,
    area: item.area,
    createdBy: typeof item.createdBy === 'string' ? item.createdBy : undefined,
    createdAt: typeof item.createdAt === 'string' && item.createdAt.length > 0 && item.createdAt.length <= 40 ? item.createdAt : new Date().toISOString(),
    status: 'pendiente',
  }
}

/** Monica autoriza un gasto y recibe un código para dárselo a quien lo va a comprar. */
export function issueExpenseAuth(state: AppState, input: ExpenseAuthDraft, random: () => number = Math.random): Op<ExpenseAuth> {
  const concept = input.concept.trim()
  if (!concept) return fail('Escribe para qué es el gasto.')
  if (concept.length > 160) return fail('El concepto es demasiado largo.')
  const amount = round2(input.amount)
  if (!Number.isFinite(amount) || amount <= 0) return fail('El monto autorizado tiene que ser mayor a cero.')
  if (amount > AUTH_AMOUNT_CAP) return fail('El monto autorizado es demasiado alto.')
  if (!(EXPENSE_CATEGORIES as readonly string[]).includes(input.category)) return fail('Elige la categoría.')
  if (!EXPENSE_AREAS.some((area) => area.id === input.area)) return fail('Elige el rubro.')
  const next: ExpenseAuth = {
    id: newId(),
    code: makeExpenseCode((state.expenseAuths ?? []).map((item) => item.code), random),
    concept,
    amount,
    category: input.category,
    area: input.area,
    createdBy: input.by,
    createdAt: new Date().toISOString(),
    status: 'pendiente',
  }
  return { ok: true, value: next, patch: { expenseAuths: [next, ...(state.expenseAuths ?? [])] } }
}

export function cancelExpenseAuth(state: AppState, id: string): Op<ExpenseAuth> {
  const current = (state.expenseAuths ?? []).find((item) => item.id === id)
  if (!current) return fail('No encontramos esa autorización.')
  if (current.status === 'usado') return fail('Ese código ya se usó y no se puede anular.')
  if (current.status === 'anulado') return fail('Esa autorización ya está anulada.')
  const next: ExpenseAuth = { ...current, status: 'anulado' }
  return { ok: true, value: next, patch: { expenseAuths: (state.expenseAuths ?? []).map((item) => (item.id === id ? next : item)) } }
}

/** Quien tiene el código reporta el gasto real. No hace falta el permiso de Gastos: el código es la autorización. */
export function reportExpenseAuth(state: AppState, input: ExpenseReport): Op<{ auth: ExpenseAuth; movement: Movement }> {
  const key = normalizeExpenseCode(input.code)
  if (!key) return fail('Escribe el código que te dieron.')
  const auth = findExpenseAuth(state, key)
  if (!auth) return fail('Ese código no está. Confírmalo con quien autorizó el gasto.')
  const problem = expenseReportError(state, auth, input)
  if (problem) return fail(problem)
  const movement = movementFromReport(state, auth, {
    id: newId(),
    type: 'egreso',
    date: input.date,
    concept: input.concept,
    amount: input.amount,
    method: input.method,
    notes: input.notes ?? '',
    document: nextDocument(state, 'egreso'),
  })
  const next: ExpenseAuth = {
    ...auth,
    status: 'usado',
    movementId: movement.id,
    usedBy: input.by,
    usedAt: new Date().toISOString(),
    reportedAmount: movement.amount,
  }
  return {
    ok: true,
    value: { auth: next, movement },
    patch: {
      movements: [movement, ...state.movements],
      expenseAuths: (state.expenseAuths ?? []).map((item) => (item.id === auth.id ? next : item)),
    },
  }
}

function dropUnauthorizedExpenses(guarded: Movement[], current: Movement[], keepId?: string) {
  const known = new Set(current.map((item) => item.id))
  return guarded.filter((item) => known.has(item.id) || item.id === keepId || item.type !== 'egreso')
}

function settleManaged(current: AppState, guarded: Movement[], incomingAuths: ExpenseAuth[] | undefined, userId?: string) {
  const before = current.expenseAuths ?? []
  if (!incomingAuths) return { movements: guarded, expenseAuths: before }
  const prior = new Map(before.map((item) => [item.id, item]))
  const taken = new Set(before.map((item) => item.code))
  const movements = [...guarded]
  const result: ExpenseAuth[] = []
  const seen = new Set<string>()
  const known = new Set(current.movements.map((item) => item.id))

  for (const item of incomingAuths) {
    if (!item || typeof item.id !== 'string' || seen.has(item.id)) continue
    seen.add(item.id)
    const prev = prior.get(item.id)
    if (!prev) {
      const clean = cleanIssued(item, taken)
      if (!clean) continue
      taken.add(clean.code)
      result.push(clean)
      continue
    }
    if (prev.status !== 'pendiente') {
      result.push(prev)
      continue
    }
    if (item.status === 'anulado') {
      result.push({ ...prev, status: 'anulado' })
      continue
    }
    if (item.status === 'usado') {
      const proposed = movements.find((move) => move.expenseAuthId === prev.id && move.type === 'egreso')
      if (!proposed?.id || expenseReportError(current, prev, proposed)) {
        if (proposed?.id && !known.has(proposed.id)) {
          const index = movements.findIndex((move) => move.id === proposed.id)
          if (index >= 0) movements.splice(index, 1)
        }
        result.push(prev)
        continue
      }
      const clean = movementFromReport(current, prev, proposed)
      const index = movements.findIndex((move) => move.id === clean.id)
      if (index >= 0) movements[index] = clean
      else movements.unshift(clean)
      result.push({
        ...prev,
        status: 'usado',
        movementId: clean.id,
        usedBy: userId,
        usedAt: new Date().toISOString(),
        reportedAmount: clean.amount,
      })
      continue
    }
    result.push(prev)
  }
  for (const prev of before) if (!seen.has(prev.id)) result.push(prev)
  const accepted = new Set(result.flatMap((item) => (item.movementId ? [item.movementId] : [])))
  return {
    movements: movements.filter((item) => known.has(item.id) || !item.expenseAuthId || accepted.has(item.id)),
    expenseAuths: result,
  }
}

/**
 * Quien lleva gastos puede crear y anular códigos. Los demás solo pueden reportar un gasto
 * si el código sigue pendiente y el monto no pasa del tope. Cualquier otro egreso se descarta.
 */
export function settleExpenseAuths(input: {
  canManage: boolean
  /** Puede registrar gastos diarios desde el corte aunque no maneje gastos. */
  canDaily?: boolean
  userId?: string
  current: AppState
  guardedMovements: Movement[]
  incomingMovements: Movement[]
  incomingAuths: ExpenseAuth[] | undefined
}) {
  if (input.canManage) return settleManaged(input.current, input.guardedMovements, input.incomingAuths, input.userId)
  const before = input.current.expenseAuths ?? []
  const daily = input.canDaily ? acceptDailyExpenses(input.current, input.incomingMovements) : []
  const dailyIds = new Set(daily.map((item) => item.id))
  const stripped = [...daily, ...dropUnauthorizedExpenses(input.guardedMovements, input.current.movements).filter((item) => !dailyIds.has(item.id))]
  if (!input.incomingAuths) return { movements: stripped, expenseAuths: before }
  const prior = new Map(before.map((item) => [item.id, item]))
  const flips = input.incomingAuths.filter((item) => prior.get(item.id)?.status === 'pendiente' && item.status === 'usado')
  if (flips.length !== 1) return { movements: stripped, expenseAuths: before }
  const auth = prior.get(flips[0].id)!
  const known = new Set(input.current.movements.map((item) => item.id))
  const fresh = input.incomingMovements.filter((item) => item && !known.has(item.id) && item.expenseAuthId === auth.id && item.type === 'egreso')
  if (fresh.length !== 1 || !fresh[0].id || expenseReportError(input.current, auth, fresh[0])) return { movements: stripped, expenseAuths: before }
  const clean = movementFromReport(input.current, auth, fresh[0])
  const next: ExpenseAuth = {
    ...auth,
    status: 'usado',
    movementId: clean.id,
    usedBy: input.userId,
    usedAt: new Date().toISOString(),
    reportedAmount: clean.amount,
  }
  return {
    movements: [clean, ...stripped.filter((item) => item.id !== clean.id)],
    expenseAuths: before.map((item) => (item.id === auth.id ? next : item)),
  }
}
