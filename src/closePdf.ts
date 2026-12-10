import { longDate } from './format'
import { canonicalMethod, dailyCash, isBankRefill, round2 } from './ops'
import type { BankAccount, CashClose, CashCount, Movement } from './types'

export type FormRow = { label: string; qty: number; amount: number }
export type ExpenseRow = { concept: string; amount: number }
export type AccountRow = { name: string; number: string }

/** Una hoja del corte, con la forma del cierre diario. */
export type CloseFormDay = {
  number: string
  date: string
  when: string
  register: string
  responsable: string
  entrega: string
  recibe: string
  pending: boolean
  documents: FormRow[]
  payments: FormRow[]
  float: number
  bills: FormRow[]
  coins: FormRow[]
  expenses: ExpenseRow[]
  expenseTotal: number
  ventaTotal: number
  nonCash: number
  productos: number
  entregar: number
  /** Dos cuentas: servicios y ventas. El número sale de las cuentas activas del corte. */
  accounts: AccountRow[]
}

const FORM_BILLS = [100, 50, 20, 10, 5, 1]
const FORM_COINS = [1, 0.5, 0.25, 0.1, 0.05, 0.01]

const moneyLabel = (value: number) => `Q ${value.toFixed(2)}`

function payKind(method: string) {
  const key = canonicalMethod(method).toLocaleLowerCase('es')
  if (key.includes('cheque')) return 'cheque' as const
  if (key === 'tarjeta') return 'tarjeta' as const
  if (key === 'transferencia' || key.includes('deposito') || key.includes('depósito')) return 'transferencia' as const
  return null
}

function saleKind(item: Movement) {
  if (item.saleId) return 'ventas' as const
  if (item.folio != null || !item.category || item.category === 'Servicio') return 'servicios' as const
  return null
}

function isRefund(item: Movement) {
  return item.type === 'egreso' && Boolean(item.reverses && item.saleId)
}

function denomRows(values: number[], part: Record<string, number> | undefined): FormRow[] {
  return values.map((value) => {
    const qty = Math.floor(part?.[String(value)] || 0)
    return { label: moneyLabel(value), qty, amount: round2(qty * value) }
  })
}

function blank(): { qty: number; amount: number } {
  return { qty: 0, amount: 0 }
}

/** Las dos cuentas donde depositan: una de servicios y otra de ventas. */
export function twoDepositAccounts(accounts: BankAccount[]): AccountRow[] {
  const active = accounts.filter((item) => item.active)
  const pick = (use: BankAccount['use'], skip?: BankAccount) => active.find((item) => item !== skip && item.use === use)
  const first = pick('servicios') ?? pick('ambas') ?? active[0]
  const second = pick('ventas', first) ?? active.find((item) => item !== first && item.use === 'ambas') ?? active.find((item) => item !== first)
  const row = (item: BankAccount | undefined, index: number): AccountRow => ({
    name: item ? [item.name, item.bank].filter(Boolean).join(' · ') : `Cuenta ${index}`,
    number: item?.number ?? '',
  })
  return [row(first, 1), row(second, 2)]
}

/** Arma una hoja por día. El total a entregar es la venta del día menos cheques, tarjetas, depósitos y transferencias. */
export function closeDaySheets(
  close: Pick<CashClose, 'date' | 'from' | 'opening' | 'count'> & { closedLabel?: string },
  movements: Movement[],
  meta: { number?: number; responsable?: string; recibe?: string; accounts?: BankAccount[] } = {},
): CloseFormDay[] {
  const from = close.from ?? close.date
  const days = dailyCash(movements, [], from, close.date, close.opening)
  const closed = close.closedLabel != null
  const accounts = twoDepositAccounts(meta.accounts ?? [])
  const sheets: CloseFormDay[] = []
  for (const day of days) {
    const last = day.date === close.date
    const active = day.movements.length > 0 || day.cashIn > 0 || day.cashOut > 0
    if (!last && !active) continue
    const facturas = blank()
    const comprobantes = blank()
    const cheques = blank()
    const tarjetas = blank()
    const transferencias = blank()
    const expenses: ExpenseRow[] = []
    let productos = 0
    let venta = 0
    for (const item of day.movements) {
      const method = canonicalMethod(item.method)
      if (isBankRefill(item)) continue
      if (method === 'Pedido' || item.method === 'Caja chica') {
        if (item.type === 'egreso' && item.method === 'Caja chica') expenses.push({ concept: item.concept || 'Caja chica', amount: item.amount })
        continue
      }
      if (item.type === 'egreso' && !isRefund(item)) {
        expenses.push({ concept: item.concept || item.category || 'Gasto', amount: item.amount })
        continue
      }
      const kind = saleKind(item)
      if (!kind || (item.type !== 'ingreso' && !isRefund(item))) continue
      const signed = round2((isRefund(item) ? -1 : 1) * item.amount)
      venta = round2(venta + signed)
      if (kind === 'ventas') productos = round2(productos + signed)
      const doc = item.invoiced ? facturas : comprobantes
      if (!isRefund(item)) doc.qty += 1
      doc.amount = round2(doc.amount + signed)
      const pay = payKind(method)
      const bucket = pay === 'cheque' ? cheques : pay === 'tarjeta' ? tarjetas : pay === 'transferencia' ? transferencias : null
      if (bucket) {
        if (!isRefund(item)) bucket.qty += 1
        bucket.amount = round2(bucket.amount + signed)
      }
    }
    const nonCash = round2(cheques.amount + tarjetas.amount + transferencias.amount)
    const count: CashCount | undefined = last ? close.count : undefined
    const who = meta.responsable?.trim() || ''
    sheets.push({
      number: String(meta.number ?? sheets.length + 1).padStart(2, '0'),
      date: day.date,
      when: longDate(day.date),
      register: '01',
      responsable: who,
      entrega: who,
      recibe: meta.recibe?.trim() || 'Monica Martinez',
      pending: !closed,
      documents: [
        { label: 'FACTURAS', ...facturas },
        { label: 'COMPROBANTES Y OTROS', ...comprobantes },
      ],
      payments: [
        { label: 'CHEQUES', ...cheques },
        { label: 'TARJETAS', ...tarjetas },
        { label: 'TRANSFERENCIAS / DEPÓSITOS', ...transferencias },
      ],
      float: day.opening,
      bills: denomRows(FORM_BILLS, count?.bills),
      coins: denomRows(FORM_COINS, count?.coins),
      expenses,
      expenseTotal: round2(expenses.reduce((sum, item) => sum + item.amount, 0)),
      ventaTotal: venta,
      nonCash,
      productos,
      entregar: round2(venta - nonCash),
      accounts,
    })
  }
  return sheets
}
