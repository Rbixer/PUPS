import { describe, expect, it } from 'vitest'
import { defaultsFor } from '../src/access'
import { alertBadges, buildAlerts, openCashDays } from '../src/alerts'
import { clientProfiles } from '../src/clients'
import { closeDaySheets } from '../src/closePdf'
import { cashClosePdf, supplierOrderPdf } from '../src/constanciaPdf'
import { addDays, isoDate, longDate } from '../src/format'
import { balanceSheet, balances, buildJournal, incomeStatement } from '../src/ledger'
import * as ops from '../src/ops'
import type { Op } from '../src/ops'
import { behindGoal, goalProgress, laborLiability, payrollLine } from '../src/payroll'
import { dailyWork } from '../src/work'
import { createSeed } from '../src/seed'
import type { AppState, Movement, Sale } from '../src/types'

function apply<T>(state: AppState, result: Op<T>) {
  if (!result.ok) throw new Error(result.error)
  return { state: { ...state, ...result.patch }, value: result.value }
}

function stockOf(state: AppState, id: string) {
  return state.products?.find((item) => item.id === id)?.stock
}

function withSupplier(state: AppState) {
  return apply(state, ops.saveSupplier(state, { id: '', name: 'Distribuidora', nit: 'cf', phone: '55550001', email: '', contact: '', notes: '' }))
}

function balancedJournal(state: AppState) {
  const entries = buildJournal(state)
  for (const entry of entries) {
    const debit = entry.lines.reduce((sum, line) => sum + line.debit, 0)
    const credit = entry.lines.reduce((sum, line) => sum + line.credit, 0)
    expect(Math.round(debit * 100)).toBe(Math.round(credit * 100))
  }
  return entries
}

describe('ventas de mostrador', () => {
  it('descuenta existencia, crea el ingreso y deja el kárdex', () => {
    const seed = createSeed()
    const withGroomer: AppState = {
      ...seed,
      users: [...seed.users, { id: 'u-groom', name: 'Rosa', username: 'rosa', password: '', role: 'Trabajador', active: true, employeeCode: '1001' }],
    }
    const { state, value: sale } = apply(
      withGroomer,
      ops.recordSale(withGroomer, {
        clientName: 'Ana',
        phone: '5555 2222',
        lines: [
          { productId: 'collar', name: 'Collar', qty: 2, price: 45 },
          { name: 'Corte de uñas', qty: 1, price: 30, employeeCode: '1001' },
        ],
        discount: 10,
        method: 'Efectivo',
      }),
    )
    expect(sale.total).toBe(110)
    expect(sale.number).toBe('VEN-0001')
    expect(stockOf(state, 'collar')).toBe(16)
    expect(state.movements[0]).toMatchObject({ type: 'ingreso', amount: 110, saleId: sale.id, method: 'Efectivo' })
    expect(state.stockMoves?.[0]).toMatchObject({ productId: 'collar', qty: -2, kind: 'venta', balance: 16 })
  })

  it('no vende más de lo que hay ni insumos', () => {
    const seed = createSeed()
    expect(ops.recordSale(seed, { clientName: '', phone: '', lines: [{ productId: 'collar', name: 'Collar', qty: 99, price: 45 }], discount: 0, method: 'Efectivo' }).ok).toBe(false)
    const insumo = apply(seed, ops.saveProduct(seed, { id: 'gel', name: 'Gel', detail: '', category: 'Insumos', price: 0, unit: 'galón', stock: 3, image: '', kind: 'insumo' })).state
    expect(ops.recordSale(insumo, { clientName: '', phone: '', lines: [{ productId: 'gel', name: 'Gel', qty: 1, price: 10 }], discount: 0, method: 'Efectivo' }).ok).toBe(false)
  })

  it('conserva la categoría elegida y la fecha de vencimiento', () => {
    const seed = createSeed()
    const saved = apply(
      seed,
      ops.saveProduct(seed, {
        id: 'shampoo-galon',
        name: 'Shampoo galón',
        detail: '',
        category: 'Alimento',
        price: 0,
        unit: 'galón',
        stock: 2,
        image: '',
        kind: 'insumo',
        expiresOn: '2026-12-01',
      }),
    )
    const item = saved.state.products!.find((product) => product.id === 'shampoo-galon')!
    expect(item.category).toBe('Alimento')
    expect(item.expiresOn).toBe('2026-12-01')
    const kept = apply(saved.state, ops.saveProduct(saved.state, { ...item, detail: 'Galón de servicio' }))
    expect(kept.state.products!.find((product) => product.id === 'shampoo-galon')?.expiresOn).toBe('2026-12-01')
    const cleared = apply(kept.state, ops.saveProduct(kept.state, { ...item, detail: 'Galón de servicio', expiresOn: '' }))
    expect(cleared.state.products!.find((product) => product.id === 'shampoo-galon')?.expiresOn).toBeUndefined()
    expect(ops.saveProduct(seed, { ...item, expiresOn: 'mañana' }).ok).toBe(false)
  })

  it('anular devuelve la existencia y deja una devolución sin tocar el ingreso original', () => {
    const seed = createSeed()
    const sold = apply(seed, ops.recordSale(seed, { clientName: '', phone: '', lines: [{ productId: 'peine', name: 'Peine', qty: 3, price: 38 }], discount: 0, method: 'Tarjeta' }))
    const original = sold.state.movements.find((item) => item.saleId === sold.value.id)!
    const voided = apply(sold.state, ops.voidSale(sold.state, sold.value.id, 'Cliente devolvió'))
    expect(stockOf(voided.state, 'peine')).toBe(20)
    expect(voided.state.movements).toContainEqual(original)
    expect(voided.state.movements[0]).toMatchObject({ type: 'egreso', amount: 114, reverses: original.id, category: 'Devolución de venta', date: isoDate() })
    expect(voided.value.status).toBe('anulada')
    const statement = incomeStatement(balancedJournal(voided.state), '0000-01-01', '9999-12-31')
    expect(statement.revenue.find((row) => row.code === '4101')?.balance ?? 0).toBe(incomeStatement(buildJournal(seed), '0000-01-01', '9999-12-31').revenue.find((row) => row.code === '4101')?.balance ?? 0)
  })

  it('cancelar un pedido sin cobrar solo lo quita', () => {
    const seed = createSeed()
    const placed = apply(seed, ops.placeOrder(seed, { name: 'Luis', phone: '55553333', lines: [{ id: 'snack', qty: 2 }] }))
    const saleId = placed.state.sales![0].id
    const voided = apply(placed.state, ops.voidSale(placed.state, saleId, 'No llegó'))
    expect(voided.state.movements.some((item) => item.saleId === saleId)).toBe(false)
    expect(stockOf(voided.state, 'snack')).toBe(stockOf(seed, 'snack'))
  })

  it('un pedido de la tienda queda por cobrar y se cobra después', () => {
    const seed = createSeed()
    const placed = apply(seed, ops.placeOrder(seed, { name: 'Luis', phone: '55553333', lines: [{ id: 'snack', qty: 2 }] }))
    const movement = placed.state.movements[0]
    expect(movement.method).toBe('Pedido')
    expect(placed.state.sales?.[0].status).toBe('por cobrar')
    const settled = apply(placed.state, ops.settleOrder(placed.state, movement.id, 'Efectivo'))
    expect(settled.value.method).toBe('Efectivo')
    expect(settled.value.notes).not.toContain(ops.PENDING_ORDER)
    expect(settled.state.sales?.[0].status).toBe('pagada')
  })
})

