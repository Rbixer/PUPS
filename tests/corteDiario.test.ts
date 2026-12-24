import { describe, expect, it } from 'vitest'
import { dailyCutFigures } from '../src/dailyCut'
import { dailyCutPdf, settlementPdf } from '../src/constanciaPdf'
import { openCashDays } from '../src/alerts'
import { isoDate } from '../src/format'
import * as ops from '../src/ops'
import type { Op } from '../src/ops'
import { createSeed } from '../src/seed'
import type { AppState, BankAccount, Movement } from '../src/types'

function apply<T>(state: AppState, result: Op<T>) {
  if (!result.ok) throw new Error(result.error)
  return { state: { ...state, ...result.patch } as AppState, value: result.value }
}

let seq = 0
const entry = (date: string, amount: number, extra: Partial<Movement> = {}): Movement => ({
  id: `m-${(seq += 1)}`,
  type: 'ingreso',
  date,
  concept: 'Cobro',
  amount,
  method: 'Efectivo',
  notes: '',
  document: '',
  ...extra,
})

const accounts: BankAccount[] = [{ id: 'cta', name: 'Caja', bank: 'Industrial', number: '111', use: 'ambas', active: true }]

const quiet = (): AppState => {
  const seed = createSeed()
  return { ...seed, appointments: [], sales: [], movements: [], cashCloses: [], deposits: [], settlements: [], dailyExpenses: [], settings: { ...seed.settings, bankAccounts: accounts } }
}

const DAY = '2026-12-22'

/** El cuadre de la foto: 6 servicios, 3 ventas, 1 domicilio, Q765 en efectivo, Q845 en tarjeta y transferencia, Q200 de gastos. */
function photoDay(): AppState {
  const movements: Movement[] = [
    entry(DAY, 100, { folio: 1 }),
    entry(DAY, 100, { folio: 2 }),
    entry(DAY, 100, { folio: 3 }),
    entry(DAY, 300, { folio: 4, method: 'Tarjeta' }),
    entry(DAY, 200, { folio: 5, method: 'Tarjeta' }),
    entry(DAY, 145, { folio: 6, method: 'Transferencia' }),
    entry(DAY, 150, { saleId: 'v1' }),
    entry(DAY, 100, { saleId: 'v2', method: 'Tarjeta' }),
    entry(DAY, 100, { saleId: 'v3', method: 'Transferencia' }),
    entry(DAY, 315, { folio: 7, special: 'domicilio' }),
    entry(DAY, 200, { type: 'egreso', concept: 'Almuerzo', category: 'Otros gastos' }),
    entry(DAY, 30, { type: 'egreso', concept: 'Pago con tarjeta', category: 'Otros gastos', method: 'Tarjeta' }),
  ]
  return { ...quiet(), movements }
}

describe('corte diario', () => {
  it('arma la planilla «Tipo de cuadre» con lo que ya registró la plataforma', () => {
    const cut = dailyCutFigures(photoDay(), DAY)
    expect(cut).toMatchObject({
      date: DAY,
      servicios: 6,
      ventas: 3,
      domicilios: 1,
      hospedaje: 0,
      efectivo: 765,
      tarjetasTransferencias: 845,
      totalVentas: 1610,
      gastos: 200,
      gastosAparte: 30,
      totalEfectivo: 765,
      liquido: 565,
    })
    expect(cut.expenses.map((item) => [item.concept, item.cash])).toEqual([['Almuerzo', true], ['Pago con tarjeta', false]])
  })

  it('el líquido coincide con el efectivo esperado del corte', () => {
    const state = photoDay()
    expect(dailyCutFigures(state, DAY).liquido).toBe(ops.closeWindow(state, DAY).summary.expected)
  })

  it('cuenta domicilio y hospedaje por la casilla o por el nombre del servicio', () => {
    const state: AppState = {
      ...quiet(),
      appointments: [{ ...createSeed().appointments[0], folio: 9, service: 'Hospedaje Perro Pequeño' }],
      movements: [entry(DAY, 80, { folio: 9 }), entry(DAY, 50, { concept: 'Domicilio zona 10', category: 'Servicio' }), entry(DAY, 60, { folio: 10, special: 'hospedaje' })],
    }
    expect(dailyCutFigures(state, DAY)).toMatchObject({ hospedaje: 2, domicilios: 1, servicios: 0, ventas: 0 })
  })

  it('una venta anulada el mismo día no cuenta como venta', () => {
    const sale = entry(DAY, 100, { saleId: 's1' })
    const refund = entry(DAY, 100, { type: 'egreso', saleId: 's1', reverses: sale.id, concept: 'Devolución' })
    const cut = dailyCutFigures({ ...quiet(), movements: [sale, refund, entry(DAY, 40, { saleId: 's2' })] }, DAY)
    expect(cut).toMatchObject({ ventas: 1, efectivo: 40, gastos: 0, liquido: 40 })
  })

  it('un aporte en efectivo suma a la gaveta pero no a las ventas', () => {
    const cut = dailyCutFigures({ ...quiet(), movements: [entry(DAY, 100, { folio: 1 }), entry(DAY, 500, { category: 'Aporte de capital' })] }, DAY)
    expect(cut).toMatchObject({ servicios: 1, otros: 1, efectivo: 100, otrosEfectivo: 500, totalVentas: 100, liquido: 600 })
  })
})

