import { describe, expect, it } from 'vitest'
import { closeDaySheets } from '../src/closePdf'
import * as ops from '../src/ops'
import type { Op } from '../src/ops'
import { createSeed } from '../src/seed'
import type { AppState, BankAccount, Movement } from '../src/types'

function apply<T>(state: AppState, result: Op<T>) {
  if (!result.ok) throw new Error(result.error)
  return { state: { ...state, ...result.patch } as AppState, value: result.value }
}

const DAY = '2026-01-05'
const NEXT = '2026-01-06'
const photo = 'data:image/jpeg;base64,/9j/4AAQSkZJRg=='

const cash = (date: string, amount: number, extra: Partial<Movement> = {}): Movement => ({
  id: `m-${Math.random().toString(36).slice(2)}`,
  type: 'ingreso',
  date,
  concept: 'Cobro',
  amount,
  method: 'Efectivo',
  notes: '',
  document: '',
  ...extra,
})

const accounts: BankAccount[] = [
  { id: 'cta-s', name: 'Servicios', bank: 'Banco Industrial', number: '111', use: 'servicios', active: true },
  { id: 'cta-v', name: 'Ventas', bank: 'Banrural', number: '222', use: 'ventas', active: true },
  { id: 'cta-x', name: 'Vieja', bank: 'BAM', number: '333', use: 'ambas', active: false },
]

const quiet = (): AppState => {
  const seed = createSeed()
  return { ...seed, movements: [], cashCloses: [], deposits: [], settings: { ...seed.settings, cashFloat: 200, bankAccounts: accounts } }
}

const withSales = (): AppState => ({
  ...quiet(),
  movements: [
    cash(DAY, 600, { folio: 1 }),
    cash(DAY, 300, { saleId: 's1' }),
    cash(DAY, 150, { folio: 2, method: 'Tarjeta' }),
    cash(DAY, 80, { saleId: 's2', method: 'Transferencia' }),
  ],
})

const slips = (over: Partial<ops.SlipInput>[] = []): ops.SlipInput[] => [
  { kind: 'servicios', accountId: 'cta-s', reference: 'S-1', amount: 600, photo, ...over[0] },
  { kind: 'ventas', accountId: 'cta-v', reference: 'V-1', amount: 300, ...over[1] },
]

describe('conteo de efectivo', () => {
  it('suma billetes y monedas por separado', () => {
    const totals = ops.countTotals({ bills: { '100': 3, '50': 1, '20': 2 }, coins: { '1': 5, '0.25': 3 } })
    expect(totals).toEqual({ bills: 390, coins: 5.75, total: 395.75 })
  })

  it('el monto es la cantidad por el valor, también en monedas de 10 y 5 centavos y en el billete de 200', () => {
    const cents = (value: number) => Math.round(value * 100)
    expect(cents(ops.lineAmount(200, 2))).toBe(40000)
    expect(cents(ops.lineAmount(20, 3))).toBe(6000)
    expect(cents(ops.lineAmount(0.5, 3))).toBe(150)
    expect(cents(ops.lineAmount(0.25, 1))).toBe(25)
    expect(cents(ops.lineAmount(0.1, 4))).toBe(40)
    expect(cents(ops.lineAmount(0.05, 1))).toBe(5)
    const totals = ops.countTotals({
      bills: { '200': 2, '20': 3 },
      coins: { '0.5': 3, '0.25': 1, '0.1': 4, '0.05': 1 },
    })
    expect(cents(totals.bills)).toBe(46000)
    expect(cents(totals.coins)).toBe(220)
    expect(cents(totals.total)).toBe(46220)
    const [sheet] = closeDaySheets(
      { date: '2026-12-11', from: '2026-12-11', opening: 0, count: { bills: { '200': 2 }, coins: { '0.1': 4, '0.05': 1 } } },
      [],
    )
    expect(sheet.bills.map((row) => row.label)).toEqual(['Q 200.00', 'Q 100.00', 'Q 50.00', 'Q 20.00', 'Q 10.00', 'Q 5.00', 'Q 1.00'])
    expect(sheet.bills.find((row) => row.label === 'Q 200.00')).toMatchObject({ qty: 2, amount: 400 })
    expect(sheet.coins.map((row) => row.label)).toEqual(['Q 1.00', 'Q 0.50', 'Q 0.25', 'Q 0.10', 'Q 0.05'])
    expect(cents(sheet.coins.find((row) => row.label === 'Q 0.10')?.amount ?? 0)).toBe(40)
    expect(cents(sheet.coins.find((row) => row.label === 'Q 0.05')?.amount ?? 0)).toBe(5)
    expect(sheet.coins.some((row) => row.label === 'Q 0.01')).toBe(false)
  })

  it('el total del conteo es el efectivo contado del corte', () => {
    const state = withSales()
    const closed = apply(state, ops.closeCash(state, { date: DAY, opening: 200, counted: 0, note: 'Faltan 50', count: { bills: { '100': 10, '50': 1 }, coins: {} } }))
    expect(closed.value).toMatchObject({ counted: 1050, expected: 900, difference: 150, opening: 0, count: { bills: { '100': 10, '50': 1 } } })
  })

  it('rechaza denominaciones que no existen', () => {
    const state = withSales()
    expect(ops.closeCash(state, { date: DAY, opening: 200, counted: 0, note: 'x', count: { bills: { '75': 1 }, coins: {} } }).ok).toBe(false)
  })
})