describe('compras y cuentas por pagar', () => {
  it('la compra al contado sube existencia, promedia el costo y crea el egreso', () => {
    const seed = withSupplier(createSeed()).state
    const supplierId = seed.suppliers![0].id
    const { state, value } = apply(
      seed,
      ops.recordPurchase(seed, { date: isoDate(), supplierId, invoice: 'A-1', withTax: false, lines: [{ productId: 'collar', description: 'Collar', qty: 2, cost: 20 }], terms: 'contado', method: 'Efectivo', notes: '' }),
    )
    expect(stockOf(state, 'collar')).toBe(20)
    expect(state.products?.find((item) => item.id === 'collar')?.cost).toBe(21.8)
    expect(state.movements[0]).toMatchObject({ type: 'egreso', amount: 40, purchaseId: value.id })
  })

  it('da de alta productos nuevos desde la compra, separados en venta y uso en servicio', () => {
    const seed = withSupplier(createSeed()).state
    const supplierId = seed.suppliers![0].id
    const create = (kind: 'venta' | 'insumo') => ({ kind, unit: 'galón', price: kind === 'venta' ? 95 : 0, category: 'Shampoo' as const })
    const { state, value } = apply(
      seed,
      ops.recordPurchase(seed, {
        date: isoDate(),
        supplierId,
        invoice: 'B-7',
        withTax: false,
        lines: [
          { description: 'Shampoo avena 1 L', qty: 6, cost: 40, create: create('venta') },
          { description: 'Shampoo profesional galón', qty: 2, cost: 150, create: create('insumo') },
          { productId: 'collar', description: 'Collar', qty: 1, cost: 20 },
          { description: 'Flete', qty: 1, cost: 25 },
        ],
        terms: 'contado',
        method: 'Efectivo',
        notes: '',
      }),
    )
    const retail = state.products!.find((item) => item.name === 'Shampoo avena 1 L')!
    const supply = state.products!.find((item) => item.name === 'Shampoo profesional galón')!
    expect(retail).toMatchObject({ kind: 'venta', stock: 6, price: 95, cost: 40, active: false })
    expect(supply).toMatchObject({ kind: 'insumo', stock: 2, category: 'Insumos', price: 0 })
    expect(value.lines.map((line) => line.use)).toEqual(['venta', 'insumo', 'venta', undefined])
    expect(ops.purchaseSplit([value], state.products)).toEqual({ venta: 260, insumo: 300, gasto: 25 })
    expect(state.stockMoves?.filter((move) => move.reference === value.number)).toHaveLength(3)
    balancedJournal(state)

    const again = ops.recordPurchase(state, {
      date: isoDate(),
      supplierId,
      invoice: 'B-8',
      withTax: false,
      lines: [{ description: 'shampoo avena 1 l', qty: 1, cost: 40, create: create('venta') }],
      terms: 'contado',
      method: 'Efectivo',
      notes: '',
    })
    expect(again.ok).toBe(false)
  })

  it('el pedido al proveedor sale sin precios y entra al inventario al llegar', () => {
    const seed = withSupplier(createSeed()).state
    const supplierId = seed.suppliers![0].id
    const beforeMoves = seed.movements.length
    const beforeJournal = buildJournal(seed).length
    const placed = apply(
      seed,
      ops.placeSupplierOrder(seed, {
        date: isoDate(),
        supplierId,
        notes: 'para el local',
        lines: [
          { productId: 'collar', description: '', qty: 4 },
          { description: 'Jabón de prueba', qty: 2 },
          { description: 'Alcohol de prueba', qty: 1 },
        ],
      }),
    )
    expect(placed.value.stage).toBe('pedida')
    expect(placed.value.total).toBe(0)
    expect(placed.value.lines.map((line) => line.cost)).toEqual([0, 0, 0])
    expect(placed.value.lines[0].productId).toBe('collar')
    expect(stockOf(placed.state, 'collar')).toBe(18)
    expect(placed.state.movements).toHaveLength(beforeMoves)
    expect(placed.state.stockMoves?.some((move) => move.reference === placed.value.number)).toBeFalsy()
    expect(buildJournal(placed.state)).toHaveLength(beforeJournal)
    expect(ops.placeSupplierOrder(seed, { date: isoDate(), supplierId, notes: '', lines: [{ description: 'collar de nylon', qty: 1 }, { productId: 'collar', description: '', qty: 1 }] }).ok).toBe(false)

    const received = apply(
      placed.state,
      ops.receiveSupplierOrder(placed.state, placed.value.id, [
        { index: 0, use: 'insumo' },
        { index: 1, use: 'venta', category: 'Accesorios' },
        { index: 2, use: 'insumo' },
      ]),
    )
    expect(received.value.stage).toBe('recibida')
    expect(received.value.receivedOn).toBe(isoDate())
    const collar = received.state.products!.find((item) => item.id === 'collar')!
    expect(collar).toMatchObject({ kind: 'insumo', stock: 22, active: false, category: 'Accesorios', cost: 22 })
    const soap = received.state.products!.find((item) => item.name === 'Jabón de prueba')!
    expect(soap).toMatchObject({ kind: 'venta', stock: 2, category: 'Accesorios', price: 0, active: false })
    const alcohol = received.state.products!.find((item) => item.name === 'Alcohol de prueba')!
    expect(alcohol).toMatchObject({ kind: 'insumo', stock: 1, category: 'Consumible', price: 0, active: false })
    const moves = received.state.stockMoves?.filter((move) => move.reference === placed.value.number) ?? []
    expect(moves.map((move) => move.kind)).toEqual(['compra', 'compra', 'compra'])
    expect(moves.map((move) => move.qty)).toEqual([4, 2, 1])
    expect(moves.every((move) => move.note === 'Distribuidora')).toBe(true)
    expect(received.state.movements).toHaveLength(beforeMoves)
    expect(buildJournal(received.state)).toHaveLength(beforeJournal)
    expect(ops.receiveSupplierOrder(received.state, placed.value.id, [{ index: 0, use: 'venta' }]).ok).toBe(false)

    const file = new TextDecoder('latin1').decode(
      supplierOrderPdf({
        number: placed.value.number,
        when: '25 nov 2026',
        supplier: 'Distribuidora',
        contact: '55550001',
        lines: [
          { name: 'Collar de nylon', qty: 4 },
          { name: 'Jabón de prueba', qty: 2 },
        ],
      }),
    )
    const hex = (value: string) => [...value].map((char) => char.charCodeAt(0).toString(16).padStart(2, '0')).join('')
    expect(file.startsWith('%PDF-1.4')).toBe(true)
    expect(file).toContain(hex('Pedido al proveedor'))
    expect(file).toContain(hex('Collar de nylon'))
    expect(file).toContain(hex('no incluye precios'))
    expect(file).not.toContain(hex('Q 45'))
    expect(file).not.toContain(hex('Q45'))
  })

  it('un pedido confirmado vuelve a borrador y se corrige sin tocar inventario', () => {
    const seed = withSupplier(createSeed()).state
    const supplierId = seed.suppliers![0].id
    const placed = apply(
      seed,
      ops.placeSupplierOrder(seed, {
        date: isoDate(),
        supplierId,
        notes: '',
        lines: [{ productId: 'collar', description: '', qty: 4 }],
      }),
    )
    const opened = apply(placed.state, ops.reopenSupplierOrder(placed.state, placed.value.id))
    expect(opened.value.stage).toBe('borrador')
    expect(opened.value.number).toBe(placed.value.number)
    expect(stockOf(opened.state, 'collar')).toBe(18)
    expect(ops.receiveSupplierOrder(opened.state, opened.value.id, [{ index: 0, use: 'venta' }]).ok).toBe(false)

    const saved = apply(
      opened.state,
      ops.placeSupplierOrder(opened.state, {
        id: opened.value.id,
        date: isoDate(),
        supplierId,
        notes: 'faltaba uno',
        lines: [{ productId: 'collar', description: '', qty: 2 }],
      }),
    )
    expect(saved.value.stage).toBe('pedida')
    expect(saved.value.number).toBe(placed.value.number)
    expect(saved.value.lines.map((line) => line.qty)).toEqual([2])
    expect(saved.state.purchases?.filter((item) => item.number === placed.value.number)).toHaveLength(1)
    expect(stockOf(saved.state, 'collar')).toBe(18)
    expect(ops.auditIncoming({ id: 'admin', name: 'Admin' }, opened.state, saved.state)).toBeNull()

    const received = apply(saved.state, ops.receiveSupplierOrder(saved.state, saved.value.id, [{ index: 0, use: 'venta' }]))
    expect(ops.reopenSupplierOrder(received.state, saved.value.id).ok).toBe(false)
    expect(ops.auditIncoming({ id: 'admin', name: 'Admin' }, received.state, { ...received.state, purchases: received.state.purchases!.map((item) => item.id === saved.value.id ? { ...item, stage: 'borrador' as const } : item) })).toContain('inventario')

    const billed = apply(
      seed,
      ops.recordPurchase(seed, {
        date: isoDate(),
        supplierId,
        invoice: 'F-1',
        withTax: false,
        lines: [{ productId: 'collar', description: 'Collar', qty: 1, cost: 10 }],
        terms: 'contado',
        method: 'Efectivo',
        notes: '',
      }),
    )
    expect(ops.reopenSupplierOrder(billed.state, billed.value.id).ok).toBe(false)
  })

  it('al crédito crea la factura por pagar y los abonos bajan el saldo', () => {
    const seed = withSupplier(createSeed()).state
    const supplierId = seed.suppliers![0].id
    const bought = apply(
      seed,
      ops.recordPurchase(seed, { date: isoDate(), supplierId, invoice: 'B-7', withTax: false, lines: [{ productId: 'plato', description: 'Plato', qty: 10, cost: 25 }], terms: 'credito', notes: '' }),
    )
    const payable = bought.state.payables![0]
    expect(payable.amount).toBe(250)
    const partial = apply(bought.state, ops.payPayable(bought.state, { payableId: payable.id, amount: 100, method: 'Transferencia', date: isoDate() }))
    expect(ops.payableBalance(partial.state.payables![0])).toBe(150)
    expect(ops.payPayable(partial.state, { payableId: payable.id, amount: 151, method: 'Efectivo', date: isoDate() }).ok).toBe(false)
  })

  it('un gasto fijo se paga una sola vez por mes', () => {
    const seed = createSeed()
    const fixed = apply(seed, ops.saveFixedCost(seed, { id: '', name: 'Alquiler del local', category: 'Alquiler', amount: 3500, day: 5, active: true }))
    const period = isoDate().slice(0, 7)
    const paid = apply(fixed.state, ops.payFixedCost(fixed.state, { fixedId: fixed.value.id, period, amount: 3500, method: 'Transferencia', date: isoDate() }))
    expect(paid.value.category).toBe('Alquiler')
    expect(ops.payFixedCost(paid.state, { fixedId: fixed.value.id, period, amount: 3500, method: 'Transferencia', date: isoDate() }).ok).toBe(false)
  })

  it('los gastos salen de la caja chica sin pasar de su saldo y llevan rubro', () => {
    const seed = createSeed()
    const today = isoDate()
    const refill: Movement = { id: 'cc1', type: 'egreso', date: today, concept: 'Reposición de caja chica', amount: 500, method: 'Efectivo', notes: '', document: 'EG-9001', category: ops.PETTY_REFILL }
    const state: AppState = { ...seed, movements: [refill, ...seed.movements] }
    expect(ops.pettyBalance(state.movements)).toBe(500)
    const fixed = apply(state, ops.saveFixedCost(state, { id: '', name: 'Luz', category: 'Luz', amount: 600, day: 10, active: true }))
    const period = today.slice(0, 7)
    expect(ops.payFixedCost(fixed.state, { fixedId: fixed.value.id, period, amount: 600, method: 'Caja chica', date: today }).ok).toBe(false)
    const paid = apply(fixed.state, ops.payFixedCost(fixed.state, { fixedId: fixed.value.id, period, amount: 320, method: 'Caja chica', date: today }))
    expect(paid.value.area).toBe('administrativo')
    expect(ops.pettyBalance(paid.state.movements)).toBe(180)

    const entries = balancedJournal(paid.state)
    expect(balances(entries).find((item) => item.code === '1107')?.balance).toBe(180)

    const before = ops.cashSummary(state.movements, today, 0)
    const after = ops.cashSummary(paid.state.movements, today, 0)
    expect(after.cashOut).toBe(before.cashOut)
    expect(after.expense).toBe(before.expense)
    expect(ops.defaultArea('Insumos de grooming')).toBe('servicio')
    expect(ops.defaultArea('Publicidad')).toBe('venta')
  })
})