describe('gastos fijos diarios', () => {
  const base = () => apply(quiet(), ops.saveDailyExpense(quiet(), { id: 'almuerzo', name: 'Almuerzo del personal', category: 'Otros gastos', amount: 50, method: 'Efectivo', active: true })).state

  it('se registra en un toque y baja el efectivo del día', () => {
    const today = isoDate()
    let state = base()
    state = { ...state, movements: [entry(today, 300, { folio: 1 })] }
    const paid = apply(state, ops.payDailyExpense(state, { dailyId: 'almuerzo' }))
    expect(paid.value).toMatchObject({ type: 'egreso', amount: 50, method: 'Efectivo', dailyId: 'almuerzo', date: today })
    expect(ops.closeWindow(paid.state, today).summary.expected).toBe(250)
  })

  it('no se repite el mismo día, no pasa del tope y no entra en un día cerrado', () => {
    const today = isoDate()
    let state = base()
    state = apply(state, ops.payDailyExpense(state, { dailyId: 'almuerzo', amount: 40 })).state
    expect(ops.payDailyExpense(state, { dailyId: 'almuerzo' }).ok).toBe(false)
    expect(ops.payDailyExpense(base(), { dailyId: 'almuerzo', amount: 60 }).ok).toBe(false)
    expect(ops.payDailyExpense(base(), { dailyId: 'almuerzo', date: '2999-01-01' }).ok).toBe(false)
    const closed = { ...base(), cashCloses: [{ id: 'c', date: today, opening: 0, cashIn: 0, cashOut: 0, expected: 0, counted: 0, difference: 0, byMethod: {}, closedAt: '', note: '' }] }
    expect(ops.payDailyExpense(closed, { dailyId: 'almuerzo' }).ok).toBe(false)
  })

  it('una plantilla pide nombre, monto y medio de pago válidos', () => {
    expect(ops.saveDailyExpense(quiet(), { id: '', name: ' ', category: 'x', amount: 5, method: 'Efectivo', active: true }).ok).toBe(false)
    expect(ops.saveDailyExpense(quiet(), { id: '', name: 'Agua', category: 'x', amount: 0, method: 'Efectivo', active: true }).ok).toBe(false)
    expect(ops.saveDailyExpense(quiet(), { id: '', name: 'Agua', category: 'x', amount: 5, method: 'Pedido', active: true }).ok).toBe(false)
  })

  it('el servidor deja pasar un gasto diario de quien solo tiene corte y lo reescribe con la plantilla', () => {
    const state = base()
    const forged = entry(isoDate(), 10, { type: 'egreso', dailyId: 'almuerzo', concept: 'Otra cosa', category: 'Alquiler' })
    const result = ops.settleExpenseAuths({ canManage: false, canDaily: true, current: state, guardedMovements: state.movements, incomingMovements: [forged], incomingAuths: undefined })
    expect(result.movements).toHaveLength(1)
    expect(result.movements[0]).toMatchObject({ id: forged.id, amount: 10, concept: 'Almuerzo del personal · gasto diario', category: 'Otros gastos', dailyId: 'almuerzo' })
    const over = entry(isoDate(), 500, { type: 'egreso', dailyId: 'almuerzo' })
    expect(ops.settleExpenseAuths({ canManage: false, canDaily: true, current: state, guardedMovements: state.movements, incomingMovements: [over], incomingAuths: undefined }).movements).toHaveLength(0)
    const loose = entry(isoDate(), 5, { type: 'egreso', concept: 'Sin plantilla' })
    expect(ops.settleExpenseAuths({ canManage: false, canDaily: true, current: state, guardedMovements: state.movements, incomingMovements: [loose], incomingAuths: undefined }).movements).toHaveLength(0)
    expect(ops.settleExpenseAuths({ canManage: false, canDaily: false, current: state, guardedMovements: state.movements, incomingMovements: [forged], incomingAuths: undefined }).movements).toHaveLength(0)
  })
})

