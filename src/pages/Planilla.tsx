import { useState } from 'react'
import { Link } from 'react-router-dom'
import { METHODS as PAY_METHODS } from '../catalog'
import { WORK_ACTIVITIES } from '../work'
import { amountOf, Field, Flash, Metrics, Tabs, Tag } from '../components/ui'
import { count, hoursLabel, isoDate, longDate, money, monthTitle, shiftMonth } from '../format'
import { attendanceOf, employeeOwed, round2, type WorkerPatch } from '../ops'
import { LEGAL_BONUS, PAYROLL_RATES, averageCommission, laborLiability, payrollLine, payrollTotals, workersOf, type PayrollAdjust } from '../payroll'
import { useStore } from '../store'
import { dailyWork } from '../work'
import type { User } from '../types'


/** Servicios por los que puede ganar comisión fija: los del catálogo y los que se cobran aparte. */
const RATE_SERVICES = WORK_ACTIVITIES.map((item) => item.label)

const pct = (value: number) => `${round2(value * 100)} %`

export function Planilla() {
  const [tab, setTab] = useState<'pago' | 'equipo' | 'actividades' | 'pasivo' | 'historial'>('pago')
  return (
    <section className="stack">
      <header className="page-head">
        <div>
          <p className="eyebrow"><Link className="accounting-back" to="/admin/contabilidad">Contabilidad</Link></p>
          <h1>Planilla</h1>
          <p className="lede">
            Salario, comisión sobre servicios atendidos, bonificación incentivo e IGSS. Las prestaciones (aguinaldo, bono 14, vacaciones e indemnización) se provisionan cada mes.
          </p>
        </div>
      </header>
      <Tabs
        label="Secciones de planilla"
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'pago', label: 'Pago del mes' },
          { id: 'equipo', label: 'Salarios, comisiones y metas' },
          { id: 'actividades', label: 'Actividades del día' },
          { id: 'pasivo', label: 'Pasivo laboral' },
          { id: 'historial', label: 'Historial' },
        ]}
      />
      {tab === 'pago' ? <Run /> : tab === 'equipo' ? <Workers /> : tab === 'actividades' ? <Activities /> : tab === 'pasivo' ? <Liabilities /> : <History />}
    </section>
  )
}