describe('planilla', () => {
  const worker = { id: 'w1', name: 'Rosa', username: 'rosa', password: '', role: 'Recepción' as const, active: true, employeeCode: '1001', salary: 3600, commissionRate: 10 }

  it('calcula comisión, IGSS, bonificación y provisiones', () => {
    const seed = createSeed()
    const period = seed.appointments[0].date.slice(0, 7)
    const appointments = seed.appointments.map((item) => (item.status === 'completada' && item.date.startsWith(period) ? { ...item, employeeCode: '1001' } : item))
    const base = appointments.filter((item) => item.status === 'completada' && item.date.startsWith(period)).reduce((sum, item) => sum + item.cost, 0)
    const line = payrollLine(worker, appointments, period, { extra: 0, deductions: 100 })
    expect(line.commission).toBe(Math.round(base * 10) / 100)
    expect(line.bonus).toBe(250)
    expect(line.igss).toBe(Math.round((3600 + line.commission) * 4.83) / 100)
    expect(line.net).toBe(Math.round((3600 + line.commission + 250 - line.igss - 100) * 100) / 100)
    expect(line.aguinaldo).toBe(Math.round(((3600 + line.commission) / 12) * 100) / 100)
  })

  it('pagar planilla crea el egreso, las cuotas del IGSS por pagar y no se repite', () => {
    const seed = { ...createSeed(), users: [...createSeed().users, worker] }
    const period = isoDate().slice(0, 7)
    const line = payrollLine(worker, seed.appointments, period)
    const paid = apply(seed, ops.payPayroll(seed, { period, lines: [line], method: 'Transferencia', date: isoDate() }))
    expect(paid.state.movements[0]).toMatchObject({ type: 'egreso', amount: line.net, category: 'Planilla' })
    expect(paid.state.payables![0].amount).toBe(Math.round((line.igss + line.employerIgss) * 100) / 100)
    expect(ops.payPayroll(paid.state, { period, lines: [line], method: 'Efectivo', date: isoDate() }).ok).toBe(false)
    balancedJournal(paid.state)
  })

  it('el pasivo laboral crece con la antigüedad', () => {
    const short = laborLiability({ ...worker, hiredAt: '2026-01-01' }, '2026-07-01')
    const long = laborLiability({ ...worker, hiredAt: '2022-01-01' }, '2026-07-01')
    expect(long.indemnizacion).toBeGreaterThan(short.indemnizacion)
    expect(short.bono14).toBe(0)
    expect(laborLiability({ ...worker, hiredAt: undefined }).total).toBe(0)
  })

  it('las compras con descuento en planilla bajan existencia y se descuentan una sola vez', () => {
    const seed = { ...createSeed(), users: [...createSeed().users, worker] }
    const product = seed.products!.find((item) => item.kind !== 'insumo' && item.stock > 2)!
    const today = isoDate()
    const lines = [{ productId: product.id, name: product.name, qty: 2, price: 50 }]
    expect(ops.recordEmployeePurchase(seed, { employeeId: 'nadie', lines, discount: 0, method: ops.PAYROLL_DEDUCTION }).ok).toBe(false)
    const bought = apply(seed, ops.recordEmployeePurchase(seed, { employeeId: worker.id, lines, discount: 10, method: ops.PAYROLL_DEDUCTION, date: today }))
    expect(bought.value).toMatchObject({ employeeId: worker.id, total: 90, invoiced: false, clientName: 'Rosa' })
    expect(stockOf(bought.state, product.id)).toBe(product.stock - 2)
    expect(ops.employeeOwed(bought.state, worker.id)).toBe(90)
    expect(ops.cashSummary(bought.state.movements, today, 0).expected).toBe(ops.cashSummary(seed.movements, today, 0).expected)
    const journal = balancedJournal(bought.state)
    expect(balances(journal).find((item) => item.code === '1106')?.balance).toBe(90)

    const period = today.slice(0, 7)
    const line = payrollLine(worker, bought.state.appointments, period, { extra: 0, deductions: 90, purchases: 90 })
    expect(line.purchases).toBe(90)
    const paid = apply(bought.state, ops.payPayroll(bought.state, { period, lines: [line], method: 'Transferencia', date: today }))
    expect(ops.employeeOwed(paid.state, worker.id)).toBe(0)
    expect(balances(balancedJournal(paid.state)).find((item) => item.code === '1106')?.balance ?? 0).toBe(0)
  })

  it('cada quien marca una entrada abierta por día y las metas cuentan ventas y servicios', () => {
    const seed = { ...createSeed(), users: [...createSeed().users, { ...worker, salesGoal: 1000, servicesGoal: 10 }] }
    const morning = new Date(2026, 10, 9, 8, 0)
    const first = apply(seed, ops.clockIn(seed, worker.id, morning))
    expect(ops.clockIn(first.state, worker.id, new Date(2026, 10, 9, 9, 0)).ok).toBe(false)
    const out = apply(first.state, ops.clockOut(first.state, worker.id, new Date(2026, 10, 9, 16, 30)))
    expect(ops.shiftHours(out.value)).toBe(8.5)
    expect(ops.overtimeHours(ops.shiftHours(out.value))).toBe(0.5)
    expect(ops.overtimeHours(8)).toBe(0)
    expect(ops.elapsedHours({ ...out.value, outAt: undefined }, new Date(2026, 10, 9, 17, 0))).toBe(9)
    expect(ops.clockOut(out.state, worker.id, new Date(2026, 10, 9, 17, 0)).ok).toBe(false)
    const summary = ops.attendanceOf(out.state.attendance, worker.id, '2026-11')
    expect(summary).toMatchObject({ days: 1, hours: 8.5, open: 0 })

    const user = seed.users.find((item) => item.id === worker.id)!
    const sale: Sale = {
      id: 's-meta',
      number: 'VEN-0001',
      date: '2026-11-03',
      at: '',
      channel: 'mostrador',
      clientName: '',
      phone: '',
      lines: [],
      discount: 0,
      total: 400,
      method: 'Efectivo',
      status: 'pagada',
      document: 'ING-1',
      userId: worker.id,
    }
    const progress = goalProgress(user, { appointments: seed.appointments, sales: [sale] }, '2026-11')
    expect(progress).toMatchObject({ sales: 400, salesGoal: 1000, servicesGoal: 10 })
    expect(behindGoal(progress, '2026-11', '2026-11-30')).toContain('ventas')
    expect(behindGoal({ ...progress, sales: 1000, services: 10 }, '2026-11', '2026-11-30')).toEqual([])
    expect(behindGoal(progress, '2026-11', '2026-11-03')).not.toContain('ventas')
  })
})

