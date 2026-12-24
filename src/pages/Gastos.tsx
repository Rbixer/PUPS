import { useState } from 'react'
import { Link } from 'react-router-dom'
import { EXPENSE_METHODS } from '../catalog'
import { amountOf, Field, Flash, Metrics, Tabs, Tag } from '../components/ui'
import { count, isoDate, longDate, money, monthTitle, shiftMonth } from '../format'
import {
  areaLabel,
  defaultArea,
  EXPENSE_AREAS,
  EXPENSE_CATEGORIES,
  payFixedCost as payFixedCostOp,
  PETTY_CASH,
  PETTY_REFILL,
  pettyBalance,
  round2,
  UTILITIES,
} from '../ops'
import { useStore } from '../store'
import type { ExpenseArea, ExpenseAuth, FixedCost, Movement } from '../types'

const blankFixed = (): FixedCost => ({ id: '', name: '', category: 'Alquiler', amount: 0, day: 1, active: true, area: 'administrativo' })

function categoryOf(item: Movement) {
  return item.category ?? (item.purchaseId ? 'Compras' : 'Sin categoría')
}

/** Rubro de un egreso: el que se eligió o, en gastos viejos, el que corresponde a su categoría. */
function areaOf(item: Movement): ExpenseArea {
  if (item.area) return item.area
  if (item.purchaseId) return 'venta'
  return defaultArea(item.category ?? '')
}

const isRefill = (item: Movement) => item.category === PETTY_REFILL
/** Internet, agua, luz y móvil se pagan en su propia pestaña. */
const isUtility = (item: FixedCost) => (UTILITIES as readonly string[]).includes(item.category)

/** Gasto fijo del servicio básico, si ya existe. */
function utilityCost(list: FixedCost[], name: string) {
  return list.find((item) => item.category === name && item.active) ?? list.find((item) => item.category === name)
}

export function Gastos() {
  const { state } = useStore()
  const [tab, setTab] = useState<'mes' | 'servicios' | 'chica' | 'fijos' | 'autorizar'>('mes')
  const [cursor, setCursor] = useState(() => isoDate().slice(0, 7))
  const egresos = state.movements.filter((item) => item.type === 'egreso' && item.date.startsWith(cursor) && !isRefill(item))
  const fixed = (state.fixedCosts ?? []).filter((item) => item.active && !isUtility(item))
  const pendingFixed = fixed.filter((item) => !state.movements.some((move) => move.fixedId === item.id && move.period === cursor))
  const total = round2(egresos.reduce((sum, item) => sum + item.amount, 0))
  const petty = pettyBalance(state.movements)
  const pendingAuths = (state.expenseAuths ?? []).filter((item) => item.status === 'pendiente').length
  const utilitiesPaid = UTILITIES.filter((name) => {
    const cost = utilityCost(state.fixedCosts ?? [], name)
    return cost && state.movements.some((move) => move.fixedId === cost.id && move.period === cursor)
  }).length

  return (
    <section className="stack">
      <header className="page-head">
        <div>
          <p className="eyebrow"><Link className="accounting-back" to="/admin/contabilidad">Contabilidad</Link></p>
          <h1>Gastos</h1>
          <p className="lede">Los gastos salen de la caja chica y cada uno lleva su rubro: administrativos, venta o servicio.</p>
        </div>
        <div className="month-switch">
          <button type="button" className="cal-arrow" aria-label="Mes anterior" onClick={() => setCursor((value) => shiftMonth(`${value}-01`, -1).slice(0, 7))}>
            ‹
          </button>
          <strong>{monthTitle(`${cursor}-01`)}</strong>
          <button type="button" className="cal-arrow" aria-label="Mes siguiente" onClick={() => setCursor((value) => shiftMonth(`${value}-01`, 1).slice(0, 7))}>
            ›
          </button>
        </div>
      </header>
      <Metrics
        items={[
          { label: 'Gastos del mes', value: money(total), tone: 'hot', detail: count(egresos.length, 'egreso', 'egresos') },
          { label: 'Caja chica', value: money(petty), tone: petty <= 0 ? 'bad' : undefined, detail: petty <= 0 ? 'Hay que reponerla' : 'Disponible para gastos' },
          { label: 'Servicios pagados', value: `${utilitiesPaid} de ${UTILITIES.length}`, tone: utilitiesPaid < UTILITIES.length ? 'bad' : 'ok', detail: 'Internet, agua, luz y móvil' },
          {
            label: 'Fijos pendientes',
            value: money(round2(pendingFixed.reduce((sum, item) => sum + item.amount, 0))),
            tone: pendingFixed.length ? 'bad' : undefined,
            detail: pendingFixed.map((item) => item.name).join(', ') || 'Al día',
          },
        ]}
      />
      <Tabs
        label="Secciones de gastos"
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'mes', label: 'Gastos del mes' },
          { id: 'servicios', label: 'Pago de servicios', count: UTILITIES.length - utilitiesPaid },
          { id: 'chica', label: 'Caja chica' },
          { id: 'fijos', label: 'Gastos fijos', count: pendingFixed.length },
          { id: 'autorizar', label: 'Autorizar', count: pendingAuths },
        ]}
      />
      {tab === 'mes' ? <MonthExpenses cursor={cursor} egresos={egresos} /> : null}
      {tab === 'servicios' ? <Utilities cursor={cursor} /> : null}
      {tab === 'chica' ? <PettyCash /> : null}
      {tab === 'fijos' ? <FixedCosts cursor={cursor} /> : null}
      {tab === 'autorizar' ? <Authorizations /> : null}
    </section>
  )
}

