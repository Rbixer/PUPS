import { useState } from 'react'
import { defaultsFor, resolvePermissions } from '../access'
import { IssuedKey } from '../components/IssuedKey'
import { Field } from '../components/ui'
import { temporaryPassword } from '../password'
import { isoDate, money, parseAmount } from '../format'
import { LEGAL_BONUS, PAYROLL_RATES } from '../payroll'
import { round2 } from '../ops'
import { useStore } from '../store'
import type { Permission, Role, User } from '../types'
import { PermissionEditor } from './Usuarios'

type Draft = {
  name: string
  lastName: string
  phone: string
  email: string
  username: string
  salary: string
  decree: string
  incentive: string
  commissionRate: string
  advance: string
  workerExpense: string
}

const emptyDraft = (): Draft => ({
  name: '',
  lastName: '',
  phone: '',
  email: '',
  username: '',
  salary: '',
  decree: String(LEGAL_BONUS),
  incentive: '',
  commissionRate: '',
  advance: '',
  workerExpense: '',
})

function amountOr(text: string) {
  if (!text.trim()) return 0
  const value = parseAmount(text)
  return Number.isFinite(value) ? value : Number.NaN
}

function payOf(form: Draft) {
  const salary = amountOr(form.salary)
  const decree = amountOr(form.decree)
  const incentive = amountOr(form.incentive)
  const commissionRate = amountOr(form.commissionRate)
  const advance = amountOr(form.advance)
  const workerExpense = amountOr(form.workerExpense)
  const values = [salary, decree, incentive, commissionRate, advance, workerExpense]
  if (values.some((value) => !Number.isFinite(value) || value < 0)) return null
  if (commissionRate > 100) return null
  return { salary, bonus: decree, incentive, commissionRate, salaryAdvance: advance, workerExpense }
}

function nextCode(users: User[]) {
  const numbers = users.map((item) => Number(item.employeeCode)).filter((value) => Number.isInteger(value) && value >= 1001)
  return String(numbers.length ? Math.max(...numbers) + 1 : 1001)
}

function fullName(user: Pick<User, 'name' | 'lastName'>) {
  return [user.name, user.lastName].filter(Boolean).join(' ')
}

