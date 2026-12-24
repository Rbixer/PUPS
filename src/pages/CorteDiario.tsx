import { useState, type ChangeEvent } from 'react'
import { EXPENSE_METHODS } from '../catalog'
import { dailyCutFigures } from '../dailyCut'
import { amountOf, Field, Flash, Tag } from '../components/ui'
import { dailyCutPdf, loadJpeg, saveConstanciaPdf, settlementPdf } from '../constanciaPdf'
import { addDays, isoDate, longDate, money } from '../format'
import { shrinkImage } from '../image'
import { twoDepositAccounts } from '../closePdf'
import { EXPENSE_CATEGORIES, pendingSettlement, periodTotals, round2, type PendingSettlement } from '../ops'
import { useStore } from '../store'
import type { DepositSettlement } from '../types'

const isPdfFile = (value: string) => value.startsWith('data:application/pdf') || /\.pdf($|\?)/i.test(value)

function readDataUrl(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

function printSheet(className: string) {
  document.body.classList.add(className)
  const finish = () => {
    document.body.classList.remove(className)
    window.removeEventListener('afterprint', finish)
  }
  window.addEventListener('afterprint', finish)
  window.print()
}

/** Corte diario: la planilla «Tipo de cuadre» armada sola con lo que registró la plataforma, lista para el administrador. */
export function CorteDiario() {
  const { state, currentUser } = useStore()
  const [date, setDate] = useState(isoDate())
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const cut = dailyCutFigures(state, date)
  const ordered = [...(state.cashCloses ?? [])].sort((a, b) => a.date.localeCompare(b.date))
  const number = cut.close ? ordered.findIndex((item) => item.id === cut.close!.id) + 1 : ordered.length + 1
  const who = state.users.find((user) => user.id === cut.close?.closedBy)?.name || currentUser?.name || ''

  async function download() {
    try {
      const logo = await loadJpeg('/logo.png')
      const pdf = dailyCutPdf({
        cut,
        number: String(number).padStart(2, '0'),
        responsable: who,
        recibe: 'Monica Martinez',
        logo,
        accounts: twoDepositAccounts(state.settings.bankAccounts ?? []),
      })
      const result = await saveConstanciaPdf(pdf, `corte-diario-${date}.pdf`)
      if (result !== 'cancel') setNotice(result === 'shared' ? 'El corte diario quedó listo para compartir.' : 'El corte diario quedó descargado.')
      setError('')
    } catch {
      setError('No se pudo armar el PDF del corte diario.')
    }
  }

  const rows: { label: string; value: string; tone?: 'strong' | 'bad' | 'final' }[] = [
    { label: 'Efectivo', value: money(cut.efectivo) },
    { label: 'Tarjetas / transferencias', value: money(cut.tarjetasTransferencias) },
    { label: 'Total ventas', value: money(cut.totalVentas), tone: 'strong' },
    ...(cut.otrosEfectivo ? [{ label: 'Otros ingresos en efectivo (aportes, préstamos)', value: money(cut.otrosEfectivo) }] : []),
    { label: 'Gastos pagados en efectivo', value: `− ${money(cut.gastos)}`, tone: 'bad' as const },
    { label: 'Total efectivo', value: money(cut.totalEfectivo), tone: 'strong' },
    { label: 'Total a líquido a depositar', value: money(cut.liquido), tone: 'final' },
  ]

  return (
    <section className="stack">
      <header className="page-head no-print">
        <div>
          <p className="eyebrow">Ventas y caja</p>
          <h2 className="tab-title">Corte diario</h2>
          <p className="lede">La planilla del día se arma sola con los cobros, los gastos y el corte que ya están en la plataforma. Elige el día, descarga el PDF o imprímela para el administrador.</p>
        </div>
        <label className="field">
          <span>Día</span>
          <input type="date" value={date} max={isoDate()} onChange={(event) => setDate(event.target.value || isoDate())} />
        </label>
      </header>

      <div className="row-actions no-print">
        <button type="button" className="btn btn-primary" onClick={download}>
          Descargar PDF
        </button>
        <button type="button" className="btn btn-ghost" onClick={() => printSheet('cut-print')}>
          Imprimir
        </button>
        {cut.close ? <Tag tone="ok">Corte cerrado</Tag> : <Tag tone="warn">Sin cerrar</Tag>}
      </div>
      <Flash error={error} notice={notice} />

      <article className="cut-sheet" aria-label={`Corte diario del ${longDate(date)}`}>
        <header className="cut-mast">
          <img src="/logo.png" alt="PUP'S Pet Shop y Grooming" />
          <div>
            <p>PUP'S · Pet Shop y Grooming</p>
            <h3>Corte diario</h3>
            <span>{longDate(date)}</span>
          </div>
          <div className="cut-mast-side">
            <strong>No. {String(number).padStart(2, '0')}</strong>
            <span>{cut.close ? 'Corte cerrado' : 'Sin cerrar'}</span>
          </div>
        </header>

        <div className="cut-hero">
          <div>
            <span>Total a líquido a depositar</span>
            <small>Efectivo del día menos los gastos pagados en efectivo</small>
          </div>
          <strong>{money(cut.liquido)}</strong>
        </div>

        <div className="cut-tiles">
          {[
            ['Servicios', cut.servicios],
            ['Ventas', cut.ventas],
            ['Domicilios', cut.domicilios],
            ['Hospedaje', cut.hospedaje],
          ].map(([label, value]) => (
            <div key={label}>
              <strong>{value}</strong>
              <span>{label}</span>
            </div>
          ))}
        </div>

        <table className="cut-table">
          <thead>
            <tr>
              <th>Tipo de cuadre</th>
              <th>Total</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.label} className={row.tone ? `cut-${row.tone}` : undefined}>
                <td>{row.label}</td>
                <td>{row.value}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <div className="cut-expenses">
          <h4>Detalle de gastos</h4>
          {cut.expenses.length ? (
            <ul>
              {cut.expenses.map((item, index) => (
                <li key={index}>
                  <span>
                    {item.concept}
                    {item.cash ? '' : <em> · {item.method.toLocaleLowerCase('es')}, no resta</em>}
                  </span>
                  <b>{money(item.amount)}</b>
                </li>
              ))}
            </ul>
          ) : (
            <p>Sin gastos este día.</p>
          )}
          {cut.close ? (
            <p className="cut-count">
              Conteo de caja: {money(cut.close.counted)} contados de {money(cut.close.expected)} esperados
              {cut.close.difference === 0 ? ' (cuadró exacto).' : cut.close.difference > 0 ? ` (sobran ${money(cut.close.difference)}).` : ` (faltan ${money(-cut.close.difference)}).`}
            </p>
          ) : null}
        </div>

        <footer className="cut-sign">
          <div>
            <span className="cut-line">{who}</span>
            <small>Entrega</small>
          </div>
          <div>
            <span className="cut-line">Monica Martinez</span>
            <small>Recibe</small>
          </div>
        </footer>
      </article>

      <DailyExpensesPanel />
    </section>
  )
}