function Run() {
  const { state, allows, payPayroll } = useStore()
  const [period, setPeriod] = useState(() => isoDate().slice(0, 7))
  const [adjust, setAdjust] = useState<Record<string, { extra: string; deductions?: string }>>({})
  const [method, setMethod] = useState('Transferencia')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const workers = workersOf(state.users)
  const paid = (state.payrolls ?? []).find((item) => item.period === period)
  const owed = Object.fromEntries(workers.map((user) => [user.id, employeeOwed(state, user.id)]))
  const deductionText = (id: string) => adjust[id]?.deductions ?? (owed[id] ? String(owed[id]) : '')
  const adjustOf = (id: string): PayrollAdjust => {
    const deductions = amountOf(deductionText(id)) || 0
    return { extra: amountOf(adjust[id]?.extra ?? '') || 0, deductions, purchases: Math.min(owed[id] ?? 0, deductions) }
  }
  const lines = paid ? paid.lines : workers.map((user) => payrollLine(user, state.appointments, period, adjustOf(user.id), state.sales))
  const totals = payrollTotals(lines)
  const setField = (id: string, key: 'extra' | 'deductions', value: string) =>
    setAdjust((current) => ({ ...current, [id]: { extra: current[id]?.extra ?? '', deductions: deductionText(id), [key]: value } }))

  return (
    <div className="biz-stack">
      <div className="biz-row" style={{ justifyContent: 'space-between' }}>
        <div className="month-switch">
          <button
            type="button"
            className="cal-arrow"
            aria-label="Mes anterior"
            onClick={() => {
              setAdjust({})
              setPeriod((value) => shiftMonth(`${value}-01`, -1).slice(0, 7))
            }}
          >
            ‹
          </button>
          <strong>{monthTitle(`${period}-01`)}</strong>
          <button
            type="button"
            className="cal-arrow"
            aria-label="Mes siguiente"
            onClick={() => {
              setAdjust({})
              setPeriod((value) => shiftMonth(`${value}-01`, 1).slice(0, 7))
            }}
          >
            ›
          </button>
        </div>
        {paid ? <Tag tone="ok">Pagada el {longDate(paid.paidAt)} · {paid.document}</Tag> : <Tag tone="warn">Pendiente de pago</Tag>}
      </div>
      <Metrics
        items={[
          { label: 'Líquido a pagar', value: money(totals.net), tone: 'hot', detail: count(lines.length, 'trabajador', 'trabajadores') },
          { label: 'Comisiones', value: money(totals.commission) },
          { label: 'IGSS laboral + patronal', value: money(round2(totals.igss + totals.employerIgss)), detail: 'Queda en facturas por pagar' },
          { label: 'Costo total del mes', value: money(totals.cost), detail: `Incluye ${money(totals.provisions)} de prestaciones` },
        ]}
      />
      {workers.length === 0 && !paid ? (
        <p className="empty">No hay trabajadores activos con código. Se agregan en Equipo › Trabajadores.</p>
      ) : (
        <div className="ledger">
          <div className="table-wrap">
            <table className="biz-table">
              <thead>
                <tr>
                  <th>Trabajador</th>
                  <th className="num">Asistencia</th>
                  <th className="num">Sueldo ordinario</th>
                  <th className="num">Otros (comisiones)</th>
                  <th className="num">Decreto 37-2000</th>
                  <th className="num">Extras</th>
                  <th className="num">Retención IGSS</th>
                  <th className="num">Descuentos</th>
                  <th className="num">Líquido</th>
                </tr>
              </thead>
              <tbody>
                {lines.map((line) => (
                  <tr key={line.userId}>
                    <td>
                      <strong>{line.name}</strong>
                      <small>
                        {line.code} · {count(line.services, 'servicio', 'servicios')} por {money(line.servicesBase)} al {line.commissionRate} %{line.commissionFixed ? ` + ${money(line.commissionFixed)} por tarifa de servicio` : ''}{line.commissionSales ? ` + ${money(line.commissionSales)} por ventas del mes` : ''}
                      </small>
                      {line.purchases ? <small>Incluye {money(line.purchases)} de compras en tienda</small> : null}
                    </td>
                    <td className="num">
                      {count(attendanceOf(state.attendance, line.userId, period).days, 'día', 'días')}
                      <small>{hoursLabel(attendanceOf(state.attendance, line.userId, period).hours)}</small>
                    </td>
                    <td className="num">{money(line.salary)}</td>
                    <td className="num">{money(line.commission)}</td>
                    <td className="num">
                      {money(round2(line.bonus + (line.incentive ?? 0)))}
                      {line.incentive ? (
                        <small>
                          Decreto {money(line.bonus)} · incentivo {money(line.incentive)}
                        </small>
                      ) : null}
                    </td>
                    <td className="num">
                      {paid ? money(line.extra) : <input inputMode="decimal" value={adjust[line.userId]?.extra ?? ''} onChange={(event) => setField(line.userId, 'extra', event.target.value)} aria-label={`Extras de ${line.name}`} placeholder="0" />}
                    </td>
                    <td className="num hot-text">− {money(line.igss)}</td>
                    <td className="num">
                      {paid ? (
                        money(round2(line.deductions + (line.salaryAdvance ?? 0) + (line.workerExpense ?? 0)))
                      ) : (
                        <input inputMode="decimal" value={deductionText(line.userId)} onChange={(event) => setField(line.userId, 'deductions', event.target.value)} aria-label={`Otros descuentos de ${line.name}`} placeholder="0" />
                      )}
                      {line.salaryAdvance || line.workerExpense ? (
                        <small>
                          Anticipo {money(line.salaryAdvance ?? 0)} · gastos {money(line.workerExpense ?? 0)}
                        </small>
                      ) : null}
                    </td>
                    <td className="num">
                      <strong>{money(line.net)}</strong>
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td>Total</td>
                  <td />
                  <td className="num">{money(totals.salary)}</td>
                  <td className="num">{money(totals.commission)}</td>
                  <td className="num">{money(round2(totals.bonus + totals.incentive))}</td>
                  <td className="num">{money(totals.extra)}</td>
                  <td className="num">{money(totals.igss)}</td>
                  <td className="num">{money(round2(totals.deductions + totals.salaryAdvance + totals.workerExpense))}</td>
                  <td className="num">{money(totals.net)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
          <div className="statement">
            <div className="head">
              <span>Costo patronal del mes</span>
              <span />
            </div>
            <div>
              <span>Cuota patronal IGSS, IRTRA e INTECAP ({pct(PAYROLL_RATES.igssPatronal)})</span>
              <span>{money(totals.employerIgss)}</span>
            </div>
            <div>
              <span>Provisión de aguinaldo, bono 14, vacaciones e indemnización</span>
              <span>{money(totals.provisions)}</span>
            </div>
          </div>
          {!paid ? (
            <div className="biz-form">
              <div className="biz-row">
                <Field label="Pagar con">
                  <select value={method} onChange={(event) => setMethod(event.target.value)}>
                    {PAY_METHODS.map((item) => (
                      <option key={item}>{item}</option>
                    ))}
                  </select>
                </Field>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={!allows('planilla_pagar')}
                  title={allows('planilla_pagar') ? undefined : 'Necesitas el permiso para pagar planilla'}
                  onClick={() => {
                    const result = payPayroll({ period, lines, method, date: isoDate() })
                    if (!result.ok) {
                      setError(result.error)
                      setNotice('')
                      return
                    }
                    setError('')
                    setNotice(`Planilla de ${monthTitle(`${period}-01`).toLowerCase()} pagada con ${result.value.document}. Las cuotas del IGSS quedaron en facturas por pagar.`)
                    setAdjust({})
                  }}
                >
                  Registrar pago de planilla
                </button>
              </div>
              <p className="hint" style={{ margin: 0 }}>
                Retención IGSS {pct(PAYROLL_RATES.igssLaboral)} sobre sueldo ordinario, comisiones, bonificación incentivo y extras. La bonificación decreto 37-2000 ({money(LEGAL_BONUS)} si no se cambia) no lleva IGSS. El anticipo y los gastos fijos salen de la ficha del trabajador. Conviene confirmar los porcentajes con el contador cada año.
              </p>
            </div>
          ) : null}
          <div style={{ padding: '0 18px 12px' }}>
            <Flash error={error} notice={notice} />
          </div>
        </div>
      )}
    </div>
  )
}

function Workers() {
  const { state, allows, updateWorker } = useStore()
  const workers = workersOf(state.users)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  if (workers.length === 0) return <p className="empty">No hay trabajadores activos con código. Se agregan en Equipo › Trabajadores.</p>
  return (
    <div className="biz-stack">
      <Flash error={error} notice={notice} />
      <div className="team-board">
        {workers.map((user) => (
          <fieldset key={user.id} className="plain-fieldset" disabled={!allows('planilla_salarios')}>
          <WorkerCard
            key={`${user.id}-${user.salary}-${user.commissionRate}-${user.bonus}-${user.incentive}-${user.salaryAdvance}-${user.workerExpense}-${user.hiredAt}-${user.salesGoal}-${user.servicesGoal}`}
            user={user}
            onSave={(patch) => {
              const result = updateWorker(user.id, patch)
              if (!result.ok) {
                setError(result.error)
                setNotice('')
                return
              }
              setError('')
              setNotice(`${user.name}: datos de planilla guardados.`)
            }}
          />
          </fieldset>
        ))}
      </div>
    </div>
  )
}

function WorkerCard({ user, onSave }: { user: User; onSave: (patch: WorkerPatch) => void }) {
  const [form, setForm] = useState({
    salary: user.salary !== undefined ? String(user.salary) : '',
    commissionRate: user.commissionRate !== undefined ? String(user.commissionRate) : '',
    bonus: user.bonus !== undefined ? String(user.bonus) : String(LEGAL_BONUS),
    incentive: user.incentive !== undefined ? String(user.incentive) : '',
    salaryAdvance: user.salaryAdvance !== undefined ? String(user.salaryAdvance) : '',
    workerExpense: user.workerExpense !== undefined ? String(user.workerExpense) : '',
    hiredAt: user.hiredAt ?? '',
    salesGoal: user.salesGoal ? String(user.salesGoal) : '',
    servicesGoal: user.servicesGoal ? String(user.servicesGoal) : '',
  })
  const [rates, setRates] = useState<Record<string, string>>(() => Object.fromEntries(RATE_SERVICES.map((name) => [name, user.serviceRates?.[name] ? String(user.serviceRates[name]) : ''])))
  const [tiers, setTiers] = useState<{ from: string; amount: string }[]>(() => {
    const saved = user.salesCommission ?? []
    return [0, 1, 2].map((index) => ({ from: saved[index] ? String(saved[index].from) : '', amount: saved[index] ? String(saved[index].amount) : '' }))
  })
  return (
    <form
      className="ledger biz-form"
      onSubmit={(event) => {
        event.preventDefault()
        onSave({
          salary: form.salary.trim() ? amountOf(form.salary) : undefined,
          commissionRate: form.commissionRate.trim() ? amountOf(form.commissionRate) : undefined,
          bonus: form.bonus.trim() ? amountOf(form.bonus) : 0,
          incentive: form.incentive.trim() ? amountOf(form.incentive) : 0,
          salaryAdvance: form.salaryAdvance.trim() ? amountOf(form.salaryAdvance) : 0,
          workerExpense: form.workerExpense.trim() ? amountOf(form.workerExpense) : 0,
          hiredAt: form.hiredAt || undefined,
          salesGoal: form.salesGoal.trim() ? amountOf(form.salesGoal) : undefined,
          servicesGoal: form.servicesGoal.trim() ? Math.floor(amountOf(form.servicesGoal)) : undefined,
          serviceRates: Object.fromEntries(RATE_SERVICES.map((name) => [name, rates[name]?.trim() ? amountOf(rates[name]) : 0]).filter(([, value]) => (value as number) > 0)),
          salesCommission: tiers.filter((tier) => tier.amount.trim()).map((tier) => ({ from: tier.from.trim() ? amountOf(tier.from) : 0, amount: amountOf(tier.amount) })),
        })
      }}
    >
      <h2>
        {[user.name, user.lastName].filter(Boolean).join(' ')} <small className="hint">· {user.employeeCode}</small>
      </h2>
      <div className="form-pair">
        <Field label="Sueldo ordinario (Q)">
          <input className="num" inputMode="decimal" value={form.salary} onChange={(event) => setForm({ ...form, salary: event.target.value })} />
        </Field>
        <Field label="Bonificación decreto 37-2000 (Q)">
          <input className="num" inputMode="decimal" value={form.bonus} onChange={(event) => setForm({ ...form, bonus: event.target.value })} />
        </Field>
        <Field label="Bonificación incentivo (Q)">
          <input className="num" inputMode="decimal" value={form.incentive} onChange={(event) => setForm({ ...form, incentive: event.target.value })} placeholder="0" />
        </Field>
        <Field label="Otros (comisiones) %">
          <input className="num" inputMode="decimal" value={form.commissionRate} onChange={(event) => setForm({ ...form, commissionRate: event.target.value })} placeholder="0" />
        </Field>
        <Field label="Anticipo sobre sueldos (Q)">
          <input className="num" inputMode="decimal" value={form.salaryAdvance} onChange={(event) => setForm({ ...form, salaryAdvance: event.target.value })} placeholder="0" />
        </Field>
        <Field label="Otros (gastos de trabajadores) (Q)">
          <input className="num" inputMode="decimal" value={form.workerExpense} onChange={(event) => setForm({ ...form, workerExpense: event.target.value })} placeholder="0" />
        </Field>
        <Field label="Fecha de ingreso">
          <input type="date" value={form.hiredAt} max={isoDate()} onChange={(event) => setForm({ ...form, hiredAt: event.target.value })} />
        </Field>
        <Field label="Meta de ventas al mes (Q)">
          <input className="num" inputMode="decimal" value={form.salesGoal} onChange={(event) => setForm({ ...form, salesGoal: event.target.value })} placeholder="Sin meta" />
        </Field>
        <Field label="Meta de servicios al mes">
          <input className="num" inputMode="numeric" value={form.servicesGoal} onChange={(event) => setForm({ ...form, servicesGoal: event.target.value })} placeholder="Sin meta" />
        </Field>
      </div>
      <h3>Comisión por servicio hecho (Q)</h3>
      <div className="form-pair">
        {RATE_SERVICES.map((name) => (
          <Field key={name} label={name}>
            <input className="num" inputMode="decimal" placeholder="No gana" value={rates[name] ?? ''} onChange={(event) => setRates({ ...rates, [name]: event.target.value })} />
          </Field>
        ))}
      </div>
      <h3>Comisión por ventas del mes (mostrador)</h3>
      <p className="hint">Gana el monto del escalón más alto que alcance en el mes. Ejemplo: desde Q10,000 gana Q200; desde Q12,000 gana Q500. Debajo del primer escalón no gana comisión.</p>
      <div className="form-pair">
        {tiers.map((tier, index) => (
          <div key={index} className="form-pair">
            <Field label={`Escalón ${index + 1}: vende desde (Q)`}>
              <input className="num" inputMode="decimal" placeholder="Sin escalón" value={tier.from} onChange={(event) => setTiers(tiers.map((item, at) => (at === index ? { ...item, from: event.target.value } : item)))} />
            </Field>
            <Field label="Gana (Q)">
              <input className="num" inputMode="decimal" placeholder="0" value={tier.amount} onChange={(event) => setTiers(tiers.map((item, at) => (at === index ? { ...item, amount: event.target.value } : item)))} />
            </Field>
          </div>
        ))}
      </div>
      <button type="submit" className="btn btn-ghost btn-sm" style={{ justifySelf: 'start' }}>
        Guardar
      </button>
    </form>
  )
}

function Activities() {
  const { state } = useStore()
  const [date, setDate] = useState(() => isoDate())
  const rows = dailyWork(state.users, state.appointments, date)
  const total = round2(rows.reduce((sum, row) => sum + row.total, 0))
  return (
    <div className="biz-stack">
      <div className="biz-row" style={{ justifyContent: 'space-between' }}>
        <Field label="Día">
          <input type="date" value={date} max={isoDate()} onChange={(event) => setDate(event.target.value || isoDate())} />
        </Field>
        <Metrics items={[{ label: 'Comisión del día', value: money(total), detail: `${rows.length} ${rows.length === 1 ? 'trabajador' : 'trabajadores'}` }]} />
      </div>
      {rows.length === 0 ? (
        <p className="empty">Ese día nadie firmó actividades en las fichas de egreso.</p>
      ) : (
        <div className="ledger">
          <div className="table-wrap">
            <table className="biz-table">
              <thead>
                <tr>
                  <th>Trabajador</th>
                  {WORK_ACTIVITIES.map((item) => (
                    <th key={item.id} className="num">
                      {item.label}
                    </th>
                  ))}
                  <th className="num">Total</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.userId}>
                    <td>
                      <strong>{row.name}</strong>
                      <small>
                        {row.code} · {row.visits.map((visit) => `#${visit.folio} ${visit.petName}`).join(' · ')}
                      </small>
                    </td>
                    {WORK_ACTIVITIES.map((item) => (
                      <td key={item.id} className="num">
                        {row.counts[item.id] || '—'}
                      </td>
                    ))}
                    <td className="num">{money(row.total)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th>Total</th>
                  {WORK_ACTIVITIES.map((item) => (
                    <th key={item.id} className="num">
                      {rows.reduce((sum, row) => sum + row.counts[item.id], 0) || '—'}
                    </th>
                  ))}
                  <th className="num">{money(total)}</th>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      )}
      <p className="hint">Cada número es una actividad firmada con el PIN en la ficha de egreso. Cuenta el día en que se firmó, aunque la cita siga pendiente. El total usa la tarifa de cada trabajador. Si una tarifa está vacía, esa actividad cuenta pero suma Q0.</p>
    </div>
  )
}

function Liabilities() {
  const { state } = useStore()
  const rows = workersOf(state.users).map((user) => laborLiability(user, isoDate(), averageCommission(user.id, state.payrolls ?? [])))
  const total = (pick: (row: (typeof rows)[number]) => number) => money(round2(rows.reduce((sum, row) => sum + pick(row), 0)))
  return (
    <div className="biz-stack">
      <Metrics
        items={[
          { label: 'Pasivo laboral total', value: total((row) => row.total), tone: 'hot', detail: `Al ${longDate(isoDate())}` },
          { label: 'Indemnización', value: total((row) => row.indemnizacion), detail: 'Un salario por año trabajado' },
          { label: 'Aguinaldo y bono 14', value: total((row) => row.aguinaldo + row.bono14), detail: 'Proporcional del ciclo vigente' },
          { label: 'Vacaciones', value: total((row) => row.vacaciones), detail: '15 días hábiles por año' },
        ]}
      />
      <div className="ledger">
        <div className="table-wrap">
          <table className="biz-table">
            <thead>
              <tr>
                <th>Trabajador</th>
                <th className="num">Antigüedad</th>
                <th className="num">Aguinaldo</th>
                <th className="num">Bono 14</th>
                <th className="num">Vacaciones</th>
                <th className="num">Indemnización</th>
                <th className="num">Total</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.userId}>
                  <td>
                    <strong>{row.name}</strong>
                    <small>{row.hiredAt ? `Ingresó el ${longDate(row.hiredAt)} · base ${money(row.salary)}` : 'Falta fecha de ingreso o salario'}</small>
                  </td>
                  <td className="num">{row.hiredAt ? count(row.years, 'año', 'años') : '—'}</td>
                  <td className="num">{money(row.aguinaldo)}</td>
                  <td className="num">{money(row.bono14)}</td>
                  <td className="num">{money(row.vacaciones)}</td>
                  <td className="num">{money(row.indemnizacion)}</td>
                  <td className="num">
                    <strong>{money(row.total)}</strong>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {rows.length === 0 ? <p className="empty empty-inset">Sin trabajadores activos.</p> : null}
        <p className="section-note">
          La base es el salario vigente más el promedio de comisiones de las últimas seis planillas. El aguinaldo corre del 1 de diciembre y el bono 14 del 1 de julio; las vacaciones
          desde el último aniversario. La indemnización suma la sexta parte por aguinaldo y bono 14. Cuando pagues aguinaldo, bono 14, vacaciones o una indemnización, regístralo en
          Gastos con la categoría “Prestaciones laborales”.
        </p>
      </div>
    </div>
  )
}

function History() {
  const { state, allows, voidPayroll } = useStore()
  const runs = state.payrolls ?? []
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [arm, setArm] = useState<string | null>(null)
  if (runs.length === 0) return <p className="empty">Todavía no se ha pagado ninguna planilla.</p>
  return (
    <div className="biz-stack">
      <Flash error={error} notice={notice} />
      <div className="ledger">
        <div className="table-wrap">
          <table className="biz-table">
            <thead>
              <tr>
                <th>Mes</th>
                <th>Pago</th>
                <th className="num">Líquido</th>
                <th className="num">Costo total</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {runs.map((run) => {
                const totals = payrollTotals(run.lines)
                return (
                  <tr key={run.id}>
                    <td>
                      <strong>{monthTitle(`${run.period}-01`)}</strong>
                      <small>{run.lines.map((line) => line.name).join(', ')}</small>
                    </td>
                    <td>
                      {run.document} · {run.method}
                      <small>{longDate(run.paidAt)}</small>
                    </td>
                    <td className="num">{money(totals.net)}</td>
                    <td className="num">{money(totals.cost)}</td>
                    <td>
                      <div className="row-actions">
                        <button
                          type="button"
                          className={`btn btn-sm ${arm === run.id ? 'btn-primary' : 'btn-ghost'}`}
                          disabled={!allows('planilla_anular')}
                          onClick={() => {
                            if (arm !== run.id) {
                              setArm(run.id)
                              return
                            }
                            const result = voidPayroll(run.id)
                            setArm(null)
                            if (!result.ok) {
                              setError(result.error)
                              setNotice('')
                              return
                            }
                            setError('')
                            setNotice(`Planilla ${run.period} anulada.`)
                          }}
                        >
                          {arm === run.id ? 'Confirmar anulación' : 'Anular'}
                        </button>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}