describe('cuadre de depósito', () => {
  const DAYS = ['2026-01-05', '2026-01-06', '2026-01-07']
  const user = { id: 'u1', name: 'Isabella' }

  /** Tres días cerrados sin depositar: el efectivo queda acumulado para el cuadre. */
  function closedDays(count = 3): AppState {
    let state: AppState = {
      ...quiet(),
      movements: DAYS.slice(0, count).flatMap((day, index) => [
        entry(day, 100 * (index + 1), { folio: index + 1 }),
        entry(day, 50, { folio: 10 + index, method: 'Tarjeta' }),
        ...(index === 1 ? [entry(day, 20, { type: 'egreso', concept: 'Almuerzo', category: 'Otros gastos' })] : []),
      ]),
    }
    for (const day of DAYS.slice(0, count)) {
      const expected = ops.closeWindow(state, day).summary.expected
      state = apply(
        state,
        ops.closeCash(state, {
          date: day,
          opening: 0,
          counted: expected,
          note: '',
          userId: user.id,
          slips: [
            { kind: 'servicios', accountId: '', reference: '', amount: 0, reason: 'Se deposita con el cuadre' },
            { kind: 'ventas', accountId: '', reference: '', amount: 0, reason: 'Se deposita con el cuadre' },
          ],
        }),
      ).state
    }
    return state
  }
  const slip = (amount: number) => [{ accountId: 'cta', reference: 'B-1', amount }]

  it('junta los días cerrados y muestra el total a depositar', () => {
    const pending = ops.pendingSettlement(closedDays(), '2026-01-07')
    expect(pending.from).toBe('2026-01-05')
    expect(pending.open).toEqual([])
    expect(pending.days.map((day) => [day.date, day.cash, day.card, day.expenses, day.difference])).toEqual([
      ['2026-01-05', 100, 50, 0, 0],
      ['2026-01-06', 180, 50, 20, 0],
      ['2026-01-07', 300, 50, 0, 0],
    ])
    expect(pending.toDeposit).toBe(580)
  })

  it('guarda el cuadre, registra la boleta y deja los días como cubiertos', () => {
    const state = closedDays()
    const saved = apply(state, ops.createSettlement(state, { to: '2026-01-07', slips: slip(580), note: '', userId: user.id }))
    expect(saved.value).toMatchObject({ number: 1, from: '2026-01-05', to: '2026-01-07', toDeposit: 580, deposited: 580, gap: 0 })
    const deposit = saved.state.deposits![0]
    expect(deposit).toMatchObject({ amount: 580, settlementId: saved.value.id, accountId: 'cta' })
    expect(saved.value.depositIds).toEqual([deposit.id])
    expect(ops.cashOnHand(saved.state, isoDate())).toBe(0)
    const next = ops.pendingSettlement(saved.state, '2026-01-09')
    expect(next.from).toBe('2026-01-08')
    expect(next.days).toEqual([])
    expect(ops.createSettlement(saved.state, { to: '2026-01-07', slips: slip(10), note: 'x', userId: user.id }).ok).toBe(false)
    expect(ops.removeDeposit(saved.state, deposit.id).ok).toBe(false)
    expect(ops.auditIncoming(user, state, saved.state)).toBeNull()
  })

  it('no deja depositar de más ni guardar una diferencia sin motivo', () => {
    const state = closedDays()
    expect(ops.createSettlement(state, { to: '2026-01-07', slips: slip(600), note: 'x', userId: user.id }).ok).toBe(false)
    expect(ops.createSettlement(state, { to: '2026-01-07', slips: slip(500), note: '', userId: user.id }).ok).toBe(false)
    const partial = apply(state, ops.createSettlement(state, { to: '2026-01-07', slips: slip(500), note: 'Quedan en caja', userId: user.id }))
    expect(partial.value.gap).toBe(80)
    expect(ops.createSettlement(state, { to: '2026-01-07', slips: [{ accountId: 'nada', reference: 'B', amount: 580 }], note: '', userId: user.id }).ok).toBe(false)
    expect(ops.createSettlement(state, { to: '2026-01-07', slips: [{ accountId: 'cta', reference: ' ', amount: 580 }], note: '', userId: user.id }).ok).toBe(false)
  })

  it('un día sin corte bloquea el cuadre', () => {
    const state: AppState = { ...closedDays(2), movements: [...closedDays(2).movements, entry('2026-01-07', 300, { folio: 99 })] }
    const result = ops.createSettlement(state, { to: '2026-01-07', slips: slip(100), note: 'x', userId: user.id })
    expect(result.ok).toBe(false)
    expect(ops.pendingSettlement(state, '2026-01-06').open).toEqual([])
  })

  it('el servidor revisa el cuadre: cifras, boleta, dueño y orden', () => {
    const state = closedDays()
    const saved = apply(state, ops.createSettlement(state, { to: '2026-01-07', slips: slip(580), note: '', userId: user.id }))
    expect(ops.auditIncoming({ id: 'otro', name: 'Otro' }, state, saved.state)).toMatch(/a nombre/)
    const inflated = { ...saved.state, settlements: [{ ...saved.value, toDeposit: 999, gap: 419 }] }
    expect(ops.auditIncoming(user, state, inflated)).toMatch(/total a depositar/)
    const noDeposit = { ...saved.state, deposits: [] }
    expect(ops.auditIncoming(user, state, noDeposit)).toMatch(/boletas/)
    const days = { ...saved.state, settlements: [{ ...saved.value, days: saved.value.days.map((day, index) => (index === 0 ? { ...day, cash: 1 } : day)) }] }
    expect(ops.auditIncoming(user, state, days)).toMatch(/detalle/)
    const jump = { ...saved.state, settlements: [{ ...saved.value, number: 5 }] }
    expect(ops.auditIncoming(user, state, jump)).toMatch(/número/)
  })

  it('un cuadre guardado no se modifica ni se borra, salvo con permiso de respaldo', () => {
    const state = closedDays()
    const saved = apply(state, ops.createSettlement(state, { to: '2026-01-07', slips: slip(580), note: '', userId: user.id })).state
    expect(ops.auditIncoming(user, saved, { ...saved, settlements: [] })).toMatch(/no se puede borrar/)
    expect(ops.auditIncoming(user, saved, { ...saved, settlements: [{ ...saved.settlements![0], note: 'cambio' }] })).toMatch(/no se puede modificar/)
    expect(ops.auditIncoming(user, saved, { ...saved, deposits: [] })).toMatch(/boleta/)
    expect(ops.auditIncoming(user, saved, { ...saved, settlements: [], deposits: [] }, { canReplaceHistory: true })).toBeNull()
  })

  it('el cuadre siguiente arranca donde terminó el anterior y no cuenta dos veces', () => {
    let state = closedDays()
    state = apply(state, ops.createSettlement(state, { to: '2026-01-06', slips: slip(280), note: '', userId: user.id })).state
    const second = ops.pendingSettlement(state, '2026-01-07')
    expect(second.from).toBe('2026-01-07')
    expect(second.days.map((day) => day.date)).toEqual(['2026-01-07'])
    expect(second.toDeposit).toBe(300)
  })
})