/** Gastos que se repiten todos los días: plantillas que se registran en un toque como un egreso de hoy. */
function DailyExpensesPanel() {
  const { state, allows, saveDailyExpense, payDailyExpense } = useStore()
  const today = isoDate()
  const templates = state.dailyExpenses ?? []
  const closed = (state.cashCloses ?? []).some((item) => (item.from ?? item.date) <= today && today <= item.date)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [amounts, setAmounts] = useState<Record<string, string>>({})
  const [methods, setMethods] = useState<Record<string, string>>({})
  const [form, setForm] = useState({ name: '', amount: '', method: 'Efectivo', category: 'Otros gastos' })
  const canManage = allows('gastos')
  const paidToday = (id: string) => state.movements.find((item) => item.dailyId === id && item.date === today && item.type === 'egreso')
  const active = templates.filter((item) => item.active)

  function pay(id: string) {
    const template = templates.find((item) => item.id === id)
    if (!template) return
    const amount = amountOf(amounts[id] ?? String(template.amount))
    const result = payDailyExpense({ dailyId: id, amount, method: methods[id] || template.method })
    if (!result.ok) {
      setError(result.error)
      setNotice('')
      return
    }
    setError('')
    setNotice(`${template.name}: ${money(result.value.amount)} registrado${result.value.method === 'Efectivo' ? '. Bajó el efectivo del corte.' : '. No baja el efectivo de la gaveta.'}`)
  }

  function add(event: React.FormEvent) {
    event.preventDefault()
    const result = saveDailyExpense({ id: '', name: form.name, amount: amountOf(form.amount), method: form.method, category: form.category, active: true })
    if (!result.ok) {
      setError(result.error)
      setNotice('')
      return
    }
    setError('')
    setNotice(`${result.value.name} quedó en los gastos fijos del día.`)
    setForm({ name: '', amount: '', method: 'Efectivo', category: 'Otros gastos' })
  }

  return (
    <div className="ledger no-print">
      <header className="module-bar">
        <h2>Gastos fijos del día</h2>
        <span>{longDate(today)}</span>
      </header>
      <p className="section-note">
        Los gastos que se pagan cada día. Se registran de hoy, una sola vez por gasto, y entran al corte. Si se pagan en efectivo bajan el efectivo de la gaveta; con tarjeta, transferencia o caja chica no.
      </p>
      {closed ? <p className="hint">La caja de hoy ya se cerró. Los gastos nuevos se registran mañana.</p> : null}
      {active.length ? (
        <div className="table-wrap">
          <table className="biz-table">
            <thead>
              <tr>
                <th>Gasto</th>
                <th className="num">Monto (tope Q)</th>
                <th>Pago</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {active.map((item) => {
                const done = paidToday(item.id)
                return (
                  <tr key={item.id}>
                    <td>
                      <strong>{item.name}</strong>
                      <small>{item.category}</small>
                    </td>
                    <td className="num">
                      {done ? (
                        money(done.amount)
                      ) : (
                        <input
                          className="num cut-amount"
                          inputMode="decimal"
                          aria-label={`Monto de ${item.name}`}
                          value={amounts[item.id] ?? String(item.amount)}
                          onChange={(event) => setAmounts({ ...amounts, [item.id]: event.target.value })}
                        />
                      )}
                    </td>
                    <td>
                      {done ? (
                        done.method
                      ) : (
                        <select aria-label={`Pago de ${item.name}`} value={methods[item.id] || item.method} onChange={(event) => setMethods({ ...methods, [item.id]: event.target.value })}>
                          {EXPENSE_METHODS.map((method) => (
                            <option key={method}>{method}</option>
                          ))}
                        </select>
                      )}
                    </td>
                    <td>
                      <div className="row-actions">
                      {done ? (
                        <Tag tone="ok">Registrado hoy</Tag>
                      ) : (
                        <button type="button" className="btn btn-primary btn-sm" disabled={closed} onClick={() => pay(item.id)}>
                          Registrar hoy
                        </button>
                      )}
                      {canManage ? (
                        <button
                          type="button"
                          className="text-btn"
                          onClick={() => {
                            const result = saveDailyExpense({ ...item, active: false })
                            setError(result.ok ? '' : result.error)
                            setNotice(result.ok ? `${item.name} ya no aparece.` : '')
                          }}
                        >
                          Quitar
                        </button>
                      ) : null}
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="empty-note">Todavía no hay gastos fijos del día. {canManage ? 'Agrega el primero abajo.' : 'Quien maneja los gastos los puede agregar.'}</p>
      )}
      <Flash error={error} notice={notice} />
      {canManage ? (
        <form className="biz-form" onSubmit={add}>
          <div className="form-pair">
            <Field label="Gasto de cada día">
              <input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="Ej. Almuerzo del personal" required />
            </Field>
            <Field label="Monto habitual (Q)">
              <input className="num" inputMode="decimal" value={form.amount} onChange={(event) => setForm({ ...form, amount: event.target.value })} required />
            </Field>
            <Field label="Se paga con">
              <select value={form.method} onChange={(event) => setForm({ ...form, method: event.target.value })}>
                {EXPENSE_METHODS.map((method) => (
                  <option key={method}>{method}</option>
                ))}
              </select>
            </Field>
            <Field label="Categoría">
              <select value={form.category} onChange={(event) => setForm({ ...form, category: event.target.value })}>
                {EXPENSE_CATEGORIES.map((category) => (
                  <option key={category}>{category}</option>
                ))}
              </select>
            </Field>
          </div>
          <button type="submit" className="btn btn-ghost">
            Agregar gasto fijo del día
          </button>
        </form>
      ) : null}
    </div>
  )
}

type SlipForm = { accountId: string; reference: string; amount: string; photo: string }

/** Cuadre de depósito: junta varios días cerrados, se deposita una sola vez y el cuadre queda guardado. */
export /** Acumulado administrativo de servicios y ventas, por día, semana o mes. */
function AccumulatedView({ pending }: { pending: PendingSettlement }) {
  const [kind, setKind] = useState<'day' | 'week' | 'month'>('day')
  const rows = periodTotals(pending.days, pending.opening, kind)
  const label = (start: string) => {
    if (kind === 'day') return longDate(start)
    if (kind === 'week') return `Semana del ${longDate(start)}`
    const name = new Date(`${start}T12:00:00`).toLocaleDateString('es-GT', { month: 'long', year: 'numeric' })
    return name.charAt(0).toUpperCase() + name.slice(1)
  }
  const part = (amount: number, qty: number) => (qty || amount ? `${money(amount)} · ${qty}` : '—')
  return (
    <div className="accumulated">
      <header className="module-bar">
        <h3>Acumulado de servicios y ventas</h3>
        <div className="row-actions">
          {(['day', 'week', 'month'] as const).map((item) => (
            <button key={item} type="button" className={`btn btn-sm ${kind === item ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setKind(item)}>
              {item === 'day' ? 'Por día' : item === 'week' ? 'Por semana' : 'Por mes'}
            </button>
          ))}
        </div>
      </header>
      <div className="table-wrap">
        <table className="biz-table">
          <thead>
            <tr>
              <th>Periodo</th>
              <th className="num">Servicios</th>
              <th className="num">Ventas</th>
              <th className="num">Domicilios · cant.</th>
              <th className="num">Hospedaje · cant.</th>
              <th className="num">Acum. servicios</th>
              <th className="num">Acum. ventas</th>
            </tr>
          </thead>
          <tbody>
            {pending.opening ? (
              <tr>
                <td>Saldo inicial</td>
                <td className="num">{money(pending.opening.servicios)}</td>
                <td className="num">{money(pending.opening.ventas)}</td>
                <td className="num">—</td>
                <td className="num">—</td>
                <td className="num">{money(pending.opening.servicios)}</td>
                <td className="num">{money(pending.opening.ventas)}</td>
              </tr>
            ) : null}
            {rows.map((row) => (
              <tr key={row.start}>
                <td>{label(row.start)}</td>
                <td className="num">{money(row.servicios)}</td>
                <td className="num">{money(row.ventas)}</td>
                <td className="num">{part(row.domicilios, row.domiciliosQty)}</td>
                <td className="num">{part(row.hospedaje, row.hospedajeQty)}</td>
                <td className="num">{money(row.accServicios)}</td>
                <td className="num">{money(row.accVentas)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="section-note">Domicilios y hospedaje ya están dentro de servicios y ventas; aquí solo se separan para verlos aparte.</p>
    </div>
  )
}

export function CuadreDeposito() {
  const { state, allows, createSettlement } = useStore()
  const today = isoDate()
  const [to, setTo] = useState(today)
  const [note, setNote] = useState('')
  const [slip, setSlip] = useState<SlipForm>({ accountId: '', reference: '', amount: '', photo: '' })
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const pending = pendingSettlement(state, to)
  const accounts = (state.settings.bankAccounts ?? []).filter((item) => item.active)
  const names = new Map(state.users.map((user) => [user.id, user.name]))
  const settlements = [...(state.settlements ?? [])].sort((a, b) => b.number - a.number)
  const toDeposit = Math.max(0, pending.toDeposit)
  const totalServ = round2((pending.opening?.servicios ?? 0) + pending.days.reduce((sum, day) => sum + (day.servicios ?? 0), 0))
  const totalVent = round2((pending.opening?.ventas ?? 0) + pending.days.reduce((sum, day) => sum + (day.ventas ?? 0), 0))
  const typed = slip.amount.trim() === '' ? toDeposit : amountOf(slip.amount)
  const amount = Number.isFinite(typed) ? round2(typed) : 0
  const gap = round2(pending.toDeposit - amount)
  const firstOpen = pending.open[0]
  const lastClosed = firstOpen ? addDays(firstOpen, -1) : to
  const canSave = allows('corte') || allows('corte_depositos')

  async function onPhoto(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    const pdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name)
    if (!pdf && !file.type.startsWith('image/')) {
      setError('La boleta se carga como foto (JPG o PNG) o como PDF.')
      return
    }
    if (pdf && file.size > 4 * 1024 * 1024) {
      setError('El PDF pesa más de 4 MB. Usa uno más liviano o toma una foto.')
      return
    }
    try {
      setSlip((current) => ({ ...current, photo: '' }))
      const photo = pdf ? await readDataUrl(file) : await shrinkImage(file, 1400, 0.8)
      setSlip((current) => ({ ...current, photo }))
      setError('')
    } catch {
      setError('No se pudo leer esa foto. Prueba con otra.')
    }
  }

  function save(event: React.FormEvent) {
    event.preventDefault()
    const result = createSettlement({
      to,
      note,
      slips: [{ accountId: slip.accountId || (accounts.length === 1 ? accounts[0].id : ''), reference: slip.reference, amount, photo: slip.photo || undefined }],
    })
    if (!result.ok) {
      setError(result.error)
      setNotice('')
      return
    }
    setError('')
    setNotice(`Cuadre ${String(result.value.number).padStart(2, '0')} guardado: ${money(result.value.deposited)} depositados de ${longDate(result.value.from)} a ${longDate(result.value.to)}.`)
    setNote('')
    setSlip({ accountId: '', reference: '', amount: '', photo: '' })
  }

  async function pdf(item: DepositSettlement) {
    try {
      const logo = await loadJpeg('/logo.png')
      const bytes = settlementPdf({
        settlement: item,
        deposits: (state.deposits ?? []).filter((entry) => entry.settlementId === item.id).map((entry) => ({ reference: entry.reference, bank: entry.bank || 'Banco', amount: entry.amount })),
        by: names.get(item.by) ?? '',
        recibe: 'Monica Martinez',
        logo,
      })
      const result = await saveConstanciaPdf(bytes, `cuadre-deposito-${String(item.number).padStart(2, '0')}.pdf`)
      if (result !== 'cancel') setNotice(result === 'shared' ? 'El cuadre quedó listo para compartir.' : 'El cuadre quedó descargado.')
      setError('')
    } catch {
      setError('No se pudo armar el PDF del cuadre.')
    }
  }

  return (
    <section className="stack">
      <header className="page-head">
        <div>
          <p className="eyebrow">Ventas y caja</p>
          <h2 className="tab-title">Cuadre de depósito</h2>
          <p className="lede">
            El efectivo de cada día se va acumulando. Cuando se manda el dinero al banco (por ejemplo, de 6 días), aquí se cuadra, se anota la boleta y el cuadre queda guardado para consultarlo cuando haga falta.
          </p>
        </div>
        <label className="field">
          <span>Cuadrar hasta</span>
          <input type="date" value={to} min={pending.from} max={today} onChange={(event) => setTo(event.target.value || today)} />
        </label>
      </header>

      <div className="ledger">
        <header className="module-bar">
          <h2>Días por cuadrar</h2>
          <span>
            {pending.days.length ? `${longDate(pending.from)} al ${longDate(to)}` : `Desde ${longDate(pending.from)}`}
          </span>
        </header>
        {firstOpen ? (
          <p className="section-note">
            {pending.open.length === 1 ? `El ${longDate(firstOpen)} no tiene corte.` : `${pending.open.length} días no tienen corte, desde el ${longDate(firstOpen)}.`} Un cuadre solo junta días cerrados.{' '}
            {firstOpen > pending.from ? (
              <button type="button" className="text-btn" onClick={() => setTo(lastClosed)}>
                Cuadrar hasta el {longDate(lastClosed)}
              </button>
            ) : null}
          </p>
        ) : null}
        {pending.days.length || pending.opening ? (
          <div className="table-wrap">
            <table className="biz-table">
              <thead>
                <tr>
                  <th>Día</th>
                  <th className="num">Efectivo cobrado</th>
                  <th className="num" title="Gastos y devoluciones pagados en efectivo">Salidas de efectivo</th>
                  <th className="num">Efectivo neto</th>
                  <th className="num">Servicios (acum.)</th>
                  <th className="num">Ventas (acum.)</th>
                  <th className="num">Tarjeta</th>
                  <th className="num">Transferencia</th>
                  <th className="num">Dif. del conteo</th>
                  <th>Corte</th>
                </tr>
              </thead>
              <tbody>
                {pending.opening ? (
                  <tr>
                    <td>Saldo inicial · antes del {longDate(pending.from)}</td>
                    <td colSpan={2} />
                    <td className="num">{money(pending.opening.servicios + pending.opening.ventas)}</td>
                    <td className="num">{money(pending.opening.servicios)}</td>
                    <td className="num">{money(pending.opening.ventas)}</td>
                    <td colSpan={4} />
                  </tr>
                ) : null}
                {pending.days.map((day, index) => {
                  const before = pending.days.slice(0, index)
                  const accServ = round2((pending.opening?.servicios ?? 0) + before.reduce((sum, item) => sum + (item.servicios ?? 0), 0) + (day.servicios ?? 0))
                  const accVent = round2((pending.opening?.ventas ?? 0) + before.reduce((sum, item) => sum + (item.ventas ?? 0), 0) + (day.ventas ?? 0))
                  return (
                  <tr key={day.date}>
                    <td>{longDate(day.date)}</td>
                    <td className="num">{money(day.cash + day.expenses)}</td>
                    <td className="num">{day.expenses ? `− ${money(day.expenses)}` : money(0)}</td>
                    <td className="num">{money(day.cash - day.deposited)}</td>
                    <td className="num">
                      {money(day.servicios ?? 0)}
                      <small className="muted" style={{ display: 'block' }}>acum. {money(accServ)}</small>
                    </td>
                    <td className="num">
                      {money(day.ventas ?? 0)}
                      <small className="muted" style={{ display: 'block' }}>acum. {money(accVent)}</small>
                    </td>
                    <td className="num">{money(day.card)}</td>
                    <td className="num">{money(day.transfer)}</td>
                    <td className="num">{day.difference === null ? '—' : day.difference === 0 ? 'Exacto' : money(day.difference)}</td>
                    <td>{pending.open.includes(day.date) ? <Tag tone="warn">Sin cerrar</Tag> : <Tag tone="ok">Cerrado</Tag>}</td>
                  </tr>
                  )
                })}
              </tbody>
              <tfoot>
                <tr>
                  <th>Total a depositar</th>
                  <th colSpan={2} />
                  <th className="num">{money(pending.toDeposit)}</th>
                  <th className="num">{money(totalServ)}</th>
                  <th className="num">{money(totalVent)}</th>
                  <th colSpan={4} />
                </tr>
              </tfoot>
            </table>
          </div>
        ) : (
          <p className="empty-note">No hay días pendientes de cuadrar. Todo lo cobrado hasta el {longDate(addDays(pending.from, -1))} ya está en un cuadre o depósito.</p>
        )}
        {pending.days.length || pending.opening ? <AccumulatedView pending={pending} /> : null}
      </div>

      {(pending.days.length || pending.opening) && canSave ? (
        <form className="ledger" onSubmit={save}>
          <header className="module-bar">
            <h2>Depositar y guardar el cuadre</h2>
            <Tag tone={gap === 0 ? 'ok' : 'warn'}>{gap === 0 ? 'Cuadra' : gap > 0 ? `Quedan ${money(gap)}` : 'Sobra'}</Tag>
          </header>
          <div className="biz-form">
          <p className="deposit-total">
            <span>A depositar</span>
            <strong className="num">{money(toDeposit)}</strong>
          </p>
          <div className="form-pair">
            <Field label="Cuenta">
              <select value={slip.accountId || (accounts.length === 1 ? accounts[0].id : '')} onChange={(event) => setSlip({ ...slip, accountId: event.target.value })} required>
                <option value="">Elige la cuenta</option>
                {accounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.name} · {account.bank}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="No. de boleta">
              <input value={slip.reference} onChange={(event) => setSlip({ ...slip, reference: event.target.value })} required />
            </Field>
            <Field label="Monto depositado (Q)">
              <input className="num" inputMode="decimal" value={slip.amount} placeholder={String(toDeposit)} onChange={(event) => setSlip({ ...slip, amount: event.target.value })} />
            </Field>
            <Field label="Foto de la boleta">
              <input type="file" accept="image/*,application/pdf" onChange={onPhoto} />
            </Field>
          </div>
          {slip.photo ? (
            <span className="slip-thumb">{isPdfFile(slip.photo) ? <span>PDF cargado</span> : <img src={slip.photo} alt="Boleta" />}</span>
          ) : null}
          <Field label={gap === 0 ? 'Nota (opcional)' : 'Nota: por qué no cuadra'}>
            <input value={note} onChange={(event) => setNote(event.target.value)} placeholder={gap === 0 ? '' : 'Obligatoria si queda efectivo o falta'} />
          </Field>
          {accounts.length === 0 ? <p className="form-error">Falta la cuenta bancaria. Se agrega en la pestaña Cierre y depósitos.</p> : null}
          <Flash error={error} notice={notice} />
          <button type="submit" className="btn btn-primary" disabled={Boolean(firstOpen) || accounts.length === 0}>
            Guardar cuadre de {money(amount)}
          </button>
          </div>
        </form>
      ) : (
        <Flash error={error} notice={notice} />
      )}

      <div className="ledger">
        <header className="module-bar">
          <h2>Cuadres guardados</h2>
          <span>{settlements.length ? `${settlements.length} en total` : 'Ninguno todavía'}</span>
        </header>
        {settlements.length ? (
          <div className="table-wrap">
            <table className="biz-table">
              <thead>
                <tr>
                  <th>No.</th>
                  <th>Días cubiertos</th>
                  <th className="num">A depositar</th>
                  <th className="num">Depositado</th>
                  <th>Diferencia</th>
                  <th>Guardó</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {settlements.map((item) => (
                  <tr key={item.id}>
                    <td>{String(item.number).padStart(2, '0')}</td>
                    <td>
                      <strong>
                        {longDate(item.from)} al {longDate(item.to)}
                      </strong>
                      <small>
                        {item.days.length} {item.days.length === 1 ? 'día' : 'días'} · guardado el {new Date(item.at).toLocaleDateString('es-GT')}
                        {item.note ? ` · ${item.note}` : ''}
                      </small>
                    </td>
                    <td className="num">{money(item.toDeposit)}</td>
                    <td className="num">{money(item.deposited)}</td>
                    <td>{item.gap === 0 ? <Tag tone="ok">Cuadró</Tag> : <Tag tone="warn">{money(item.gap)}</Tag>}</td>
                    <td>{names.get(item.by) ?? '—'}</td>
                    <td>
                      <button type="button" className="text-btn" onClick={() => pdf(item)}>
                        PDF
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </div>
    </section>
  )
}
