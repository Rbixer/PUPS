import { describe, expect, it } from 'vitest'
import { isGroomingCharge } from '../src/grooming'
import * as ops from '../src/ops'
import type { Op } from '../src/ops'
import { payrollLine } from '../src/payroll'
import { createSeed } from '../src/seed'
import type { AppState, User } from '../src/types'

function apply<T>(state: AppState, result: Op<T>) {
  if (!result.ok) throw new Error(result.error)
  return { state: { ...state, ...result.patch } as AppState, value: result.value }
}

const groomer: User = {
  id: 'u-groom',
  name: 'Rosa',
  lastName: 'Méndez',
  username: 'rosa',
  password: '',
  role: 'Trabajador',
  active: true,
  employeeCode: '1001',
  commissionRate: 10,
  salary: 0,
}

function shop(): AppState {
  const seed = createSeed()
  return { ...seed, users: [...seed.users, groomer], movements: [], sales: [], cashCloses: [] }
}

const charge = (state: AppState, name: string, code?: string, price = 155) =>
  ops.recordSale(state, {
    clientName: 'Ana',
    phone: '',
    lines: [{ name, qty: 1, price, ...(code ? { employeeCode: code } : {}) }],
    discount: 0,
    method: 'Efectivo',
  })

describe('grooming en el punto de venta', () => {
  it('reconoce el servicio y no un producto ni un cargo suelto', () => {
    expect(isGroomingCharge('Baño y corte')).toBe(true)
    expect(isGroomingCharge('Grooming premium')).toBe(true)
    expect(isGroomingCharge('Corte de uñas')).toBe(true)
    expect(isGroomingCharge('Estándar')).toBe(true)
    expect(isGroomingCharge('Transporte')).toBe(false)
    expect(isGroomingCharge('Vacuna')).toBe(false)
    expect(isGroomingCharge('Cargo')).toBe(false)
  })

  it('exige el código de un trabajador activo y lo deja en la venta', () => {
    const state = shop()
    const missing = charge(state, 'Baño y corte')
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.error).toContain('código')
    const unknown = charge(state, 'Baño y corte', '9999')
    expect(unknown.ok).toBe(false)
    if (!unknown.ok) expect(unknown.error).toContain('trabajador activo')
    const sold = apply(state, charge(state, 'Baño y corte', '1001'))
    expect(sold.value.lines[0]).toMatchObject({ employeeCode: '1001', employeeId: 'u-groom', employeeName: 'Rosa Méndez' })
    expect(sold.state.movements[0].notes).toContain('código 1001')
    expect(charge(state, 'Transporte').ok).toBe(true)
    const inactive = { ...state, users: state.users.map((user) => (user.id === groomer.id ? { ...user, active: false } : user)) }
    expect(charge(inactive, 'Baño', '1001').ok).toBe(false)
    const product = state.products.find((item) => item.kind !== 'insumo' && item.stock > 0)
    expect(product).toBeTruthy()
    expect(
      ops.recordSale(state, {
        clientName: '',
        phone: '',
        lines: [{ productId: product!.id, name: product!.name, qty: 1, price: product!.price }],
        discount: 0,
        method: 'Efectivo',
      }).ok,
    ).toBe(true)
  })

  it('suma el grooming a la comisión y no deja cambiar el código', () => {
    const state = shop()
    const sold = apply(state, charge(state, 'Grooming premium', '1001', 200))
    const period = sold.value.date.slice(0, 7)
    const line = payrollLine(groomer, [], period, { extra: 0, deductions: 0 }, sold.state.sales)
    expect(line.services).toBe(1)
    expect(line.servicesBase).toBe(200)
    expect(line.commission).toBe(20)
    const discounted = apply(
      state,
      ops.recordSale(state, {
        clientName: '',
        phone: '',
        lines: [{ name: 'Baño y corte', qty: 1, price: 200, employeeCode: '1001' }],
        discount: 50,
        method: 'Efectivo',
      }),
    )
    expect(payrollLine(groomer, [], period, { extra: 0, deductions: 0 }, discounted.state.sales).servicesBase).toBe(150)
    const changed = {
      ...sold.state,
      sales: sold.state.sales!.map((item) => (item.id === sold.value.id ? { ...item, lines: [{ ...item.lines[0], employeeCode: '1002' }] } : item)),
    }
    expect(ops.auditIncoming({ id: 'u-admin', name: 'Administración' }, sold.state, changed)).toContain('código')
    const stripped = { ...state, sales: [{ ...sold.value, lines: [{ name: 'Baño', qty: 1, price: 80 }] }] }
    expect(ops.auditIncoming({ id: 'u-admin', name: 'Administración' }, state, stripped)).toContain('código')
  })
})