export function Trabajadores() {
  const { state, setWorkerPin, addUser, updateUser, toggleUser } = useStore()
  const [error, setError] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [form, setForm] = useState<Draft>(emptyDraft)
  const [busy, setBusy] = useState(false)
  const [access, setAccess] = useState<{ role: Role; permissions: Permission[] }>({ role: 'Trabajador', permissions: defaultsFor('Trabajador') })
  const [pin, setPin] = useState('')
  const [pinNote, setPinNote] = useState('')
  const [issued, setIssued] = useState<{ username: string; password: string } | null>(null)
  const workers = state.users
    .filter((item) => item.employeeCode)
    .sort((a, b) => (a.employeeCode ?? '').localeCompare(b.employeeCode ?? ''))
  const month = isoDate().slice(0, 7)
  const code = editingId ? state.users.find((item) => item.id === editingId)?.employeeCode ?? '' : nextCode(state.users)

  function countFor(employeeCode: string) {
    const rows = state.appointments.filter((item) => item.employeeCode === employeeCode && item.status !== 'cancelada')
    return { total: rows.length, month: rows.filter((item) => item.date.startsWith(month)).length }
  }

  function set<K extends keyof Draft>(key: K, value: Draft[K]) {
    setForm((current) => ({ ...current, [key]: value }))
  }

  return (
    <section className="stack team">
      <header className="page-head">
        <div>
          <p className="eyebrow">Equipo</p>
          <h1>Trabajadores</h1>
          <p className="hint">Cada persona entra con su usuario. Ve sus citas, fichas, tareas y asistencia. No ve caja, compras ni finanzas. El código se guarda en las citas que registra y en el grooming que se cobra en el punto de venta.</p>
        </div>
      </header>

      {workers.length === 0 ? (
        <p className="empty">Todavía no hay trabajadores. El primero recibe el código 1001.</p>
      ) : (
        <div className="staff-board">
          {workers.map((worker) => {
            const counts = countFor(worker.employeeCode ?? '')
            return (
              <article key={worker.id} className={worker.active ? 'staff-card' : 'staff-card is-off'}>
                <b className="staff-code num">{worker.employeeCode}</b>
                <div className="person-id">
                  <strong>{fullName(worker)}</strong>
                  <span className="num">{worker.username}</span>
                </div>
                <p className="hint staff-count">
                  {worker.phone || 'Sin teléfono'}
                  {worker.email ? ` · ${worker.email}` : ''}
                  {worker.salary != null ? ` · Sueldo ${money(worker.salary)}` : ''}
                </p>
                <p className="hint staff-count">
                  {counts.month} este mes · {counts.total} en total
                  {worker.active ? '' : ' · Inactivo'}
                </p>
                <div className="person-actions">
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      setEditingId(worker.id)
                      setForm({
                        name: worker.name,
                        lastName: worker.lastName ?? '',
                        phone: worker.phone ?? '',
                        email: worker.email ?? '',
                        username: worker.username,
                        salary: worker.salary != null ? String(worker.salary) : '',
                        decree: worker.bonus != null ? String(worker.bonus) : String(LEGAL_BONUS),
                        incentive: worker.incentive != null ? String(worker.incentive) : '',
                        commissionRate: worker.commissionRate != null ? String(worker.commissionRate) : '',
                        advance: worker.salaryAdvance != null ? String(worker.salaryAdvance) : '',
                        workerExpense: worker.workerExpense != null ? String(worker.workerExpense) : '',
                      })
                      setAccess({ role: worker.role, permissions: resolvePermissions(worker) })
                      setError('')
                    }}
                  >
                    Editar
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      const message = toggleUser(worker.id)
                      setError(message ?? '')
                    }}
                  >
                    {worker.active ? 'Desactivar' : 'Activar'}
                  </button>
                </div>
              </article>
            )
          })}
        </div>
      )}

      <form
        className="panel team-form"
        onSubmit={async (event) => {
          event.preventDefault()
          if (busy) return
          const pay = payOf(form)
          if (!pay) {
            setError('Revisa los montos. Las comisiones no pueden pasar de 100 %.')
            return
          }
          setBusy(true)
          if (editingId) {
            const worker = state.users.find((item) => item.id === editingId)
            if (!worker) {
              setBusy(false)
              return
            }
            const message = await updateUser(editingId, {
              name: form.name,
              lastName: form.lastName,
              phone: form.phone,
              email: form.email,
              ...pay,
              username: form.username,
              role: access.role,
              permissions: access.permissions,
            })
            setBusy(false)
            setError(message ?? '')
            if (!message) {
              setEditingId(null)
              setForm(emptyDraft())
              setAccess({ role: 'Trabajador', permissions: defaultsFor('Trabajador') })
            }
            return
          }
          const password = temporaryPassword()
          const message = await addUser({
            name: form.name,
            lastName: form.lastName.trim(),
            phone: form.phone.trim(),
            email: form.email.trim(),
            ...pay,
            username: form.username,
            password,
            role: access.role,
            permissions: access.permissions,
            employeeCode: nextCode(state.users),
          })
          setBusy(false)
          setError(message ?? '')
          if (!message) {
            setIssued({ username: form.username.trim(), password })
            setForm(emptyDraft())
            setAccess({ role: 'Trabajador', permissions: defaultsFor('Trabajador') })
          }
        }}
      >
        <h2>{editingId ? 'Editar trabajador' : 'Nuevo trabajador'}</h2>
        {issued ? <IssuedKey username={issued.username} password={issued.password} /> : null}
        {error ? <p className="form-error">{error}</p> : null}
        <div className="team-fields">
          <Field label="Nombre">
            <input value={form.name} autoComplete="off" onChange={(event) => set('name', event.target.value)} required />
          </Field>
          <Field label="Apellidos">
            <input value={form.lastName} autoComplete="off" onChange={(event) => set('lastName', event.target.value)} required />
          </Field>
          <Field label="Teléfono">
            <input value={form.phone} inputMode="tel" autoComplete="off" onChange={(event) => set('phone', event.target.value)} required />
          </Field>
          <Field label="Correo">
            <input type="email" value={form.email} autoComplete="off" onChange={(event) => set('email', event.target.value)} required />
          </Field>
          <Field label="Usuario">
            <input value={form.username} autoComplete="off" autoCapitalize="none" onChange={(event) => set('username', event.target.value)} required />
          </Field>
          {editingId ? (
            <Field label="Clave temporal">
              <button
                type="button"
                className="btn btn-ghost"
                disabled={busy}
                onClick={async () => {
                  const worker = state.users.find((item) => item.id === editingId)
                  if (!worker) return
                  const pay = payOf(form)
                  if (!pay) {
                    setError('Revisa los montos. Las comisiones no pueden pasar de 100 %.')
                    return
                  }
                  const password = temporaryPassword()
                  setBusy(true)
                  const message = await updateUser(editingId, {
                    name: form.name,
                    lastName: form.lastName,
                    phone: form.phone,
                    email: form.email,
                    ...pay,
                    username: form.username,
                    role: access.role,
                    permissions: access.permissions,
                    password,
                  })
                  setBusy(false)
                  setError(message ?? '')
                  if (!message) setIssued({ username: form.username.trim(), password })
                }}
              >
                Generar clave temporal
              </button>
            </Field>
          ) : null}
          <Field label="Código de empleado">
            <input className="num" value={code} readOnly />
          </Field>
          <Field label="Rol">
            <select value={access.role} onChange={(event) => setAccess({ role: event.target.value as Role, permissions: defaultsFor(event.target.value as Role) })}>
              <option>Trabajador</option>
              <option>Recepción</option>
              <option>Administrador</option>
            </select>
          </Field>
          <div className="team-pay">
            <h3>Permisos</h3>
            <PermissionEditor value={access.permissions} locked={access.role === 'Administrador'} onChange={(next) => setAccess((current) => ({ ...current, permissions: next }))} />
          </div>
          <div className="team-pay">
            <h3>Pago mensual</h3>
            <div className="team-fields">
              <Field label="Sueldo ordinario (Q)">
                <input className="num" inputMode="decimal" value={form.salary} onChange={(event) => set('salary', event.target.value)} required />
              </Field>
              <Field label="Bonificación decreto 37-2000 (Q)">
                <input className="num" inputMode="decimal" value={form.decree} onChange={(event) => set('decree', event.target.value)} />
              </Field>
              <Field label="Bonificación incentivo (Q)">
                <input className="num" inputMode="decimal" value={form.incentive} placeholder="0" onChange={(event) => set('incentive', event.target.value)} />
              </Field>
              <Field label="Otros (comisiones) %">
                <input className="num" inputMode="decimal" value={form.commissionRate} placeholder="0" onChange={(event) => set('commissionRate', event.target.value)} />
              </Field>
              <Field label="Anticipo sobre sueldos (Q)">
                <input className="num" inputMode="decimal" value={form.advance} placeholder="0" onChange={(event) => set('advance', event.target.value)} />
              </Field>
              <Field label="Otros (gastos de trabajadores) (Q)">
                <input className="num" inputMode="decimal" value={form.workerExpense} placeholder="0" onChange={(event) => set('workerExpense', event.target.value)} />
              </Field>
            </div>
            <PaySlip form={form} />
          </div>
        </div>
        <p className="hint">
          El IGSS lo paga la tienda y no se resta del líquido. La retención IGSS sí se descuenta, al 4.83 % del sueldo ordinario, de la bonificación incentivo y de las comisiones. El decreto 37-2000 no lleva IGSS. Las compras del trabajador en la tienda se descuentan en la planilla, aparte de «Otros (gastos de trabajadores)».
        </p>
        <p className="hint">
          {editingId
            ? 'El código no cambia. Una cita con su usuario, o un grooming cobrado en el punto de venta con su código, suma en su cuenta.'
            : 'Al crearlo se genera una clave temporal. Dásela al trabajador: al entrar tendrá que elegir la suya. El código no cambia: queda en las citas que registra y en el grooming del punto de venta.'}
        </p>
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? 'Guardando…' : editingId ? 'Guardar cambios' : 'Crear trabajador'}
        </button>
        {editingId ? (
          <div className="team-fields">
            <Field label="PIN para firmar comisiones">
              <input className="num" inputMode="numeric" autoComplete="off" maxLength={6} value={pin} placeholder={state.users.find((item) => item.id === editingId)?.pinSet ? 'PIN ya asignado; escribe uno nuevo para cambiarlo' : '3 a 6 números'} onChange={(event) => setPin(event.target.value.replace(/\D/g, '').slice(0, 6))} />
            </Field>
            <button
              type="button"
              className="btn btn-ghost"
              disabled={pin.length < 3}
              onClick={() => {
                void setWorkerPin(editingId, pin).then((problem) => {
                  setPinNote(problem ?? 'PIN guardado. El trabajador lo usa al firmar la ficha de egreso.')
                  if (!problem) setPin('')
                })
              }}
            >
              Guardar PIN
            </button>
            {pinNote ? <p className="hint">{pinNote}</p> : null}
          </div>
        ) : null}
        {editingId ? (
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => {
              setEditingId(null)
              setForm(emptyDraft())
              setAccess({ role: 'Trabajador', permissions: defaultsFor('Trabajador') })
              setError('')
            }}
          >
            Cancelar
          </button>
        ) : null}
      </form>
    </section>
  )
}