function Meter({ title, rows, empty }: { title: string; rows: [string, number][]; empty: string }) {
  const peak = Math.max(...rows.map((row) => row[1]), 1)
  return (
    <article className="panel">
      <h2>{title}</h2>
      {rows.length === 0 ? (
        <p className="empty">{empty}</p>
      ) : (
        <div className="meter">
          {rows.map(([label, amount]) => (
            <div key={label} className="meter-row">
              <div>
                <strong>{label}</strong>
                <div className="meter-track" aria-hidden="true">
                  <div className="meter-fill" style={{ width: `${Math.max(4, (amount / peak) * 100)}%` }} />
                </div>
              </div>
              <b className="num">{money(amount)}</b>
            </div>
          ))}
        </div>
      )}
    </article>
  )
}

function sumBy(items: Movement[], key: (item: Movement) => string): [string, number][] {
  const groups = new Map<string, number>()
  for (const item of items) groups.set(key(item), round2((groups.get(key(item)) ?? 0) + item.amount))
  return [...groups.entries()].sort((a, b) => b[1] - a[1])
}

function MonthExpenses({ cursor, egresos }: { cursor: string; egresos: Movement[] }) {
  const { state, addMovement } = useStore()
  const general = state.settings.taxRegime === 'general'
  const [form, setForm] = useState({
    date: isoDate(),
    category: 'Insumos de grooming',
    area: defaultArea('Insumos de grooming'),
    concept: '',
    amount: '',
    method: PETTY_CASH as string,
    notes: '',
    withTax: false,
  })
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const petty = pettyBalance(state.movements)
  const empty = `Sin gastos en ${monthTitle(`${cursor}-01`).toLowerCase()}.`

  return (
    <div className="biz-split">
      <div className="biz-stack">
        <form
          className="ledger biz-form"
          onSubmit={(event) => {
            event.preventDefault()
            const result = addMovement({
              type: 'egreso',
              date: form.date,
              concept: form.concept,
              amount: amountOf(form.amount),
              method: form.method,
              notes: form.notes,
              category: form.category,
              area: form.area,
              ...(form.withTax ? { withTax: true } : {}),
            })
            if (!result.ok) {
              setError(result.error)
              setNotice('')
              return
            }
            setError('')
            setNotice(`Gasto ${result.value.document} registrado en ${form.category}.`)
            setForm({ ...form, concept: '', amount: '', notes: '' })
          }}
        >
          <h2>Registrar gasto</h2>
          <div className="form-pair">
            <Field label="Fecha">
              <input type="date" value={form.date} max={isoDate()} onChange={(event) => setForm({ ...form, date: event.target.value })} required />
            </Field>
            <Field label="Categoría">
              <select value={form.category} onChange={(event) => setForm({ ...form, category: event.target.value, area: defaultArea(event.target.value) })}>
                {EXPENSE_CATEGORIES.map((item) => (
                  <option key={item}>{item}</option>
                ))}
              </select>
            </Field>
          </div>
          <Field label="Concepto">
            <input value={form.concept} onChange={(event) => setForm({ ...form, concept: event.target.value })} required />
          </Field>
          <div className="form-trio">
            <Field label="Monto (Q)">
              <input className="num" inputMode="decimal" value={form.amount} onChange={(event) => setForm({ ...form, amount: event.target.value })} required />
            </Field>
            <Field label="Rubro">
              <select value={form.area} onChange={(event) => setForm({ ...form, area: event.target.value as ExpenseArea })}>
                {EXPENSE_AREAS.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Pagado con">
              <select value={form.method} onChange={(event) => setForm({ ...form, method: event.target.value })}>
                {EXPENSE_METHODS.map((item) => (
                  <option key={item}>{item}</option>
                ))}
              </select>
            </Field>
          </div>
          {form.method === PETTY_CASH ? <p className="hint">En caja chica hay {money(petty)}.</p> : null}
          <Field label="Detalle">
            <input value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })} placeholder="No. de factura, proveedor…" />
          </Field>
          {general ? (
            <label className="check-line">
              <input type="checkbox" checked={form.withTax} onChange={(event) => setForm({ ...form, withTax: event.target.checked })} />
              Factura con IVA (separa el 12 % como crédito fiscal)
            </label>
          ) : null}
          <Flash error={error} notice={notice} />
          <button type="submit" className="btn btn-primary">
            Registrar gasto
          </button>
        </form>
        <Meter title="Por rubro" rows={sumBy(egresos, (item) => areaLabel(areaOf(item)))} empty={empty} />
        <Meter title="Por categoría" rows={sumBy(egresos, categoryOf)} empty={empty} />
      </div>
      <div className="ledger">
        <header className="module-bar">
          <h2>Egresos del mes</h2>
          <span>{egresos.length}</span>
        </header>
        {egresos.length === 0 ? (
          <p className="empty empty-inset">Sin egresos este mes.</p>
        ) : (
          <div className="table-wrap">
            <table className="biz-table">
              <thead>
                <tr>
                  <th>Concepto</th>
                  <th>Rubro</th>
                  <th className="num">Monto</th>
                </tr>
              </thead>
              <tbody>
                {egresos.map((item) => (
                  <tr key={item.id}>
                    <td>
                      <strong>{item.concept}</strong>
                      <small>
                        {item.document} · {longDate(item.date)} · {item.method} · {categoryOf(item)}
                        {item.expenseAuthId ? ` · Código ${state.expenseAuths?.find((auth) => auth.id === item.expenseAuthId)?.code ?? ''}` : ''}
                      </small>
                    </td>
                    <td>
                      <Tag tone={item.fixedId ? 'info' : 'mute'}>{areaLabel(areaOf(item))}</Tag>
                    </td>
                    <td className="num hot-text">{money(item.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}

function Utilities({ cursor }: { cursor: string }) {
  const { state, saveFixedCost, payFixedCost } = useStore()
  const list = state.fixedCosts ?? []
  const today = isoDate()
  const [amounts, setAmounts] = useState<Record<string, string>>({})
  const [methods, setMethods] = useState<Record<string, string>>({})
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  function pay(name: string) {
    const amount = amountOf(amounts[name] ?? '')
    if (!Number.isFinite(amount) || amount <= 0) {
      setError(`Escribe cuánto vino el recibo de ${name.toLowerCase()}.`)
      setNotice('')
      return
    }
    const method = methods[name] ?? PETTY_CASH
    let cost = utilityCost(list, name)
    const draft: FixedCost = { ...(cost ?? { id: 'nuevo', day: 10 }), name: cost?.name ?? name, category: name, amount, active: true, area: cost?.area ?? 'administrativo' }
    const check = payFixedCostOp({ ...state, fixedCosts: [draft, ...list.filter((item) => item.id !== draft.id)] }, { fixedId: draft.id, period: cursor, amount, method, date: today })
    if (!check.ok) {
      setError(check.error)
      setNotice('')
      return
    }
    if (!cost || !cost.active) {
      const saved = saveFixedCost(cost ? draft : { ...draft, id: '' })
      if (!saved.ok) {
        setError(saved.error)
        setNotice('')
        return
      }
      cost = saved.value
    }
    const result = payFixedCost({ fixedId: cost.id, period: cursor, amount, method, date: today })
    if (!result.ok) {
      setError(result.error)
      setNotice('')
      return
    }
    setError('')
    setNotice(`${name} de ${monthTitle(`${cursor}-01`).toLowerCase()} pagado con ${result.value.document}.`)
    setAmounts({ ...amounts, [name]: '' })
  }

  return (
    <div className="ledger">
      <header className="module-bar">
        <h2>Pago de servicios · {monthTitle(`${cursor}-01`)}</h2>
        <span>{money(pettyBalance(state.movements))} en caja chica</span>
      </header>
      <p className="section-note">Cada recibo cambia de mes a mes: anota el monto que vino y págalo. Quedan en el rubro administrativo.</p>
      <Flash error={error} notice={notice} />
      <div className="table-wrap">
        <table className="biz-table">
          <thead>
            <tr>
              <th>Servicio</th>
              <th>Estado</th>
              <th className="num">Monto</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {UTILITIES.map((name) => {
              const cost = utilityCost(list, name)
              const paid = cost ? state.movements.find((move) => move.fixedId === cost.id && move.period === cursor) : undefined
              const last = cost
                ? state.movements.filter((move) => move.fixedId === cost.id).sort((a, b) => (b.period ?? '').localeCompare(a.period ?? ''))[0]
                : undefined
              return (
                <tr key={name}>
                  <td>
                    <strong>{name}</strong>
                    <small>
                      {paid
                        ? `${longDate(paid.date)} · ${paid.method}`
                        : last
                          ? `Último: ${money(last.amount)} en ${monthTitle(`${last.period}-01`).toLowerCase()}`
                          : 'Sin pagos registrados'}
                    </small>
                  </td>
                  <td>{paid ? <Tag tone="ok">Pagado {paid.document}</Tag> : <Tag tone="warn">Pendiente</Tag>}</td>
                  <td className="num">
                    {paid ? (
                      money(paid.amount)
                    ) : (
                      <input
                        className="num"
                        inputMode="decimal"
                        aria-label={`Monto de ${name}`}
                        placeholder={last ? String(last.amount) : 'Q'}
                        value={amounts[name] ?? ''}
                        onChange={(event) => setAmounts({ ...amounts, [name]: event.target.value })}
                        style={{ width: 110 }}
                      />
                    )}
                  </td>
                  <td>
                    {paid ? null : (
                      <div className="row-actions">
                        <select value={methods[name] ?? PETTY_CASH} onChange={(event) => setMethods({ ...methods, [name]: event.target.value })} aria-label={`Cómo se pagó ${name}`}>
                          {EXPENSE_METHODS.map((option) => (
                            <option key={option}>{option}</option>
                          ))}
                        </select>
                        <button type="button" className="btn btn-primary btn-sm" onClick={() => pay(name)}>
                          Pagar
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function PettyCash() {
  const { state, addMovement } = useStore()
  const balance = pettyBalance(state.movements)
  const moves = state.movements
    .filter((item) => item.type === 'egreso' && (isRefill(item) || item.method === PETTY_CASH))
    .sort((a, b) => b.date.localeCompare(a.date) || b.document.localeCompare(a.document))
    .slice(0, 60)
  const [form, setForm] = useState({ date: isoDate(), amount: '', method: 'Efectivo', notes: '' })
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  return (
    <div className="biz-split">
      <form
        className="ledger biz-form"
        onSubmit={(event) => {
          event.preventDefault()
          const result = addMovement({
            type: 'egreso',
            date: form.date,
            concept: 'Reposición de caja chica',
            amount: amountOf(form.amount),
            method: form.method,
            notes: form.notes,
            category: PETTY_REFILL,
          })
          if (!result.ok) {
            setError(result.error)
            setNotice('')
            return
          }
          setError('')
          setNotice(`Caja chica repuesta con ${money(result.value.amount)}.`)
          setForm({ ...form, amount: '', notes: '' })
        }}
      >
        <h2>Reponer caja chica</h2>
        <p className="hint">
          Hay {money(balance)}. Reponer no es un gasto: pasa dinero de la caja o del banco a la caja chica. El gasto se registra cuando se paga algo con ella.
        </p>
        <div className="form-trio">
          <Field label="Fecha">
            <input type="date" value={form.date} max={isoDate()} onChange={(event) => setForm({ ...form, date: event.target.value })} required />
          </Field>
          <Field label="Monto (Q)">
            <input className="num" inputMode="decimal" value={form.amount} onChange={(event) => setForm({ ...form, amount: event.target.value })} required />
          </Field>
          <Field label="Sale de">
            <select value={form.method} onChange={(event) => setForm({ ...form, method: event.target.value })}>
              <option value="Efectivo">Efectivo de la caja</option>
              <option value="Transferencia">Banco</option>
            </select>
          </Field>
        </div>
        <Field label="Nota">
          <input value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })} placeholder="Opcional" />
        </Field>
        <Flash error={error} notice={notice} />
        <button type="submit" className="btn btn-primary">
          Reponer
        </button>
      </form>
      <div className="ledger">
        <header className="module-bar">
          <h2>Movimientos de caja chica</h2>
          <span>{money(balance)}</span>
        </header>
        {moves.length === 0 ? (
          <p className="empty empty-inset">Todavía no hay movimientos. Empieza reponiendo la caja chica con el fondo que manejan.</p>
        ) : (
          <div className="table-wrap">
            <table className="biz-table">
              <tbody>
                {moves.map((item) => (
                  <tr key={item.id}>
                    <td>
                      <strong>{item.concept}</strong>
                      <small>
                        {item.document} · {longDate(item.date)}
                        {isRefill(item) ? ` · desde ${item.method === 'Efectivo' ? 'la caja' : 'el banco'}` : ` · ${areaLabel(areaOf(item))}`}
                      </small>
                    </td>
                    <td className={`num ${isRefill(item) ? 'ok-text' : 'hot-text'}`}>
                      {isRefill(item) ? '+' : '−'} {money(item.amount)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}

function FixedCosts({ cursor }: { cursor: string }) {
  const { state, saveFixedCost, payFixedCost } = useStore()
  const list = (state.fixedCosts ?? []).filter((item) => !isUtility(item))
  const [form, setForm] = useState<FixedCost>(blankFixed)
  const [amountText, setAmountText] = useState('')
  const [methods, setMethods] = useState<Record<string, string>>({})
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const editing = list.some((item) => item.id === form.id)
  const today = isoDate()

  return (
    <div className="biz-split">
      <form
        className="ledger biz-form"
        onSubmit={(event) => {
          event.preventDefault()
          const result = saveFixedCost({ ...form, amount: amountOf(amountText) })
          if (!result.ok) {
            setError(result.error)
            setNotice('')
            return
          }
          setError('')
          setNotice(editing ? 'Gasto fijo actualizado.' : `${result.value.name} agregado.`)
          setForm(blankFixed())
          setAmountText('')
        }}
      >
        <h2>{editing ? 'Editar gasto fijo' : 'Nuevo gasto fijo'}</h2>
        <Field label="Nombre">
          <input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="Alquiler del local, contador…" required />
        </Field>
        <div className="form-trio">
          <Field label="Categoría">
            <select value={form.category} onChange={(event) => setForm({ ...form, category: event.target.value, area: defaultArea(event.target.value) })}>
              {EXPENSE_CATEGORIES.filter((item) => !(UTILITIES as readonly string[]).includes(item)).map((item) => (
                <option key={item}>{item}</option>
              ))}
            </select>
          </Field>
          <Field label="Monto (Q)">
            <input className="num" inputMode="decimal" value={amountText} onChange={(event) => setAmountText(event.target.value)} required />
          </Field>
          <Field label="Vence el día">
            <input className="num" type="number" min={1} max={28} value={form.day} onChange={(event) => setForm({ ...form, day: Number(event.target.value) })} />
          </Field>
        </div>
        <Field label="Rubro">
          <select value={form.area ?? defaultArea(form.category)} onChange={(event) => setForm({ ...form, area: event.target.value as ExpenseArea })}>
            {EXPENSE_AREAS.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
        </Field>
        <label className="check-line">
          <input type="checkbox" checked={form.active} onChange={(event) => setForm({ ...form, active: event.target.checked })} />
          Activo cada mes
        </label>
        {state.settings.taxRegime === 'general' ? (
          <label className="check-line">
            <input type="checkbox" checked={form.withTax === true} onChange={(event) => setForm({ ...form, withTax: event.target.checked || undefined })} />
            Llega con factura con IVA
          </label>
        ) : null}
        <Flash error={error} notice={notice} />
        <div className="overlay-actions">
          {editing ? (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                setForm(blankFixed())
                setAmountText('')
              }}
            >
              Cancelar
            </button>
          ) : null}
          <button type="submit" className="btn btn-primary">
            {editing ? 'Guardar cambios' : 'Agregar gasto fijo'}
          </button>
        </div>
      </form>
      <div className="ledger">
        <header className="module-bar">
          <h2>{monthTitle(`${cursor}-01`)}</h2>
          <span>{list.length} fijos</span>
        </header>
        {list.length === 0 ? (
          <p className="empty empty-inset">Agrega el alquiler y lo que se paga cada mes. Internet, agua, luz y móvil se pagan en Pago de servicios.</p>
        ) : (
          <div className="table-wrap">
            <table className="biz-table">
              <thead>
                <tr>
                  <th>Gasto</th>
                  <th className="num">Monto</th>
                  <th>Estado</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {list.map((item) => {
                  const paid = state.movements.find((move) => move.fixedId === item.id && move.period === cursor)
                  const due = `${cursor}-${String(item.day).padStart(2, '0')}`
                  const method = methods[item.id] ?? PETTY_CASH
                  return (
                    <tr key={item.id}>
                      <td>
                        <button
                          type="button"
                          className="linkish"
                          onClick={() => {
                            setForm(item)
                            setAmountText(String(item.amount))
                          }}
                        >
                          {item.name}
                        </button>
                        <small>
                          {item.category} · {areaLabel(item.area ?? defaultArea(item.category))} · día {item.day}
                          {item.active ? '' : ' · inactivo'}
                        </small>
                      </td>
                      <td className="num">{money(item.amount)}</td>
                      <td>
                        {paid ? (
                          <Tag tone="ok">Pagado {paid.document}</Tag>
                        ) : !item.active ? (
                          <Tag tone="mute">Inactivo</Tag>
                        ) : due < today ? (
                          <Tag tone="bad">Vencido</Tag>
                        ) : (
                          <Tag tone="warn">Vence {longDate(due)}</Tag>
                        )}
                      </td>
                      <td>
                        {!paid && item.active ? (
                          <div className="row-actions">
                            <select value={method} onChange={(event) => setMethods({ ...methods, [item.id]: event.target.value })} aria-label="Método de pago">
                              {EXPENSE_METHODS.map((option) => (
                                <option key={option}>{option}</option>
                              ))}
                            </select>
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              onClick={() => {
                                const result = payFixedCost({ fixedId: item.id, period: cursor, amount: item.amount, method, date: today })
                                if (!result.ok) {
                                  setError(result.error)
                                  setNotice('')
                                  return
                                }
                                setError('')
                                setNotice(`${item.name} pagado con ${result.value.document}.`)
                              }}
                            >
                              Pagar
                            </button>
                          </div>
                        ) : null}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}

const AUTH_ORDER: Record<ExpenseAuth['status'], number> = { pendiente: 0, usado: 1, anulado: 2 }

function Authorizations() {
  const { state, issueExpenseAuth, cancelExpenseAuth } = useStore()
  const [form, setForm] = useState({ concept: '', amount: '', category: 'Otros gastos', area: defaultArea('Otros gastos') as ExpenseArea })
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [issued, setIssued] = useState<ExpenseAuth | null>(null)
  const list = [...(state.expenseAuths ?? [])].sort((a, b) => AUTH_ORDER[a.status] - AUTH_ORDER[b.status] || b.createdAt.localeCompare(a.createdAt))

  async function copy(code: string) {
    try {
      await navigator.clipboard.writeText(code)
      setNotice('Código copiado.')
      setError('')
    } catch {
      setNotice('El código quedó en pantalla para copiarlo.')
      setError('')
    }
  }

  return (
    <div className="biz-split">
      <form
        className="ledger biz-form"
        onSubmit={(event) => {
          event.preventDefault()
          const result = issueExpenseAuth({
            concept: form.concept,
            amount: amountOf(form.amount),
            category: form.category,
            area: form.area,
          })
          if (!result.ok) {
            setError(result.error)
            setNotice('')
            setIssued(null)
            return
          }
          setError('')
          setNotice('Dile este código a quien va a hacer el gasto. Sirve una sola vez.')
          setIssued(result.value)
          setForm({ ...form, concept: '', amount: '' })
        }}
      >
        <h2>Autorizar un gasto</h2>
        <p className="hint">
          El código se lo das a quien va a comprar. Esa persona lo escribe en <Link to="/admin/reportar-gasto">Reportar gasto</Link> y el gasto queda en la caja, sin pasar de este monto.
        </p>
        <Field label="Para qué es">
          <input value={form.concept} onChange={(event) => setForm({ ...form, concept: event.target.value })} placeholder="Comida del equipo, hielo, shampoo…" required />
        </Field>
        <div className="form-pair">
          <Field label="Monto máximo (Q)">
            <input className="num" inputMode="decimal" value={form.amount} onChange={(event) => setForm({ ...form, amount: event.target.value })} required />
          </Field>
          <Field label="Categoría">
            <select value={form.category} onChange={(event) => setForm({ ...form, category: event.target.value, area: defaultArea(event.target.value) })}>
              {EXPENSE_CATEGORIES.map((item) => (
                <option key={item}>{item}</option>
              ))}
            </select>
          </Field>
        </div>
        <Field label="Rubro">
          <select value={form.area} onChange={(event) => setForm({ ...form, area: event.target.value as ExpenseArea })}>
            {EXPENSE_AREAS.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
        </Field>
        <Flash error={error} notice={issued ? '' : notice} />
        {issued ? (
          <div className="expense-code" role="status">
            <span>Código de autorización</span>
            <b>{issued.code}</b>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void copy(issued.code)}>
              Copiar código
            </button>
            {notice ? <small>{notice}</small> : null}
          </div>
        ) : null}
        <button type="submit" className="btn btn-primary">
          Generar código
        </button>
      </form>
      <div className="ledger">
        <header className="module-bar">
          <h2>Códigos</h2>
          <span>{list.length}</span>
        </header>
        {list.length === 0 ? (
          <p className="empty empty-inset">Todavía no hay códigos. Autoriza un gasto y comparte el código.</p>
        ) : (
          <div className="table-wrap">
            <table className="biz-table">
              <thead>
                <tr>
                  <th>Código</th>
                  <th>Para qué</th>
                  <th className="num">Tope</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {list.map((item) => {
                  const movement = state.movements.find((move) => move.id === item.movementId)
                  const who = state.users.find((user) => user.id === item.usedBy)?.name
                  return (
                    <tr key={item.id}>
                      <td>
                        <strong>{item.code}</strong>
                        <small>{areaLabel(item.area)} · {item.category}</small>
                      </td>
                      <td>
                        {item.concept}
                        {item.status === 'usado' ? (
                          <small>
                            Reportó {money(item.reportedAmount ?? movement?.amount ?? 0)}
                            {movement ? ` · ${movement.document}` : ''}
                            {who ? ` · ${who}` : ''}
                          </small>
                        ) : null}
                      </td>
                      <td className="num">{money(item.amount)}</td>
                      <td>
                        {item.status === 'pendiente' ? (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => {
                              if (!window.confirm(`¿Anular el código ${item.code}? Ya no se podrá reportar ese gasto.`)) return
                              const result = cancelExpenseAuth(item.id)
                              if (!result.ok) {
                                setError(result.error)
                                setNotice('')
                                return
                              }
                              setError('')
                              setNotice(`El código ${item.code} quedó anulado.`)
                              if (issued?.id === item.id) setIssued(null)
                            }}
                          >
                            Anular
                          </button>
                        ) : (
                          <Tag tone={item.status === 'usado' ? 'ok' : 'mute'}>{item.status === 'usado' ? 'Reportado' : 'Anulado'}</Tag>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}