describe('boletas del corte', () => {
  const count = { bills: { '100': 10, '50': 1 }, coins: {} }

  it('registra una boleta de servicios y otra de ventas en cuentas distintas y deja el resto en caja', () => {
    const state = withSales()
    const done = apply(state, ops.closeCash(state, { date: DAY, opening: 200, counted: 0, note: 'Faltan 50', count: { bills: { '100': 10, '50': 1 }, coins: {} }, slips: slips([{ amount: 600 }, { amount: 300 }]) }))
    expect(done.value.depositedAtClose).toBe(900)
    expect(done.value.slips).toMatchObject([
      { kind: 'servicios', accountName: 'Servicios', reference: 'S-1', amount: 600 },
      { kind: 'ventas', accountName: 'Ventas', reference: 'V-1', amount: 300 },
    ])
    const forClose = done.state.deposits!.filter((item) => item.closeId === done.value.id)
    const servicios = forClose.find((item) => item.kind === 'servicios')
    const ventas = forClose.find((item) => item.kind === 'ventas')
    expect(servicios).toMatchObject({ bank: 'Banco Industrial', accountId: 'cta-s', amount: 600, photo })
    expect(ventas).toMatchObject({ bank: 'Banrural', accountId: 'cta-v', amount: 300 })
    expect(ops.cashOnHand(done.state, DAY)).toBe(0)
    const next = ops.cashPeriod(done.state, NEXT)
    expect(next.opening).toBe(150)
  })

  it('el siguiente corte arranca con lo que quedó después de depositar', () => {
    let state = withSales()
    state = apply(state, ops.closeCash(state, { date: DAY, opening: 200, counted: 0, note: 'Sobra en la gaveta', count: { bills: { '100': 11 }, coins: {} }, slips: slips([{ amount: 600 }, { amount: 300 }]) })).state
    state = { ...state, movements: [...state.movements, cash(NEXT, 40, { folio: 3 })] }
    const second = apply(state, ops.closeCash(state, { date: NEXT, opening: 0, counted: 0, note: 'Faltan', count: { bills: { '100': 1, '50': 1 }, coins: {} }, slips: slips([{ amount: 0, reason: 'Poca venta' }, { amount: 0, reason: 'Poca venta' }]) }))
    expect(second.value).toMatchObject({ opening: 0, expected: 40, counted: 150, difference: 110 })
  })

  it('pide las dos boletas, con cuenta y número, o el motivo si no se deposita', () => {
    const state = withSales()
    const close = (list: ops.SlipInput[]) => ops.closeCash(state, { date: DAY, opening: 200, counted: 0, note: 'x', count, slips: list })
    expect(close([slips()[0]]).ok).toBe(false)
    expect(close(slips([{ accountId: '' }])).ok).toBe(false)
    expect(close(slips([{ accountId: 'cta-v' }])).ok).toBe(false)
    expect(close(slips([{ accountId: 'cta-x' }])).ok).toBe(false)
    expect(close(slips([{ reference: ' ' }])).ok).toBe(false)
    expect(close(slips([{ amount: 0 }])).ok).toBe(false)
    expect(close(slips([{ amount: 0, reason: 'Se depositó el lunes' }])).ok).toBe(true)
    expect(close(slips([{ photo: 'https://externo.test/x.jpg' }])).ok).toBe(false)
    expect(close(slips([{ photo: 'data:application/pdf;base64,JVBERi0xLjQ=' }])).ok).toBe(true)
  })

  it('no permite depositar más de lo contado', () => {
    const state = withSales()
    const result = ops.closeCash(state, { date: DAY, opening: 200, counted: 0, note: 'x', count: { bills: { '100': 5 }, coins: {} }, slips: slips() })
    expect(result.ok).toBe(false)
  })

  it('sigue cerrando sin boletas cuando el corte viene del formato anterior', () => {
    const state = withSales()
    const done = apply(state, ops.closeCash(state, { date: DAY, opening: 200, counted: 1100, note: 'Sobra el fondo' }))
    expect(done.value.slips).toBeUndefined()
    expect(ops.cashPeriod(done.state, NEXT).opening).toBe(1100)
  })

  it('solo ofrece las cuentas activas del tipo', () => {
    expect(ops.accountsFor(quiet().settings, 'servicios').map((item) => item.id)).toEqual(['cta-s'])
    expect(ops.accountsFor({ bankAccounts: [...accounts.slice(0, 2), { ...accounts[2], active: true }] }, 'ventas').map((item) => item.id)).toEqual(['cta-v', 'cta-x'])
  })
})

