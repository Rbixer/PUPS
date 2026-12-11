import { describe, expect, it } from 'vitest'
import { payrollLine } from '../src/payroll'
import type { User } from '../src/types'

const person = (patch: Partial<User> = {}): User => ({
  id: 'w',
  name: 'Ana',
  username: 'ana',
  password: '',
  role: 'Trabajador',
  active: true,
  employeeCode: '1001',
  salary: 3816.9,
  bonus: 250,
  ...patch,
})

describe('recibo del trabajador', () => {
  it('cuadra el sueldo del papel: decreto aparte del IGSS y líquido 3882.54', () => {
    const line = payrollLine(person(), [], '2026-12')
    expect(line.salary).toBe(3816.9)
    expect(line.bonus).toBe(250)
    expect(line.incentive).toBe(0)
    expect(line.commission).toBe(0)
    expect(line.igss).toBe(184.36)
    expect(line.employerIgss).toBe(483.6)
    expect(line.net).toBe(3882.54)
  })

  it('el incentivo lleva IGSS y el anticipo y los gastos bajan el líquido', () => {
    const line = payrollLine(person({ incentive: 100, salaryAdvance: 50, workerExpense: 20 }), [], '2026-12')
    expect(line.igss).toBe(Math.round((3816.9 + 100) * 4.83) / 100)
    expect(line.net).toBe(Math.round((3816.9 + 250 + 100 - line.igss - 50 - 20) * 100) / 100)
  })
})
