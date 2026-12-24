import { fold } from './inventoryImport'
import { daysBetween, isoDate, parseIso } from './format'
import { isGroomingCharge } from './grooming'
import { round2 } from './ops'
import type { AppState, Appointment, PayrollLine, Sale, User } from './types'

/** Porcentajes de ley en Guatemala. Conviene confirmarlos con el contador cada año. */
export const PAYROLL_RATES = {
  igssLaboral: 0.0483,
  igssPatronal: 0.1267,
  aguinaldo: 1 / 12,
  bono14: 1 / 12,
  /** Un mes por año sobre el salario más la sexta parte de aguinaldo y bono 14 (1/12 × 7/6). */
  indemnizacion: 7 / 72,
  vacaciones: 15 / 360,
}

export const LEGAL_BONUS = 250

/** `purchases` es lo que se descuenta por compras del trabajador; ya va incluido en `deductions`. */
export type PayrollAdjust = { extra: number; deductions: number; purchases?: number }

/** Tarifa fija de un servicio: gana la clave que coincide con el nombre, y si hay varias, la más larga ("Baño y corte" antes que "Baño"). */
export function serviceRate(rates: Record<string, number> | undefined, name: string) {
  if (!rates) return 0
  const wanted = fold(name)
  let best = ''
  for (const key of Object.keys(rates)) {
    const folded = fold(key)
    if (!folded) continue
    if ((wanted === folded || wanted.startsWith(`${folded} `)) && folded.length > best.length) best = key
  }
  const value = best ? Number(rates[best]) : 0
  return Number.isFinite(value) && value > 0 ? value : 0
}

/** Deja solo tarifas válidas: nombre corto y monto entre 0 y 10,000. */
export function cleanServiceRates(value: unknown): Record<string, number> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const out: Record<string, number> = {}
  for (const [name, amount] of Object.entries(value as Record<string, unknown>)) {
    if (!name.trim() || name.length > 80 || typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0 || amount > 10000) continue
    out[name.trim()] = round2(amount)
  }
  return Object.keys(out).length ? out : undefined
}

/** Escalones de comisión por ventas válidos, de menor a mayor. */
export function cleanSalesTiers(value: unknown): { from: number; amount: number }[] | undefined {
  if (!Array.isArray(value)) return undefined
  const out = value
    .filter((item): item is { from: number; amount: number } => Boolean(item) && Number.isFinite(item.from) && Number.isFinite(item.amount) && item.from >= 0 && item.amount > 0 && item.from <= 10_000_000 && item.amount <= 1_000_000)
    .map((item) => ({ from: round2(item.from), amount: round2(item.amount) }))
    .sort((a, b) => a.from - b.from)
    .slice(0, 6)
  return out.length ? out : undefined
}

/** Comisión del mes por lo vendido en mostrador: la del escalón más alto que alcance. */
export function salesTierCommission(tiers: { from: number; amount: number }[] | undefined, total: number) {
  let amount = 0
  for (const tier of cleanSalesTiers(tiers) ?? []) if (total >= tier.from) amount = tier.amount
  return amount
}

export function workersOf(users: User[]) {
  return users.filter((item) => item.active && item.employeeCode)
}

export function servicesFor(user: User, appointments: Appointment[], period: string) {
  return appointments.filter(
    (item) =>
      item.status === 'completada' &&
      item.date.startsWith(period) &&
      ((user.employeeCode && item.employeeCode === user.employeeCode) || (item.employeeId && item.employeeId === user.id)),
  )
}

/** Parte del mes trabajada por quien entró a mitad de ese mes, en base de 30 días; febrero usa sus días reales. */
export function workedShare(hiredAt: string | undefined, period: string) {
  if (!hiredAt || !hiredAt.startsWith(period)) return hiredAt && hiredAt.slice(0, 7) > period ? 0 : 1
  const [year, month] = period.split('-').map(Number)
  const length = new Date(year, month, 0).getDate()
  const base = Math.min(30, length)
  const day = Math.min(base, Number(hiredAt.slice(8, 10)) || 1)
  return (base - day + 1) / base
}

/** Grooming cobrado en el punto de venta con el código de este trabajador. El descuento de la venta se reparte entre sus líneas. */
export function posGroomingFor(user: User, sales: Sale[] | undefined, period: string) {
  const rows: { amount: number; name: string }[] = []
  for (const sale of sales ?? []) {
    if (sale.status === 'anulada' || !sale.date.startsWith(period)) continue
    const subtotal = round2(sale.lines.reduce((sum, line) => sum + line.qty * line.price, 0))
    for (const line of sale.lines) {
      if (line.productId || !isGroomingCharge(line.name)) continue
      const mine = (user.employeeCode && line.employeeCode === user.employeeCode) || (line.employeeId && line.employeeId === user.id)
      if (!mine) continue
      const gross = round2(line.qty * line.price)
      const share = subtotal > 0 ? ((sale.discount || 0) * gross) / subtotal : 0
      rows.push({ amount: round2(Math.max(0, gross - share)), name: line.name })
    }
  }
  return rows
}