describe('corte de caja', () => {
  it('cuenta el efectivo esperado y deja hacer otro corte el mismo día', () => {
    const seed = createSeed()
    const date = seed.movements[0].date
    const summary = ops.cashSummary(seed.movements, date, 0, { from: date })
    const efectivo = seed.movements.filter((item) => item.date === date && item.method === 'Efectivo')
    const expected = efectivo.reduce((sum, item) => sum + (item.type === 'ingreso' ? item.amount : -item.amount), 0)
    expect(summary.expected).toBe(expected)
    expect(ops.closeCash(seed, { date, opening: 500, counted: expected - 5, note: '' }).ok).toBe(false)
    const closed = apply(seed, ops.closeCash(seed, { date, opening: 500, counted: expected, note: '' }))
    expect(closed.value.difference).toBe(0)
    expect(closed.value.opening).toBe(0)
    const second = apply(closed.state, ops.closeCash(closed.state, { date, opening: expected, counted: 0, note: '' }))
    expect(second.value.cashIn).toBe(0)
    expect(second.value.opening).toBe(0)
    expect(second.value.expected).toBe(0)
    expect(second.state.cashCloses?.find((item) => item.id === closed.value.id)?.expected).toBe(closed.value.expected)
    expect(ops.recordSale(closed.state, { clientName: '', phone: '', date, lines: [{ name: 'Cargo', qty: 1, price: 100 }], discount: 0, method: 'Efectivo' }).ok).toBe(false)
  })

  it('un día ya cubierto sigue cerrado y el corte nuevo no lo repite', () => {
    const base = { ...createSeed(), movements: [], cashCloses: [], deposits: [], sales: [] }
    const first = apply(base, ops.closeCash(base, { date: '2026-01-06', opening: 200, counted: 0, note: '' }))
    const ranged = { ...first.value, from: '2026-01-04' }
    const state = { ...first.state, cashCloses: [ranged] }
    expect(ops.recordSale(state, { clientName: '', phone: '', date: '2026-01-04', lines: [{ name: 'Cargo', qty: 1, price: 80 }], discount: 0, method: 'Efectivo' }).ok).toBe(false)
    const next = apply(state, ops.closeCash(state, { date: '2026-01-06', opening: 200, counted: 0, note: '' }))
    expect(next.value.opening).toBe(0)
    expect(next.value.cashIn).toBe(0)
    expect(next.state.cashCloses?.find((item) => item.id === ranged.id)?.expected).toBe(ranged.expected)
  })

  const cash = (date: string, amount: number, extra: Partial<Movement> = {}): Movement => ({
    id: `m-${date}-${amount}-${extra.saleId ?? ''}`,
    type: 'ingreso',
    date,
    concept: 'Cobro',
    amount,
    method: 'Efectivo',
    notes: '',
    document: '',
    ...extra,
  })
  const quiet = (): AppState => ({ ...createSeed(), movements: [], cashCloses: [], deposits: [], settings: { ...createSeed().settings, cashFloat: 200 } })

  it('cada cierre es solo de su día y el depósito acumula los días', () => {
    let state: AppState = { ...quiet(), movements: [cash('2026-01-05', 100, { folio: 1 }), cash('2026-01-06', 50, { folio: 2 }), cash('2026-01-07', 30, { folio: 3 })] }
    state = apply(state, ops.closeCash(state, { date: '2026-01-05', opening: 200, counted: 100, note: '' })).state
    const monday = apply(state, ops.closeCash(state, { date: '2026-01-07', opening: 0, counted: 30, note: '' }))
    expect(monday.value).toMatchObject({ opening: 0, expected: 30, difference: 0 })
    expect(monday.value.from).toBeUndefined()
    expect(ops.closedOn(monday.state, '2026-01-06')).toBe(false)
    const tuesday = apply(monday.state, ops.closeCash(monday.state, { date: '2026-01-06', opening: 0, counted: 50, note: '' }))
    expect(tuesday.value).toMatchObject({ opening: 0, expected: 50, difference: 0 })
    const days = ops.dailyCash(state.movements, [], '2026-01-06', '2026-01-07', 0)
    expect(days.map((day) => [day.date, day.expected])).toEqual([
      ['2026-01-06', 50],
      ['2026-01-07', 30],
    ])
    expect(ops.depositRollup(tuesday.state, '2026-01-07')).toMatchObject({ toDeposit: 180, sold: 180 })
    expect(ops.cashOnHand(tuesday.state, '2026-01-07')).toBe(180)
  })

  it('el PDF del corte resta tarjeta, cheque y transferencia de la venta y lista los gastos', () => {
    const movements = [
      cash('2026-01-06', 50, { folio: 2 }),
      cash('2026-01-06', 40, { folio: 3, method: 'Tarjeta' }),
      cash('2026-01-06', 15, { type: 'egreso', concept: 'Shampoo de uso', category: 'Compras', method: 'Efectivo' }),
      cash('2026-01-06', 300, { type: 'egreso', method: 'Transferencia', category: 'Reposición de caja chica', concept: 'Reposición de caja chica' }),
      cash('2026-01-07', 30, { folio: 4 }),
      cash('2026-01-07', 25, { saleId: 's1', method: 'Efectivo' }),
      cash('2026-01-07', 10, { folio: 5, method: 'Cheque' }),
    ]
    let state = { ...quiet(), movements }
    const sixth = apply(state, ops.closeCash(state, { date: '2026-01-06', opening: 0, counted: 35, note: '' })).value
    state = apply(state, ops.closeCash(state, { date: '2026-01-06', opening: 0, counted: 35, note: '' })).state
    const closed = apply(state, ops.closeCash(state, { date: '2026-01-07', opening: 0, counted: 55, note: 'Conteo', count: { bills: { '100': 2 }, coins: { '0.5': 4 } } })).value
    expect(closed.from).toBeUndefined()
    const earlier = closeDaySheets(
      { ...sixth, count: { bills: {}, coins: {} }, closedLabel: 'Cerrado' },
      movements,
      {
        number: 1,
        responsable: 'Isabella Dominguez',
        recibe: 'Monica Martinez',
        accounts: [
          { id: 'servicios', name: 'Servicios', bank: 'Industrial', number: '1234567890', use: 'servicios', active: true },
          { id: 'ventas', name: 'Ventas', bank: 'Banrural', number: '0987654321', use: 'ventas', active: true },
          { id: 'vieja', name: 'Vieja', bank: 'G&T', number: '555', use: 'ambas', active: false },
        ],
      },
    )
    expect(earlier).toHaveLength(1)
    expect(earlier[0]).toMatchObject({
      date: '2026-01-06',
      ventaTotal: 90,
      nonCash: 40,
      productos: 0,
      entregar: 35,
      expenseTotal: 15,
      cashExpenseTotal: 15,
      float: 0,
    })
    const sheets = closeDaySheets(
      { ...closed, count: { bills: { '100': 2 }, coins: { '0.5': 4 } }, closedLabel: 'Cerrado' },
      movements,
      {
        number: 2,
        responsable: 'Isabella Dominguez',
        recibe: 'Monica Martinez',
        accounts: [
          { id: 'servicios', name: 'Servicios', bank: 'Industrial', number: '1234567890', use: 'servicios', active: true },
          { id: 'ventas', name: 'Ventas', bank: 'Banrural', number: '0987654321', use: 'ventas', active: true },
          { id: 'vieja', name: 'Vieja', bank: 'G&T', number: '555', use: 'ambas', active: false },
        ],
      },
    )
    expect(sheets.map((item) => item.date)).toEqual(['2026-01-07'])
    expect(sheets[0]).toMatchObject({ ventaTotal: 65, nonCash: 10, productos: 25, entregar: 55, float: 0 })
    expect(sheets[0].payments.find((row) => row.label === 'CHEQUES')).toMatchObject({ amount: 10 })
    expect(sheets[0].bills.find((row) => row.label === 'Q 100.00')).toMatchObject({ qty: 2, amount: 200 })
    expect(sheets[0].coins.find((row) => row.label === 'Q 0.50')).toMatchObject({ qty: 4, amount: 2 })
    expect(sheets[0].accounts).toEqual([
      { name: 'Servicios · Industrial', number: '1234567890' },
      { name: 'Ventas · Banrural', number: '0987654321' },
    ])
    const file = new TextDecoder('latin1').decode(cashClosePdf({ title: 'Corte de caja', days: sheets }))
    const hex = (value: string) => [...value].map((char) => char.charCodeAt(0).toString(16).padStart(2, '0')).join('')
    expect(file.startsWith('%PDF-1.4')).toBe(true)
    expect(file).toContain('/Count 1')
    expect(file).toContain(hex('TOTAL A ENTREGAR'))
    expect(file).toContain(hex('GASTOS DEL'))
    expect(file).toContain(hex('CUENTAS DE DEPÓSITO'))
    expect(file).toContain(hex('1234567890'))
    expect(file).toContain(hex('0987654321'))
    expect(file).not.toContain(hex('Shampoo de uso'))
    expect(file).toContain(hex('Isabella Dominguez'))
    expect(file).toContain(hex(longDate('2026-01-07')))
  })

  it('el depósito acumula los días y el cierre del día siguiente no los vuelve a sumar', () => {
    let state: AppState = { ...quiet(), movements: [cash('2026-01-05', 1000, { folio: 1 })] }
    state = apply(state, ops.closeCash(state, { date: '2026-01-05', opening: 200, counted: 1000, note: '' })).state
    expect(ops.recordDeposit(state, { date: '2026-01-05', amount: 900, bank: 'BI', reference: '1', note: '' }).ok).toBe(false)
    expect(ops.recordDeposit(state, { date: '2026-01-06', amount: 900, bank: 'BI', reference: '', note: '' }).ok).toBe(false)
    state = apply(state, ops.recordDeposit(state, { date: '2026-01-06', amount: 1000, bank: 'BI', reference: '77', note: '' })).state
    expect(ops.cashOnHand(state, '2026-01-06')).toBe(0)
    const close = apply(state, ops.closeCash(state, { date: '2026-01-06', opening: 0, counted: 0, note: '' })).value
    expect(close).toMatchObject({ deposited: 0, expected: 0, cashOut: 0, opening: 0 })
    expect(ops.removeDeposit({ ...state, cashCloses: [close, ...state.cashCloses!] }, state.deposits![0].id).ok).toBe(false)
  })

  it('separa lo facturado de lo que no y resta las devoluciones', () => {
    const split = ops.cashSplit([
      cash('2026-01-05', 100, { folio: 1, invoiced: true }),
      cash('2026-01-05', 60, { folio: 2 }),
      cash('2026-01-05', 45, { saleId: 's1' }),
      cash('2026-01-05', 80, { saleId: 's2', invoiced: true }),
      cash('2026-01-05', 45, { saleId: 's1', type: 'egreso', reverses: 'x' }),
      cash('2026-01-05', 500, { category: 'Aporte de capital' }),
      cash('2026-01-05', 70, { saleId: 's3', method: 'Pedido' }),
    ])
    expect(split).toEqual({ facturado: { ventas: 80, servicios: 100 }, sinFactura: { ventas: 0, servicios: 60 } })
  })

  it('guarda la factura al cobrar una cita, una venta o un pedido', () => {
    const seed = quiet()
    const visit = { ...seed.appointments[0], status: 'completada' as const, cost: 150, date: isoDate() }
    const charged = apply(seed, ops.chargeAppointment(seed, visit, 'Efectivo', true, true)).state
    expect(charged.movements[0].invoiced).toBe(true)
    const sold = apply(seed, ops.recordSale(seed, { clientName: '', phone: '', lines: [{ name: 'Cargo', qty: 1, price: 90 }], discount: 0, method: 'Efectivo', invoiced: true }))
    expect(sold.value.invoiced).toBe(true)
    expect(sold.state.movements[0].invoiced).toBe(true)
  })
})