describe('reporte por método de pago', () => {
  it('muestra tarjeta y transferencia además del efectivo', () => {
    const rows = ops.methodBreakdown([
      ...withSales().movements,
      cash(DAY, 25, { type: 'egreso', category: 'Otros gastos' }),
      cash(DAY, 45, { saleId: 's1', type: 'egreso', reverses: 'x' }),
    ])
    expect(rows.map((row) => row.method)).toEqual(['Efectivo', 'Tarjeta', 'Transferencia'])
    expect(rows[0]).toMatchObject({ servicios: 600, ventas: 255, egresos: 25, neto: 830 })
    expect(rows[1]).toMatchObject({ servicios: 150, neto: 150 })
    expect(rows[2]).toMatchObject({ ventas: 80, neto: 80 })
  })

  it('las boletas no piden el efectivo que ya salió en gastos o depósitos', () => {
    const full = ops.depositSuggestion({ opening: 200, expected: 1100 }, { servicios: 600, ventas: 300 })
    expect(full).toEqual({ servicios: 600, ventas: 300, withheld: 0 })
    const spent = ops.depositSuggestion({ opening: 0, expected: 475 }, { servicios: 450, ventas: 225 })
    expect(spent).toEqual({ servicios: 250, ventas: 225, withheld: 200 })
    expect(spent.servicios + spent.ventas).toBe(475)
    const short = ops.depositSuggestion({ opening: 50, expected: 40 }, { servicios: 100, ventas: 80 })
    expect(short).toEqual({ servicios: 0, ventas: 0, withheld: 180 })
  })

  it('el efectivo de cada tipo no incluye tarjeta ni transferencia', () => {
    const split = ops.cashSplit(withSales().movements, 'Efectivo')
    expect(split.sinFactura).toEqual({ ventas: 300, servicios: 600 })
  })

  it('la tarjeta y la transferencia no entran a la gaveta ni se pueden depositar como efectivo', () => {
    const state: AppState = {
      ...quiet(),
      movements: [
        cash(DAY, 100, { folio: 1 }),
        cash(DAY, 590, { folio: 2, method: 'Tarjeta' }),
        cash(DAY, 300, { folio: 3, method: 'Transferencia' }),
        cash(DAY, 40, { folio: 4, method: 'tarjeta' }),
      ],
    }
    const summary = ops.cashSummary(state.movements, DAY, 570)
    expect(summary.cashIn).toBe(100)
    expect(summary.expected).toBe(670)
    expect(summary.byMethod.Tarjeta).toBe(630)
    expect(summary.byMethod.Transferencia).toBe(300)
    expect(ops.cashOnHand(state, DAY)).toBe(100)
    const refilled: AppState = {
      ...state,
      movements: [
        ...state.movements,
        cash(DAY, 300, { type: 'egreso', method: 'Transferencia', category: ops.PETTY_REFILL, concept: 'Reposición de caja chica' }),
      ],
    }
    const wire = ops.methodBreakdown(refilled.movements).find((row) => row.method === 'Transferencia')
    expect(wire).toMatchObject({ servicios: 300, egresos: 0, neto: 300 })
    expect(ops.cashSummary(refilled.movements, DAY, 570).byMethod.Transferencia).toBe(300)
    expect(ops.cashSummary(refilled.movements, DAY, 570).expected).toBe(670)
    expect(ops.pettyBalance(refilled.movements)).toBe(300)
    const over = ops.recordDeposit(state, { date: DAY, amount: 101, bank: 'BI', reference: '9', note: '' })
    expect(over.ok).toBe(false)
    if (!over.ok) expect(over.error).toMatch(/efectivo/)
  })
})