export function payrollLine(user: User, appointments: Appointment[], period: string, adjust: PayrollAdjust = { extra: 0, deductions: 0 }, sales: Sale[] = []): PayrollLine {
  const share = workedShare(user.hiredAt, period)
  const salary = round2((user.salary ?? 0) * share)
  const done = servicesFor(user, appointments, period)
  const counter = posGroomingFor(user, sales, period)
  const servicesBase = round2(done.reduce((sum, item) => sum + item.cost, 0) + counter.reduce((sum, item) => sum + item.amount, 0))
  const commissionRate = user.commissionRate ?? 0
  const rates = user.serviceRates
  const posFixed = (sales ?? []).reduce((total, sale) => {
    if (sale.status === 'anulada' || !sale.date.startsWith(period)) return total
    return (
      total +
      sale.lines.reduce((sum, line) => {
        const mine = (user.employeeCode && line.employeeCode === user.employeeCode) || (line.employeeId && line.employeeId === user.id)
        return mine ? sum + serviceRate(rates, line.name) * Math.max(0, line.qty) : sum
      }, 0)
    )
  }, 0)
  const commissionFixed = round2(done.reduce((sum, item) => sum + serviceRate(rates, item.service), 0) + posFixed)
  const soldCounter = (sales ?? [])
    .filter((item) => item.userId === user.id && item.status !== 'anulada' && !item.employeeId && item.date.startsWith(period))
    .reduce((sum, item) => sum + item.total, 0)
  const commissionSales = round2(salesTierCommission(user.salesCommission, soldCounter))
  const commission = round2((servicesBase * commissionRate) / 100 + commissionFixed + commissionSales)
  const incentive = round2(Math.max(0, (user.incentive ?? 0) * share))
  const bonus = round2(salary > 0 || commission > 0 || incentive > 0 ? (user.bonus ?? LEGAL_BONUS) * share : 0)
  const extra = round2(Math.max(0, adjust.extra || 0))
  const insurable = salary + commission + extra + incentive
  const igss = round2(insurable * PAYROLL_RATES.igssLaboral)
  let room = Math.max(0, round2(insurable + bonus - igss))
  const take = (amount: number) => {
    const used = round2(Math.min(Math.max(0, amount), room))
    room = round2(room - used)
    return used
  }
  const salaryAdvance = take(user.salaryAdvance ?? 0)
  const workerExpense = take(user.workerExpense ?? 0)
  const deductions = take(adjust.deductions || 0)
  const ordinary = salary + commission + incentive
  return {
    userId: user.id,
    name: [user.name, user.lastName].filter(Boolean).join(' '),
    code: user.employeeCode ?? '',
    salary,
    servicesBase,
    services: done.length + counter.length,
    commissionRate,
    ...(commissionFixed ? { commissionFixed } : {}),
    ...(commissionSales ? { commissionSales } : {}),
    commission,
    bonus,
    incentive,
    extra,
    deductions,
    salaryAdvance,
    workerExpense,
    ...(adjust.purchases ? { purchases: round2(Math.min(Math.max(0, adjust.purchases), deductions)) } : {}),
    igss,
    net: round2(insurable + bonus - igss - salaryAdvance - workerExpense - deductions),
    employerIgss: round2(insurable * PAYROLL_RATES.igssPatronal),
    aguinaldo: round2(ordinary * PAYROLL_RATES.aguinaldo),
    bono14: round2(ordinary * PAYROLL_RATES.bono14),
    vacaciones: round2(ordinary * PAYROLL_RATES.vacaciones),
    indemnizacion: round2(ordinary * PAYROLL_RATES.indemnizacion),
  }
}

export type GoalProgress = { sales: number; salesGoal: number; services: number; servicesGoal: number }

/** Avance del mes contra las metas que fijó el administrador. Las ventas son las de mostrador que cobró el trabajador. */
export function goalProgress(user: User, state: Pick<AppState, 'appointments' | 'sales'>, period: string): GoalProgress {
  const sales = (state.sales ?? [])
    .filter((item) => item.userId === user.id && item.status !== 'anulada' && !item.employeeId && item.date.startsWith(period))
    .reduce((sum, item) => sum + item.total, 0)
  return {
    sales: round2(sales),
    salesGoal: user.salesGoal ?? 0,
    services: servicesFor(user, state.appointments, period).length + posGroomingFor(user, state.sales, period).length,
    servicesGoal: user.servicesGoal ?? 0,
  }
}