describe('PDF del corte diario y del cuadre', () => {
  const hex = (value: string) => [...value].map((char) => char.charCodeAt(0).toString(16).padStart(2, '0')).join('')
  const text = (bytes: Uint8Array) => new TextDecoder('latin1').decode(bytes)

  it('el corte diario sale en una página con las cifras y las firmas', () => {
    const file = text(dailyCutPdf({ cut: dailyCutFigures(photoDay(), DAY), number: '05', responsable: 'Isabella' }))
    expect(file.startsWith('%PDF-1.4')).toBe(true)
    expect(file).toContain('/Count 1')
    for (const label of ['Corte diario', 'TIPO DE CUADRE', 'TOTAL VENTAS', 'TOTAL A LIQUIDO A DEPOSITAR', 'RECIBE', 'Q 1,610.00', 'Q 565.00']) expect(file).toContain(hex(label))
  })

  it('el cuadre guardado sale con sus días y boletas', () => {
    const days = [{ date: '2026-01-05', cash: 100, card: 50, transfer: 0, expenses: 0, deposited: 0, difference: 0 }]
    const file = text(settlementPdf({ settlement: { id: 'c', number: 2, from: '2026-01-05', to: '2026-01-05', days, toDeposit: 100, deposited: 100, gap: 0, depositIds: ['d'], note: '', by: 'u', at: '' }, deposits: [{ reference: 'B-9', bank: 'Industrial', amount: 100 }] }))
    expect(file).toContain('/Count 1')
    expect(file).toContain(hex('Cuadre de dep'))
    expect(file).toContain(hex('Boleta B-9'))
  })
})