function PaySlip({ form }: { form: Draft }) {
  const pay = payOf(form)
  if (!pay) return <p className="hint">Cuando los montos sean válidos, aquí se ve el líquido como en el recibo.</p>
  const base = round2(pay.salary + pay.incentive)
  const retencion = round2(base * PAYROLL_RATES.igssLaboral)
  const patronal = round2(base * PAYROLL_RATES.igssPatronal)
  const gross = round2(pay.salary + pay.bonus + pay.incentive)
  const discounts = round2(retencion + pay.salaryAdvance + pay.workerExpense)
  const net = round2(gross - discounts)
  return (
    <dl className="pay-slip" aria-label="Recibo del trabajador">
      <div>
        <dt>Sueldo ordinario</dt>
        <dd>{money(pay.salary)}</dd>
      </div>
      <div>
        <dt>Bonificación decreto 37-2000</dt>
        <dd>{money(pay.bonus)}</dd>
      </div>
      <div>
        <dt>Bonificación incentivo</dt>
        <dd>{money(pay.incentive)}</dd>
      </div>
      <div>
        <dt>Otros (comisiones)</dt>
        <dd>{pay.commissionRate ? `${pay.commissionRate} % de los servicios del mes` : money(0)}</dd>
      </div>
      <div className="pay-sum">
        <dt>Total de ingresos fijos</dt>
        <dd>{money(gross)}</dd>
      </div>
      <div>
        <dt>IGSS</dt>
        <dd>{money(patronal)}</dd>
      </div>
      <div>
        <dt>Retención IGSS</dt>
        <dd>{money(retencion)}</dd>
      </div>
      <div>
        <dt>Anticipo sobre sueldos</dt>
        <dd>{money(pay.salaryAdvance)}</dd>
      </div>
      <div>
        <dt>Otros (gastos de trabajadores)</dt>
        <dd>{money(pay.workerExpense)}</dd>
      </div>
      <div className="pay-sum">
        <dt>Descuentos del líquido</dt>
        <dd>{money(discounts)}</dd>
      </div>
      <div className="grand">
        <dt>Líquido a recibir</dt>
        <dd>{money(net)}</dd>
      </div>
    </dl>
  )
}