/** Metas que no se alcanzan al ritmo del mes: lo hecho contra lo esperado a la fecha. */
export function behindGoal(progress: GoalProgress, period: string, today = isoDate()) {
  const [year, month] = period.split('-').map(Number)
  const length = new Date(year, month, 0).getDate()
  const share = period < today.slice(0, 7) ? 1 : period > today.slice(0, 7) ? 0 : Number(today.slice(8, 10)) / length
  const behind: ('ventas' | 'servicios')[] = []
  if (progress.salesGoal > 0 && progress.sales < progress.salesGoal * share) behind.push('ventas')
  if (progress.servicesGoal > 0 && progress.services < Math.floor(progress.servicesGoal * share)) behind.push('servicios')
  return behind
}

export function payrollTotals(lines: PayrollLine[]) {
  const sum = (pick: (line: PayrollLine) => number) => round2(lines.reduce((total, line) => total + pick(line), 0))
  return {
    salary: sum((line) => line.salary),
    commission: sum((line) => line.commission),
    bonus: sum((line) => line.bonus),
    incentive: sum((line) => line.incentive ?? 0),
    extra: sum((line) => line.extra),
    deductions: sum((line) => line.deductions),
    salaryAdvance: sum((line) => line.salaryAdvance ?? 0),
    workerExpense: sum((line) => line.workerExpense ?? 0),
    igss: sum((line) => line.igss),
    net: sum((line) => line.net),
    employerIgss: sum((line) => line.employerIgss),
    provisions: sum((line) => line.aguinaldo + line.bono14 + line.vacaciones + line.indemnizacion),
    cost: sum((line) => line.salary + line.commission + line.bonus + (line.incentive ?? 0) + line.extra + line.employerIgss + line.aguinaldo + line.bono14 + line.vacaciones + line.indemnizacion),
  }
}

/** Inicio del ciclo vigente: aguinaldo corre del 1 de diciembre, bono 14 del 1 de julio. */
function cycleStart(today: string, month: number) {
  const date = parseIso(today)
  const year = date.getMonth() + 1 >= month ? date.getFullYear() : date.getFullYear() - 1
  return isoDate(new Date(year, month - 1, 1))
}

function anniversary(hiredAt: string, today: string) {
  const hire = parseIso(hiredAt)
  const now = parseIso(today)
  let candidate = new Date(now.getFullYear(), hire.getMonth(), hire.getDate())
  if (candidate > now) candidate = new Date(now.getFullYear() - 1, hire.getMonth(), hire.getDate())
  return isoDate(candidate)
}

export type Liability = {
  userId: string
  name: string
  code: string
  salary: number
  hiredAt?: string
  years: number
  aguinaldo: number
  bono14: number
  vacaciones: number
  indemnizacion: number
  total: number
}

/** Pasivo laboral acumulado a la fecha, con el salario vigente más la comisión promedio del mes. */
export function laborLiability(user: User, today = isoDate(), commission = 0): Liability {
  const salary = round2((user.salary ?? 0) + Math.max(0, commission))
  const base = {
    userId: user.id,
    name: [user.name, user.lastName].filter(Boolean).join(' '),
    code: user.employeeCode ?? '',
    salary,
    hiredAt: user.hiredAt,
  }
  if (!user.hiredAt || !salary || user.hiredAt > today) {
    return { ...base, years: 0, aguinaldo: 0, bono14: 0, vacaciones: 0, indemnizacion: 0, total: 0 }
  }
  const since = (from: string) => Math.max(0, daysBetween(from > user.hiredAt! ? from : user.hiredAt!, today))
  const aguinaldo = round2((salary * since(cycleStart(today, 12))) / 365)
  const bono14 = round2((salary * since(cycleStart(today, 7))) / 365)
  const vacaciones = round2(((salary / 30) * 15 * since(anniversary(user.hiredAt, today))) / 365)
  const worked = since(user.hiredAt)
  const indemnizacion = round2((salary * (7 / 6) * worked) / 365)
  return {
    ...base,
    years: round2(worked / 365),
    aguinaldo,
    bono14,
    vacaciones,
    indemnizacion,
    total: round2(aguinaldo + bono14 + vacaciones + indemnizacion),
  }
}

/** Comisión promedio de las últimas seis planillas pagadas, para que el pasivo use la misma base que las provisiones. */
export function averageCommission(userId: string, payrolls: { period: string; lines: PayrollLine[] }[]) {
  const recent = [...payrolls]
    .sort((a, b) => b.period.localeCompare(a.period))
    .slice(0, 6)
    .flatMap((run) => run.lines.filter((line) => line.userId === userId))
  if (recent.length === 0) return 0
  return round2(recent.reduce((sum, line) => sum + line.commission, 0) / recent.length)
}