describe('contabilidad', () => {
  function busyState(regime?: 'general' | 'pequeno') {
    let state: AppState = { ...createSeed(), settings: { ...createSeed().settings, taxRegime: regime } }
    state = withSupplier(state).state
    const supplierId = state.suppliers![0].id
    state = apply(state, ops.recordPurchase(state, { date: isoDate(), supplierId, invoice: 'F-1', withTax: true, lines: [{ productId: 'collar', description: 'Collar', qty: 5, cost: 22.4 }, { description: 'Toallas', qty: 1, cost: 56 }], terms: 'credito', notes: '' })).state
    state = apply(state, ops.recordSale(state, { clientName: 'Eva', phone: '', lines: [{ productId: 'collar', name: 'Collar', qty: 3, price: 45 }, { name: 'Cargo', qty: 1, price: 112 }], discount: 0, method: 'Tarjeta', invoiced: true })).state
    state = apply(state, ops.payPayable(state, { payableId: state.payables![0].id, amount: 100, method: 'Efectivo', date: isoDate() })).state
    state = apply(state, ops.adjustStock(state, { productId: 'collar', qty: 1, kind: 'consumo', note: 'Se rompió' })).state
    state = apply(state, ops.savePayable(state, { date: isoDate(), dueDate: isoDate(), supplierName: 'Empresa eléctrica', invoice: '', concept: 'Luz', category: 'Luz', amount: 300 })).state
    return state
  }

  for (const regime of [undefined, 'general', 'pequeno'] as const) {
    it(`cada partida cuadra y el balance iguala activo con pasivo más patrimonio (${regime ?? 'sin régimen'})`, () => {
      const state = busyState(regime)
      const entries = balancedJournal(state)
      const sheet = balanceSheet(entries, '9999-12-31')
      expect(Math.round(sheet.totalAssets * 100)).toBe(Math.round((sheet.totalLiabilities + sheet.totalEquity) * 100))
    })
  }

  it('el estado de resultados resta costo de ventas y gastos', () => {
    const state = busyState()
    const entries = buildJournal(state)
    const statement = incomeStatement(entries, '0000-01-01', '9999-12-31')
    const income = state.movements.filter((item) => item.type === 'ingreso').reduce((sum, item) => sum + item.amount, 0)
    expect(statement.totalRevenue).toBe(income)
    expect(statement.cost).toBeGreaterThan(0)
    expect(statement.net).toBe(Math.round((statement.gross - statement.totalPayroll - statement.totalExpenses - statement.taxes) * 100) / 100)
  })

  it('en régimen general separa el IVA de la venta y de la compra', () => {
    const entries = buildJournal(busyState('general'))
    const rows = balances(entries)
    expect(rows.find((row) => row.code === '2105')?.balance ?? 0).toBeGreaterThanOrEqual(0)
    const sale = entries.find((entry) => entry.concept.startsWith('Venta'))!
    const iva = sale.lines.find((line) => line.code === '2104')!.credit
    expect(iva).toBe(Math.round((247 - 247 / 1.12) * 100) / 100)
  })

  it('en régimen general solo cobra IVA a los cobros facturados', () => {
    const seed: AppState = { ...createSeed(), settings: { ...createSeed().settings, taxRegime: 'general' }, movements: [], sales: [], stockMoves: [] }
    const billed = apply(seed, ops.recordSale(seed, { clientName: 'Ana', phone: '', lines: [{ name: 'Cargo', qty: 1, price: 112 }], discount: 0, method: 'Efectivo', invoiced: true }))
    const plain = apply(billed.state, ops.recordSale(billed.state, { clientName: 'Luis', phone: '', lines: [{ name: 'Cargo', qty: 1, price: 112 }], discount: 0, method: 'Efectivo', invoiced: false }))
    const entries = buildJournal(plain.state)
    const ivaOf = (name: string) => entries.find((entry) => entry.concept.includes(name))?.lines.find((line) => line.code === '2104')?.credit ?? 0
    expect(ivaOf('Ana')).toBe(Math.round((112 - 112 / 1.12) * 100) / 100)
    expect(ivaOf('Luis')).toBe(0)
  })

  it('el diario incluye ventas a crédito, compras y depósitos a bancos', () => {
    const staff = { id: 'w-banco', name: 'Rosa', username: 'rosa-banco', password: '', role: 'Recepción' as const, active: true, employeeCode: '1099', salary: 3600 }
    const seed = { ...createSeed(), users: [...createSeed().users, staff], movements: [], sales: [], purchases: [], deposits: [], stockMoves: [] }
    const product = seed.products!.find((item) => item.kind !== 'insumo' && item.stock > 0)!
    const credit = apply(
      seed,
      ops.recordEmployeePurchase(seed, {
        employeeId: staff.id,
        credit: true,
        method: 'Efectivo',
        lines: [{ productId: product.id, name: product.name, qty: 1, price: product.price }],
      }),
    )
    const saleEntry = buildJournal(credit.state).find((entry) => entry.id.startsWith('venta-'))
    expect(saleEntry?.lines.some((line) => line.code === '1103' && line.debit > 0)).toBe(true)
    const settled = apply(credit.state, ops.settleEmployeeCredit(credit.state, credit.value.id, 'Transferencia'))
    const cobro = buildJournal(settled.state).find((entry) => entry.concept.includes('Cobro compra trabajador'))
    expect(cobro?.lines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: '1102', debit: credit.value.total }),
        expect.objectContaining({ code: '1103', credit: credit.value.total }),
      ]),
    )
    const withDeposit = {
      ...settled.state,
      deposits: [{ id: 'dep1', date: isoDate(), amount: 500, bank: 'Banrural', reference: 'DEP-1', note: 'Corte', at: '', userId: staff.id }],
    }
    const deposit = buildJournal(withDeposit).find((entry) => entry.id === 'deposito-dep1')
    expect(deposit?.lines).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: '1102', debit: 500 }), expect.objectContaining({ code: '1101', credit: 500 })]),
    )
  })
})