describe('venta con precio modificado y NIT', () => {
  const seed = (): AppState => ({ ...createSeed(), movements: [], sales: [], cashCloses: [] })

  it('anota quién cambió el precio y el de lista', () => {
    const state = seed()
    const user = state.users[0]
    const sold = apply(
      state,
      ops.recordSale(state, {
        clientName: 'Ana',
        phone: '',
        userId: user.id,
        lines: [
          { productId: 'collar', name: 'Collar', qty: 2, price: 40 },
          { productId: 'peine', name: 'Peine', qty: 1, price: 38 },
        ],
        discount: 0,
        method: 'Efectivo',
      }),
    )
    const [collar, peine] = sold.value.lines
    expect(collar).toMatchObject({ price: 40, listPrice: 45, priceBy: user.id, priceByName: user.name })
    expect(peine.listPrice).toBeUndefined()
    expect(sold.state.movements[0].notes).toContain(`Precio modificado por ${user.name}: Collar`)
  })

  it('cierra un día anterior aunque ya exista un corte posterior', () => {
    let state = withSales()
    state = apply(state, ops.closeCash(state, { date: DAY, opening: 200, counted: 900, note: '' })).state
    const early = apply(state, ops.closeCash(state, { date: '2026-01-04', opening: 0, counted: 0, note: '' }))
    expect(early.value).toMatchObject({ date: '2026-01-04', expected: 0, opening: 0 })
    expect(early.state.cashCloses?.find((item) => item.date === DAY)?.expected).toBe(900)
  })

  it('el servidor rechaza un conteo que no cuadra y un precio firmado por otra persona', () => {
    const state = withSales()
    const user = state.users[0]
    const closed = apply(
      state,
      ops.closeCash(state, {
        date: DAY,
        opening: 200,
        counted: 0,
        note: 'Faltan 50',
        userId: user.id,
        count: { bills: { '100': 10, '50': 1 }, coins: {} },
        slips: slips(),
      }),
    )
    expect(ops.auditIncoming(user, state, closed.state)).toBeNull()
    const tampered = {
      ...closed.state,
      cashCloses: closed.state.cashCloses!.map((item) => (item.id === closed.value.id ? { ...item, counted: 1 } : item)),
    }
    expect(ops.auditIncoming(user, state, tampered)).toContain('no coincide')
    const early = { ...closed.value, id: 'corte-antes', date: '2026-01-04', opening: 0, cashIn: 0, cashOut: 0, deposited: 0, expected: 0, counted: 0, difference: 0, byMethod: {}, note: '', count: undefined, slips: undefined, depositedAtClose: undefined }
    expect(ops.auditIncoming(user, closed.state, { ...closed.state, cashCloses: [early, ...closed.state.cashCloses!] })).toBeNull()

    const sold = apply(
      state,
      ops.recordSale(state, {
        clientName: 'Ana',
        phone: '',
        userId: user.id,
        lines: [{ productId: 'collar', name: 'Collar', qty: 1, price: 40 }],
        discount: 0,
        method: 'Efectivo',
      }),
    )
    expect(ops.auditIncoming(user, state, sold.state)).toBeNull()
    const fake = {
      ...sold.state,
      sales: sold.state.sales!.map((item) =>
        item.id === sold.value.id ? { ...item, lines: [{ ...item.lines[0], priceBy: 'otra-persona', priceByName: 'Otra persona' }] } : item,
      ),
    }
    expect(ops.auditIncoming(user, state, fake)).toContain('quien cobra')
    expect(ops.auditIncoming(user, sold.state, fake)).toContain('no se puede cambiar')
  })

  it('el NIT queda en CF por defecto y se normaliza cuando se escribe', () => {
    const state = seed()
    const sale = (nit?: string) => apply(state, ops.recordSale(state, { clientName: '', phone: '', lines: [{ name: 'Cargo', qty: 1, price: 100 }], discount: 0, method: 'Efectivo', nit })).value.nit
    expect(sale()).toBe('CF')
    expect(sale('  ')).toBe('CF')
    expect(sale('c/f')).toBe('CF')
    expect(sale('1234567-8')).toBe('1234567-8')
    expect(sale('123 456 7k')).toBe('1234567-K')
    expect(ops.cleanNit('9')).toBe('9')
  })
})
