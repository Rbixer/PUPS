import { describe, expect, it } from 'vitest'
import { isoDate } from '../src/format'
import { buildJournal } from '../src/ledger'
import * as ops from '../src/ops'
import type { Op } from '../src/ops'
import { createSeed } from '../src/seed'
import type { AppState, CashClose } from '../src/types'

const user = { id: 'admin', name: 'Admin' }

function apply<T>(state: AppState, result: Op<T>) {
  if (!result.ok) throw new Error(result.error)
  return { state: { ...state, ...result.patch }, value: result.value }
}

function stockOf(state: AppState, id: string) {
  return state.products?.find((item) => item.id === id)?.stock
}

function costOf(state: AppState, id: string) {
  return state.products?.find((item) => item.id === id)?.cost
}

function balanced(state: AppState) {
  for (const entry of buildJournal(state)) {
    const debit = entry.lines.reduce((sum, line) => sum + line.debit, 0)
    const credit = entry.lines.reduce((sum, line) => sum + line.credit, 0)
    expect(Math.round(debit * 100)).toBe(Math.round(credit * 100))
  }
}

function ready() {
  const seed = createSeed()
  const saved = apply(seed, ops.saveSupplier(seed, { id: '', name: 'Distribuidora', nit: 'cf', phone: '55550001', email: '', contact: '', notes: '' }))
  return saved.state
}

describe('historial de compras', () => {
  it('corrige el precio al contado y el egreso, y la auditoría lo acepta', () => {
    const seed = ready()
    const supplierId = seed.suppliers![0].id
    const beforeCost = costOf(seed, 'collar')
    const bought = apply(
      seed,
      ops.recordPurchase(seed, { date: isoDate(), supplierId, invoice: 'A-1', withTax: false, lines: [{ productId: 'collar', description: 'Collar', qty: 2, cost: 20 }], terms: 'contado', method: 'Efectivo', notes: '' }),
    )
    const fixed = apply(bought.state, ops.correctPurchasePrices(bought.state, bought.value.id, [30]))
    expect(fixed.value.total).toBe(60)
    expect(fixed.state.movements[0]).toMatchObject({ amount: 60, purchaseId: bought.value.id })
    expect(stockOf(fixed.state, 'collar')).toBe(stockOf(bought.state, 'collar'))
    expect(costOf(fixed.state, 'collar')).not.toBe(beforeCost)
    expect(ops.auditIncoming(user, bought.state, fixed.state)).toBeNull()
    balanced(fixed.state)
    const tampered = { ...fixed.state, movements: fixed.state.movements.map((item) => (item.purchaseId === bought.value.id ? { ...item, amount: 1 } : item)) }
    expect(ops.auditIncoming(user, bought.state, tampered)).toContain('no se puede modificar')
  })

  it('corrige la deuda al crédito y no la deja por debajo de lo pagado', () => {
    const seed = ready()
    const supplierId = seed.suppliers![0].id
    const bought = apply(
      seed,
      ops.recordPurchase(seed, { date: isoDate(), supplierId, invoice: 'B-2', withTax: false, lines: [{ productId: 'collar', description: 'Collar', qty: 2, cost: 25 }], terms: 'credito', notes: '' }),
    )
    const fixed = apply(bought.state, ops.correctPurchasePrices(bought.state, bought.value.id, [40]))
    expect(fixed.state.payables?.[0]).toMatchObject({ amount: 80, purchaseId: bought.value.id })
    expect(ops.payableBalance(fixed.state.payables![0])).toBe(80)
    expect(ops.auditIncoming(user, bought.state, fixed.state)).toBeNull()
    const paid = apply(fixed.state, ops.payPayable(fixed.state, { payableId: fixed.state.payables![0].id, amount: 80, method: 'Transferencia', date: isoDate() }))
    expect(ops.correctPurchasePrices(paid.state, bought.value.id, [10]).ok).toBe(false)
    expect(ops.cancelPurchase(paid.state, bought.value.id).ok).toBe(false)
  })

  it('elimina una compra al contado y devuelve existencia y costo', () => {
    const seed = ready()
    const supplierId = seed.suppliers![0].id
    const beforeStock = stockOf(seed, 'collar')
    const beforeCost = costOf(seed, 'collar')
    const bought = apply(
      seed,
      ops.recordPurchase(seed, { date: isoDate(), supplierId, invoice: 'C-3', withTax: false, lines: [{ productId: 'collar', description: 'Collar', qty: 2, cost: 20 }], terms: 'contado', method: 'Efectivo', notes: '' }),
    )
    const removed = apply(bought.state, ops.cancelPurchase(bought.state, bought.value.id))
    expect(removed.state.purchases?.some((item) => item.id === bought.value.id)).toBe(false)
    expect(removed.state.movements.some((item) => item.purchaseId === bought.value.id)).toBe(false)
    expect(stockOf(removed.state, 'collar')).toBe(beforeStock)
    expect(costOf(removed.state, 'collar')).toBe(beforeCost)
    expect(ops.auditIncoming(user, bought.state, removed.state)).toBeNull()
    balanced(removed.state)
    const blocked = { ...bought.state, cashCloses: [{ date: isoDate(), from: isoDate() } as CashClose] }
    expect(ops.cancelPurchase(blocked, bought.value.id)).toMatchObject({ ok: false })
    expect(ops.correctPurchasePrices(blocked, bought.value.id, [15])).toMatchObject({ ok: false })
  })

  it('no elimina la compra si la mercadería ya se vendió', () => {
    const seed = ready()
    const supplierId = seed.suppliers![0].id
    const bought = apply(
      seed,
      ops.recordPurchase(seed, { date: isoDate(), supplierId, invoice: 'D-4', withTax: false, lines: [{ productId: 'collar', description: 'Collar', qty: 2, cost: 20 }], terms: 'contado', method: 'Efectivo', notes: '' }),
    )
    const sold = apply(bought.state, ops.recordSale(bought.state, { clientName: '', phone: '', lines: [{ productId: 'collar', name: 'Collar', qty: stockOf(bought.state, 'collar')!, price: 45 }], discount: 0, method: 'Tarjeta' }))
    expect(ops.cancelPurchase(sold.state, bought.value.id).ok).toBe(false)
  })

  it('cancela un pedido que no ha llegado y uno que ya entró al inventario', () => {
    const seed = ready()
    const supplierId = seed.suppliers![0].id
    const beforeStock = stockOf(seed, 'collar')
    const placed = apply(seed, ops.placeSupplierOrder(seed, { date: isoDate(), supplierId, notes: '', lines: [{ productId: 'collar', description: 'Collar', qty: 3 }] }))
    const cancelled = apply(placed.state, ops.cancelPurchase(placed.state, placed.value.id))
    expect(cancelled.state.purchases?.some((item) => item.id === placed.value.id)).toBe(false)
    expect(stockOf(cancelled.state, 'collar')).toBe(beforeStock)
    expect(ops.auditIncoming(user, placed.state, cancelled.state)).toBeNull()

    const again = apply(seed, ops.placeSupplierOrder(seed, { date: isoDate(), supplierId, notes: '', lines: [{ productId: 'collar', description: 'Collar', qty: 3 }] }))
    const received = apply(again.state, ops.receiveSupplierOrder(again.state, again.value.id, [{ index: 0, use: 'venta' }]))
    const undone = apply(received.state, ops.cancelPurchase(received.state, again.value.id))
    expect(stockOf(undone.state, 'collar')).toBe(beforeStock)
    expect(ops.auditIncoming(user, received.state, undone.state)).toBeNull()
    balanced(undone.state)
  })
})