describe('clientes', () => {
  it('junta visitas y compras por teléfono', () => {
    const seed = createSeed()
    const sold = apply(seed, ops.recordSale(seed, { clientName: 'María López', phone: '55551007', lines: [{ productId: 'snack', name: 'Snack', qty: 1, price: 28 }], discount: 0, method: 'Efectivo' })).state
    const maria = clientProfiles(sold).find((item) => item.name === 'María López')!
    expect(maria.pets.map((pet) => pet.name)).toContain('Nube')
    expect(maria.products).toBe(28)
    expect(maria.sales).toHaveLength(1)
  })
})

describe('alertas', () => {
  it('señala citas de hoy, cortes pendientes, WhatsApp, metas y tareas vencidas', () => {
    const seed = createSeed()
    const today = isoDate()
    const yesterday = addDays(today, -1)
    const admin = { ...seed.users[0], permissions: defaultsFor('Administrador') }
    const rosa = { id: 'w1', name: 'Rosa', lastName: 'Méndez', username: 'rosa', password: '', role: 'Recepción' as const, active: true, employeeCode: '1001', servicesGoal: 40 }
    const state: AppState = {
      ...seed,
      users: [admin, rosa],
      appointments: [
        { ...seed.appointments[0], id: 'a-hoy', date: today, status: 'pendiente', time: '10:00', petName: 'Nube' },
        { ...seed.appointments[0], id: 'a-otra', date: yesterday, status: 'pendiente', time: '11:00', petName: 'Max' },
      ],
      movements: [
        ...seed.movements,
        { id: 'm-open', type: 'ingreso', date: yesterday, concept: 'Cobro', amount: 100, method: 'Efectivo', notes: '', document: 'ING-900' },
      ],
      cashCloses: (seed.cashCloses ?? []).filter((item) => item.date < yesterday),
      conversations: seed.conversations.map((item, index) => ({ ...item, unread: index === 0 ? 2 : 0 })),
      tasks: [{ id: 't1', title: 'Reponer shampoo', detail: '', priority: 'alta', status: 'pendiente', dueDate: yesterday, createdAt: yesterday }],
      sales: [],
    }
    const alerts = buildAlerts(state, admin, today)
    expect(alerts.map((item) => item.kind).sort()).toEqual(['caja', 'citas', 'metas', 'tareas', 'whatsapp'].sort())
    expect(openCashDays(state, today)).toContain(yesterday)
    expect(alertBadges(state, admin, today)['/admin']).toBe(1)
    expect(alertBadges(state, admin, today)['/admin/corte']).toBeGreaterThan(0)
    expect(alertBadges(state, admin, today)['/admin/whatsapp']).toBe(1)
    expect(alertBadges(state, admin, today)['/admin/tareas']).toBe(1)
  })

  it('avisa productos vencidos y los que vencen en 30 días', () => {
    const seed = createSeed()
    const today = '2026-11-24'
    const admin = { ...seed.users[0], permissions: defaultsFor('Administrador') }
    const base = seed.products[0]
    const state: AppState = {
      ...seed,
      products: [
        { ...base, id: 'vence-pronto', name: 'Shampoo', stock: 2, expiresOn: '2026-12-10' },
        { ...base, id: 'ya-vencio', name: 'Toalla', stock: 1, expiresOn: '2026-11-01' },
        { ...base, id: 'lejos', name: 'Collar', stock: 4, expiresOn: '2027-06-01' },
        { ...base, id: 'sin-fecha', name: 'Peine', stock: 3 },
        { ...base, id: 'agotado', name: 'Gel', stock: 0, expiresOn: '2026-11-20' },
      ],
    }
    const alerts = buildAlerts(state, admin, today)
    const expiry = alerts.find((item) => item.id === 'inventario-vence')
    expect(expiry?.tone).toBe('bad')
    expect(expiry?.title).toBe('1 producto vencido')
    expect(expiry?.to).toBe('/admin/inventario')
    expect(alertBadges(state, admin, today)['/admin/inventario']).toBe(2)
    const soonOnly: AppState = { ...state, products: state.products.filter((item) => item.id === 'vence-pronto') }
    expect(buildAlerts(soonOnly, admin, today).find((item) => item.id === 'inventario-vence')?.title).toBe('1 producto por vencer')
  })
})