describe('saldo inicial del cuadre', () => {
  it('arranca en la fecha indicada, ignora lo anterior y suma el saldo una sola vez', () => {
    const old: Movement = { id: 'o', type: 'ingreso', date: '2026-12-20', concept: 'Cobro', amount: 900, method: 'Efectivo', notes: '', document: '', folio: 1 }
    const state: AppState = { ...createSeed(), movements: [old], cashCloses: [], deposits: [], settlements: [], settlementOpenings: [{ id: 'op', date: '2026-12-23', servicios: 1735, ventas: 245 }] }
    const pending = ops.pendingSettlement(state, '2026-12-24')
    expect(pending.from).toBe('2026-12-23')
    expect(pending.days).toHaveLength(0)
    expect(pending.opening).toEqual({ servicios: 1735, ventas: 245 })
    expect(pending.toDeposit).toBe(1980)
    const later = { ...state, settlements: [{ id: 's', number: 1, from: '2026-12-23', to: '2026-12-23', days: [], toDeposit: 1980, deposited: 1980, gap: 0, depositIds: [], note: '', by: 'u', at: '' }] }
    expect(ops.pendingSettlement(later, '2026-12-24').toDeposit).toBe(0)
    expect(ops.pendingSettlement(later, '2026-12-24').from).toBe('2026-12-24')
  })
})

describe('nada anterior al saldo inicial cuenta', () => {
  it('el efectivo acumulado y los cortes pendientes arrancan el 23', () => {
    const mk = (id: string, date: string, amount: number): Movement => ({ id, type: 'ingreso', date, concept: 'Cobro', amount, method: 'Efectivo', notes: '', document: '', folio: 1 })
    const state: AppState = { ...createSeed(), movements: [mk('a', '2026-12-10', 500), mk('b', '2026-12-23', 100)], cashCloses: [], deposits: [], settlements: [], settlementOpenings: [{ id: 'op', date: '2026-12-23', servicios: 1735, ventas: 245 }] }
    expect(ops.depositRollup(state, '2026-12-24').toDeposit).toBe(2080)
    expect(ops.cashOnHand(state, '2026-12-24')).toBe(2080)
    expect(ops.sinceDeposit(state, '2026-12-24').from).toBe('2026-12-23')
    expect(openCashDays(state, '2026-12-24')).toEqual(['2026-12-23'])
  })
})

describe('acumulado por periodo', () => {
  it('junta por semana y mes con el acumulado corrido y separa domicilios y hospedaje', () => {
    const day = (date: string, servicios: number, ventas: number, extra = {}) => ({ date, cash: 0, card: 0, transfer: 0, expenses: 0, deposited: 0, difference: 0, servicios, ventas, ...extra })
    const days = [day('2026-12-28', 100, 50, { domicilios: 40, domiciliosQty: 1 }), day('2026-12-30', 200, 0, { hospedaje: 150, hospedajeQty: 2 }), day('2027-01-02', 10, 5)]
    const week = ops.periodTotals(days, { servicios: 1000, ventas: 100 }, 'week')
    expect(week).toHaveLength(1)
    expect(week[0].start).toBe('2026-12-28')
    expect(week[0].servicios).toBe(310)
    expect(week[0].domiciliosQty).toBe(1)
    expect(week[0].hospedaje).toBe(150)
    const month = ops.periodTotals(days, { servicios: 1000, ventas: 100 }, 'month')
    expect(month.map((row) => row.start)).toEqual(['2026-12-01', '2027-01-01'])
    expect(month[0].accServicios).toBe(1300)
    expect(month[1].accVentas).toBe(155)
  })

  it('el cuadre de un día trae domicilios y hospedaje del cobro marcado', () => {
    const mk = (id: string, amount: number, special?: 'domicilio' | 'hospedaje'): Movement => ({ id, type: 'ingreso', date: '2026-12-23', concept: 'Servicio', amount, method: 'Efectivo', notes: '', document: '', folio: Number(id.length), ...(special ? { special } : {}) })
    const state: AppState = { ...createSeed(), appointments: [], sales: [], cashCloses: [], deposits: [], settlements: [], movements: [mk('a', 100), mk('bb', 60, 'domicilio'), mk('ccc', 200, 'hospedaje')], settlementOpenings: [{ id: 'op', date: '2026-12-23', servicios: 0, ventas: 0 }] }
    const [first] = ops.pendingSettlement(state, '2026-12-24').days
    expect(first.servicios).toBe(360)
    expect([first.domicilios, first.domiciliosQty, first.hospedaje, first.hospedajeQty]).toEqual([60, 1, 200, 1])
  })
})
