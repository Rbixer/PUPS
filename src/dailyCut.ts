import { canonicalMethod, cashSummary, isBankRefill, methodBreakdown, PETTY_CASH, round2 } from './ops'
import type { AppState, CashClose, Movement, SpecialKind } from './types'

export type DailyCutExpense = { concept: string; amount: number; method: string; cash: boolean }

/** Las cifras de la planilla «Tipo de cuadre» de un día, sacadas de lo que ya registró la plataforma. */
export type DailyCut = {
  date: string
  servicios: number
  ventas: number
  domicilios: number
  hospedaje: number
  efectivo: number
  tarjetasTransferencias: number
  totalVentas: number
  /** Gastos pagados en efectivo: los únicos que salen de la gaveta. */
  gastos: number
  /** Gastos pagados con tarjeta, transferencia o caja chica. Se muestran aparte y no restan. */
  gastosAparte: number
  /** Efectivo cobrado que no es venta ni servicio (aportes, préstamos). Suma a lo que hay en la gaveta. */
  otrosEfectivo: number
  totalEfectivo: number
  liquido: number
  expenses: DailyCutExpense[]
  close?: CashClose
  /** Cuántos cobros del día no se pudieron clasificar como venta, servicio, domicilio ni hospedaje. */
  otros: number
}

const HOSPEDAJE = /hospedaje|hotel|guarder[ií]a/i
const DOMICILIO = /domicilio/i

type DailyCutSource = Pick<AppState, 'movements' | 'appointments' | 'cashCloses'> & Partial<Pick<AppState, 'sales'>>

/** Domicilio u hospedaje: la casilla del cobro manda; si falta, se busca en el nombre del servicio. */
export function specialOf(item: Movement, state: Pick<AppState, 'appointments'> & Partial<Pick<AppState, 'sales'>>): SpecialKind | null {
  if (item.special === 'domicilio' || item.special === 'hospedaje') return item.special
  const service = item.folio != null ? state.appointments.find((entry) => entry.folio === item.folio) : undefined
  const sale = item.saleId ? (state.sales ?? []).find((entry) => entry.id === item.saleId) : undefined
  if (service?.special) return service.special
  if (sale?.special) return sale.special
  const text = [item.concept, item.category ?? '', service?.service ?? '', ...(sale?.lines.map((line) => (line.productId ? '' : line.name)) ?? [])].join(' ')
  if (HOSPEDAJE.test(text)) return 'hospedaje'
  if (DOMICILIO.test(text)) return 'domicilio'
  return null
}

/** Domicilios y hospedaje de un día: monto y cantidad, ya sin devoluciones. */
export function specialAmounts(state: DailyCutSource, date: string) {
  const out = { domicilios: { amount: 0, qty: 0 }, hospedaje: { amount: 0, qty: 0 } }
  const summary = cashSummary(state.movements, date, 0, { from: date })
  const byId = new Map(state.movements.map((item) => [item.id, item]))
  const bump = (item: Movement, amount: number, qty: number) => {
    const special = specialOf(item, state)
    const bucket = special === 'domicilio' ? out.domicilios : special === 'hospedaje' ? out.hospedaje : null
    if (!bucket) return
    bucket.amount = round2(bucket.amount + amount)
    bucket.qty += qty
  }
  for (const item of summary.movements) {
    if (canonicalMethod(item.method) === 'Pedido') continue
    if (item.type === 'ingreso') {
      bump(item, item.amount, 1)
      continue
    }
    const original = item.reverses ? byId.get(item.reverses) : undefined
    if (original && original.type === 'ingreso') bump(original, -item.amount, original.date === date ? -1 : 0)
  }
  return out
}

const isRefund = (item: Movement) => item.type === 'egreso' && Boolean(item.reverses)

export function dailyCutFigures(state: DailyCutSource, date: string): DailyCut {
  const summary = cashSummary(state.movements, date, 0, { from: date })
  const rows = methodBreakdown(summary.movements)
  const cash = rows.find((item) => item.method === 'Efectivo')
  const sold = (row: { ventas: number; servicios: number }) => round2(row.ventas + row.servicios)
  const efectivo = cash ? sold(cash) : 0
  const tarjetasTransferencias = round2(rows.filter((item) => item.method !== 'Efectivo').reduce((sum, item) => sum + sold(item), 0))
  const gastos = cash?.egresos ?? 0
  const otrosEfectivo = cash?.otros ?? 0
  const count = { servicios: 0, ventas: 0, domicilios: 0, hospedaje: 0, otros: 0 }
  const byId = new Map(state.movements.map((item) => [item.id, item]))
  const bump = (item: Movement, step: 1 | -1) => {
    const special = specialOf(item, state)
    if (special === 'domicilio') count.domicilios += step
    else if (special === 'hospedaje') count.hospedaje += step
    else if (item.saleId) count.ventas += step
    else if (item.folio != null || !item.category || item.category === 'Servicio') count.servicios += step
    else count.otros += step
  }
  for (const item of summary.movements) {
    if (canonicalMethod(item.method) === 'Pedido') continue
    if (item.type === 'ingreso') {
      bump(item, 1)
      continue
    }
    const original = item.reverses ? byId.get(item.reverses) : undefined
    if (original && original.type === 'ingreso' && original.date === date) bump(original, -1)
  }
  const expenses: DailyCutExpense[] = summary.movements
    .filter((item) => item.type === 'egreso' && !isRefund(item) && !isBankRefill(item) && canonicalMethod(item.method) !== 'Pedido')
    .map((item) => {
      const method = item.method === PETTY_CASH ? PETTY_CASH : canonicalMethod(item.method)
      return { concept: item.concept || item.category || 'Gasto', amount: item.amount, method, cash: method === 'Efectivo' }
    })
  const gastosAparte = round2(expenses.filter((item) => !item.cash).reduce((sum, item) => sum + item.amount, 0))
  const close = [...(state.cashCloses ?? [])]
    .filter((item) => (item.from ?? item.date) <= date && date <= item.date)
    .sort((a, b) => (b.closedAt || '').localeCompare(a.closedAt || ''))[0]
  return {
    date,
    ...count,
    efectivo,
    tarjetasTransferencias,
    totalVentas: round2(efectivo + tarjetasTransferencias),
    gastos,
    gastosAparte,
    otrosEfectivo,
    totalEfectivo: round2(efectivo + otrosEfectivo),
    liquido: round2(efectivo + otrosEfectivo - gastos),
    expenses,
    close,
  }
}