describe('autorización de gastos', () => {
  const draft = { concept: 'Comida del equipo', amount: 80, category: 'Otros gastos' as const, area: 'administrativo' as const, by: 'u-admin' }

  it('genera un código y el reporte queda en gastos sin pasar el tope', () => {
    const seed = createSeed()
    const issued = apply(seed, ops.issueExpenseAuth(seed, draft))
    expect(issued.value.code).toMatch(/^[A-Z2-9]{4}$/)
    expect(issued.value.status).toBe('pendiente')
    const over = ops.reportExpenseAuth(issued.state, { code: issued.value.code, amount: 81, concept: 'Almuerzo', date: isoDate(), method: 'Efectivo' })
    expect(over.ok).toBe(false)
    const reported = apply(
      issued.state,
      ops.reportExpenseAuth(issued.state, { code: ` ${issued.value.code.toLowerCase()} `, amount: 65, concept: 'Almuerzo', notes: 'Pupusas', date: isoDate(), method: 'Efectivo', by: 'u-worker' }),
    )
    expect(reported.value.movement.amount).toBe(65)
    expect(reported.value.movement.type).toBe('egreso')
    expect(reported.value.movement.category).toBe('Otros gastos')
    expect(reported.value.movement.area).toBe('administrativo')
    expect(reported.value.movement.notes).toContain(issued.value.code)
    expect(reported.value.movement.notes).toContain('Pupusas')
    expect(reported.value.auth.status).toBe('usado')
    expect(reported.value.auth.reportedAmount).toBe(65)
    const again = ops.reportExpenseAuth(reported.state, { code: issued.value.code, amount: 10, concept: 'Otro', date: isoDate(), method: 'Efectivo' })
    expect(again.ok).toBe(false)
  })

  it('anula un código pendiente y la caja chica no deja reportar de más', () => {
    const seed = createSeed()
    const issued = apply(seed, ops.issueExpenseAuth(seed, draft))
    const short = ops.reportExpenseAuth(issued.state, { code: issued.value.code, amount: 10, concept: 'Agua', date: isoDate(), method: 'Caja chica' })
    expect(short.ok).toBe(false)
    const cancelled = apply(issued.state, ops.cancelExpenseAuth(issued.state, issued.value.id))
    expect(cancelled.state.expenseAuths?.[0].status).toBe('anulado')
    const late = ops.reportExpenseAuth(cancelled.state, { code: issued.value.code, amount: 10, concept: 'Agua', date: isoDate(), method: 'Efectivo' })
    expect(late.ok).toBe(false)
    expect(ops.cancelExpenseAuth(cancelled.state, issued.value.id).ok).toBe(false)
  })

  it('sin permiso de gastos solo entra el egreso del código', () => {
    const seed = createSeed()
    const issued = apply(seed, ops.issueExpenseAuth(seed, draft))
    const reported = ops.reportExpenseAuth(issued.state, { code: issued.value.code, amount: 40, concept: 'Hielo', date: isoDate(), method: 'Efectivo', by: 'u-worker' })
    if (!reported.ok) throw new Error(reported.error)
    const forged: Movement = {
      id: 'falso',
      type: 'egreso',
      date: isoDate(),
      concept: 'Gasto inventado',
      amount: 500,
      method: 'Efectivo',
      notes: '',
      document: 'EG-999',
      category: 'Alquiler',
    }
    const tagged = { ...reported.value.movement, category: 'Alquiler', area: 'venta' as const }
    const incomingMovements = [tagged, forged, ...issued.state.movements]
    const settled = ops.settleExpenseAuths({
      canManage: false,
      userId: 'u-recepcion',
      current: issued.state,
      guardedMovements: incomingMovements,
      incomingMovements,
      incomingAuths: reported.value ? issued.state.expenseAuths!.map((item) => (item.id === issued.value.id ? { ...item, status: 'usado' as const, amount: 900, movementId: tagged.id } : item)) : [],
    })
    expect(settled.movements.some((item) => item.id === 'falso')).toBe(false)
    const kept = settled.movements.find((item) => item.id === tagged.id)
    expect(kept?.amount).toBe(40)
    expect(kept?.category).toBe('Otros gastos')
    expect(kept?.area).toBe('administrativo')
    const auth = settled.expenseAuths.find((item) => item.id === issued.value.id)
    expect(auth?.status).toBe('usado')
    expect(auth?.amount).toBe(80)
    expect(auth?.usedBy).toBe('u-recepcion')
    const again = ops.settleExpenseAuths({
      canManage: false,
      userId: 'u-recepcion',
      current: { ...issued.state, ...settled },
      guardedMovements: [...settled.movements, { ...forged, id: 'otro-falso' }],
      incomingMovements: [...settled.movements, { ...forged, id: 'otro-falso', expenseAuthId: issued.value.id }],
      incomingAuths: settled.expenseAuths.map((item) => ({ ...item, status: 'usado' as const })),
    })
    expect(again.movements.some((item) => item.id === 'otro-falso')).toBe(false)
  })

  it('un trabajador no inventa autorizaciones ni se pasa del tope', () => {
    const seed = createSeed()
    const fake = { id: 'a1', code: 'ZZZ9', concept: 'X', amount: 10, category: 'Otros gastos', area: 'administrativo' as const, createdAt: '2026-12-03T00:00:00.000Z', status: 'pendiente' as const }
    const invented = ops.settleExpenseAuths({
      canManage: false,
      current: seed,
      guardedMovements: seed.movements,
      incomingMovements: seed.movements,
      incomingAuths: [fake],
    })
    expect(invented.expenseAuths).toEqual([])
    const issued = apply(seed, ops.issueExpenseAuth(seed, draft))
    const huge: Movement = {
      id: 'mov-grande',
      type: 'egreso',
      date: isoDate(),
      concept: 'De más',
      amount: 200,
      method: 'Efectivo',
      notes: '',
      document: 'EG-998',
      expenseAuthId: issued.value.id,
    }
    const over = ops.settleExpenseAuths({
      canManage: false,
      current: issued.state,
      guardedMovements: issued.state.movements,
      incomingMovements: [huge, ...issued.state.movements],
      incomingAuths: issued.state.expenseAuths!.map((item) => ({ ...item, status: 'usado' as const, movementId: huge.id })),
    })
    expect(over.movements.some((item) => item.id === huge.id)).toBe(false)
    expect(over.expenseAuths[0].status).toBe('pendiente')
  })
})

describe('comisión por actividad firmada y por ventas', () => {
  const worker = { id: 'w2', name: 'Luis', username: 'luis', password: '', role: 'Trabajador' as const, active: true, employeeCode: '2002', salary: 0, commissionRate: 0 }
  const visit = (id: number, work: { userId: string; activities: ('corte' | 'bano' | 'unas' | 'manto' | 'vacuna')[] }[]) => ({
    ...createSeed().appointments[0],
    id: String(id),
    folio: id,
    status: 'completada' as const,
    date: '2026-12-10',
    work: work.map((item) => ({ ...item, name: 'Luis', employeeCode: '2002', at: '2026-12-10T18:00:00.000Z' })),
  })
  const sale = (id: string, total: number) =>
    ({ id, number: id, date: '2026-12-12', userId: 'w2', status: 'activa', lines: [], total, subtotal: total, discount: 0, method: 'Efectivo' }) as never

  it('suma la tarifa de cada actividad que el trabajador firmó', () => {
    const appointments = [visit(901, [{ userId: 'w2', activities: ['corte', 'bano'] }]), visit(902, [{ userId: 'w2', activities: ['unas'] }]), visit(903, [{ userId: 'otro', activities: ['vacuna'] }])]
    const line = payrollLine({ ...worker, serviceRates: { Corte: 20, Baño: 15, 'Corte de uñas': 5 } }, appointments, '2026-12')
    expect(line.commissionFixed).toBe(40)
    expect(line.commission).toBe(40)
  })

  it('sin firma no hay comisión fija, aunque la cita esté a su nombre', () => {
    const appointments = [{ ...visit(904, []), employeeCode: '2002', service: 'Baño y corte', cost: 200 }]
    expect(payrollLine({ ...worker, serviceRates: { Corte: 20 } }, appointments, '2026-12').commission).toBe(0)
  })

  it('una visita pendiente firmada sí paga, una cancelada no, y mover la fecha no la cambia de mes', () => {
    const pending = { ...visit(906, [{ userId: 'w2', activities: ['corte'] }]), status: 'pendiente' as const }
    const cancelled = { ...visit(908, [{ userId: 'w2', activities: ['corte'] }]), status: 'cancelada' as const }
    const moved = { ...visit(907, [{ userId: 'w2', activities: ['corte'] }]), date: '2027-01-04', work: [{ userId: 'w2', name: 'Luis', employeeCode: '2002', activities: ['corte' as const], at: '2026-12-10T18:00:00.000Z', date: '2026-12-10' }] }
    const rates = { ...worker, serviceRates: { Corte: 20 } }
    expect(payrollLine(rates, [pending], '2026-12').commissionFixed).toBe(20)
    expect(payrollLine(rates, [cancelled], '2026-12').commission).toBe(0)
    expect(payrollLine(rates, [moved], '2026-12').commissionFixed).toBe(20)
    expect(payrollLine(rates, [moved], '2027-01').commission).toBe(0)
  })

  it('el reporte del día usa el día en que se firmó, no la fecha futura de la cita', () => {
    const appointments = [{ ...visit(909, [{ userId: 'w2', activities: ['unas', 'manto'] }]), status: 'pendiente' as const, date: '2026-12-30', work: [{ userId: 'w2', name: 'Luis', employeeCode: '2002', activities: ['unas' as const, 'manto' as const], at: '2026-12-24T18:36:39.319Z', date: '2026-12-30' }] }]
    const rates = [{ ...worker, serviceRates: { 'Corte de uñas': 5, 'Recuperación de manto': 5 } } as never]
    expect(dailyWork(rates, appointments, '2026-12-24')[0]?.total).toBe(10)
    expect(dailyWork(rates, appointments, '2026-12-30')).toHaveLength(0)
  })

  it('la comisión por ventas depende del escalón del mes', () => {
    const tiers = [{ from: 10000, amount: 200 }, { from: 12000, amount: 500 }]
    const pay = (total: number) => payrollLine({ ...worker, salesCommission: tiers }, [], '2026-12', { extra: 0, deductions: 0 }, [sale('a', total)])
    expect(pay(9999).commission).toBe(0)
    expect(pay(10000).commission).toBe(200)
    expect(pay(12000).commissionSales).toBe(500)
  })

  it('el reporte del día junta lo firmado y el total de cada trabajador', () => {
    const appointments = [visit(905, [{ userId: 'w2', activities: ['corte', 'manto'] }])]
    const [row] = dailyWork([{ ...worker, serviceRates: { Corte: 20, 'Recuperación de manto': 30 } } as never], appointments, '2026-12-10')
    expect(row.counts.corte).toBe(1)
    expect(row.counts.manto).toBe(1)
    expect(row.total).toBe(50)
  })
})
