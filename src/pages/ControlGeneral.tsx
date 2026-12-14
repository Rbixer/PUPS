import { useMemo, useState } from 'react'
import { Metrics } from '../components/ui'
import { CONTROL_COLUMNS, CONTROL_GOAL, columnValue, controlFilename, controlGroups, controlSheet } from '../control'
import { count, isoDate, longDate, money } from '../format'
import { buildJournal, incomeStatement } from '../ledger'
import { depositRollup, payableBalance, PETTY_REFILL, round2 } from '../ops'
import { useStore } from '../store'

export function ControlGeneral() {
  const { state, allows, isAdmin, updateSettings } = useStore()
  const [year, setYear] = useState(() => new Date().getFullYear())
  const entries = useMemo(() => buildJournal(state), [state])
  const result = incomeStatement(entries, `${year}-01-01`, `${year}-12-31`)
  const yearEgresos = state.movements.filter((item) => item.type === 'egreso' && item.category !== PETTY_REFILL && item.date.startsWith(String(year)))
  const fixedSpent = round2(yearEgresos.filter((item) => item.fixedId).reduce((sum, item) => sum + item.amount, 0))
  const generated = round2(yearEgresos.filter((item) => !item.fixedId).reduce((sum, item) => sum + item.amount, 0))
  const open = (state.payables ?? []).filter((item) => payableBalance(item) > 0)
  const owed = round2(open.reduce((sum, item) => sum + payableBalance(item), 0))
  const late = open.filter((item) => item.dueDate < isoDate()).length
  const [busy, setBusy] = useState<'excel' | 'pdf' | ''>('')
  const [note, setNote] = useState('')
  const [failed, setFailed] = useState(false)
  const goal = state.settings.controlGoal ?? CONTROL_GOAL
  const sheet = useMemo(() => controlSheet(year, state.controlRows ?? [], state, goal), [state, year, goal])
  const groups = controlGroups(CONTROL_COLUMNS)

  async function onExcel() {
    setBusy('excel')
    setFailed(false)
    setNote('')
    try {
      const { downloadControlExcel } = await import('../controlExport')
      await downloadControlExcel(sheet)
      setNote(`Se descargó ${controlFilename(year, 'xlsx')}.`)
    } catch {
      setFailed(true)
      setNote('No se pudo armar el Excel. Inténtalo de nuevo.')
    } finally {
      setBusy('')
    }
  }

  async function onPdf() {
    setBusy('pdf')
    setFailed(false)
    setNote('')
    try {
      const { downloadControlPdf } = await import('../controlExport')
      downloadControlPdf(sheet)
      setNote(`Se descargó ${controlFilename(year, 'pdf')}.`)
    } catch {
      setFailed(true)
      setNote('No se pudo armar el PDF. Inténtalo de nuevo.')
    } finally {
      setBusy('')
    }
  }

  return (
    <section className="stack">
      <header className="page-head">
        <div>
          <p className="eyebrow">Finanzas</p>
          <h1>Control general</h1>
          <p className="hint">Un renglón por mes, con las mismas columnas del control en Excel. PDF y Excel bajan esta misma hoja.</p>
          {note && <p className={failed ? 'excel-note is-error' : 'excel-note'}>{note}</p>}
        </div>
        <div className="export-row control-actions">
          <label className="field">
            <span>Año</span>
            <input className="num" type="number" min={2000} max={2100} value={year} onChange={(event) => setYear(Number(event.target.value) || year)} />
          </label>
          <label className="field">
            <span>Meta de paquetes al mes</span>
            <input
              className="num"
              type="number"
              min={1}
              max={9999}
              readOnly={!allows('control_editar')}
              defaultValue={goal}
              key={goal}
              onBlur={(event) => {
                const next = Math.round(Number(event.target.value))
                if (!Number.isFinite(next) || next < 1 || next > 9999) event.target.value = String(goal)
                else if (next !== goal) updateSettings({ controlGoal: next })
              }}
            />
          </label>
          {allows('reportes') ? (
            <>
              <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== ''} onClick={() => void onExcel()}>
                {busy === 'excel' ? 'Preparando…' : 'Excel'}
              </button>
              <button type="button" className="btn btn-primary btn-sm" disabled={busy !== ''} onClick={() => void onPdf()}>
                {busy === 'pdf' ? 'Preparando…' : 'PDF'}
              </button>
            </>
          ) : null}
        </div>
      </header>

      {isAdmin ? <CashReport state={state} /> : null}

      <Metrics
        items={[
          { label: `Utilidad neta ${year}`, value: money(result.net), tone: result.net >= 0 ? 'ok' : 'bad', detail: `Ingresos ${money(result.totalRevenue)} · margen ${result.margin} %` },
          { label: 'Gastos fijos pagados', value: money(fixedSpent), detail: count((state.fixedCosts ?? []).filter((item) => item.active).length, 'gasto fijo activo', 'gastos fijos activos') },
          { label: 'Gastos generados', value: money(generated), detail: 'Compras, planilla y operación' },
          { label: 'Facturas pendientes de pago', value: money(owed), tone: late ? 'bad' : owed ? 'hot' : undefined, detail: `${count(open.length, 'abierta', 'abiertas')} · ${count(late, 'vencida', 'vencidas')}` },
        ]}
      />
      <p className="hint" style={{ margin: 0 }}>
        Esta tabla no se edita. Cada mes llega solo de los cobros, las ventas, los gastos, las compras, la planilla y las constancias de grooming. La meta de paquetes sí se puede cambiar arriba.
      </p>

      <div className="control-scroll">
        <table className="control-table">
          <thead>
            <tr>
              <th className="month" rowSpan={2}>
                Mes
              </th>
              {groups.map((group) => (
                <th key={group.label} colSpan={group.span} className={`group-${group.tone}`}>
                  {group.label}
                </th>
              ))}
            </tr>
            <tr>
              {CONTROL_COLUMNS.map((column) => (
                <th key={column.field ?? `calc-${column.calc}`}>{column.label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sheet.months.map((line) => (
              <tr key={line.label}>
                <th className="month">{line.label}</th>
                {CONTROL_COLUMNS.map((column) => (
                  <td key={column.field ?? `calc-${column.calc}`} className={`${column.field ? '' : 'control-calc '}${column.calc === 'disponible' && line.disponible < 0 ? 'is-loss' : ''}`.trim()}>
                    {shown(columnValue(line, column), column.money)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th className="month">Total</th>
              {CONTROL_COLUMNS.map((column) => (
                <td key={column.field ?? `calc-${column.calc}`} className="num">
                  {column.money ? money(columnValue(sheet.totals, column)) : shown(columnValue(sheet.totals, column), false)}
                </td>
              ))}
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  )
}

function CashReport({ state }: { state: Parameters<typeof depositRollup>[0] }) {
  const today = isoDate()
  const [day, setDay] = useState('')
  const roll = depositRollup(state, today)
  const openFrom = [...roll.rows].reverse().find((row) => row.accumulated === 0)?.date
  const recent = roll.rows.filter((row) => !openFrom || row.date > openFrom).slice(-21)
  const visible = day ? roll.rows.filter((row) => row.date === day) : recent
  const differences = roll.rows.filter((row) => row.difference !== null && row.difference !== 0)
  return (
    <div className="ledger">
      <header className="module-bar">
        <h2>Caja</h2>
        <span>{differences.length ? count(differences.length, 'día con diferencia', 'días con diferencia') : 'Sin diferencias'}</span>
      </header>
      <p className="section-note">Lo vendido, lo que falta depositar y el acumulado. Si en un cierre contaron otra cosa, la diferencia queda marcada.</p>
      <div className="cash-find">
        <label className="field">
          <span>Buscar por fecha</span>
          <input type="date" value={day} max={today} onChange={(event) => setDay(event.target.value)} />
        </label>
        {day ? (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setDay('')}>
            Ver recientes
          </button>
        ) : null}
      </div>
      <Metrics
        items={[
          { label: 'Vendieron', value: money(roll.sold), detail: 'Cobros de todos los días, sin pedidos' },
          { label: 'Van a depositar', value: money(Math.max(0, roll.toDeposit)), detail: 'Efectivo que todavía no tiene boleta', tone: 'ok' },
          { label: 'Acumulado', value: money(roll.toDeposit), detail: 'Suma de cada día, menos lo ya depositado' },
          {
            label: 'Diferencias',
            value: money(round2(differences.reduce((sum, row) => sum + (row.difference ?? 0), 0))),
            detail: differences.length ? 'El conteo del cierre no cuadra con el día' : 'Los cierres cuadran con lo cobrado',
            tone: differences.length ? 'bad' : undefined,
          },
        ]}
      />
      {visible.length === 0 ? (
        <p className="empty empty-inset">{day ? 'Ese día no tiene cobros, depósitos ni cierre.' : 'Todavía no hay días con cobros.'}</p>
      ) : (
        <div className="table-wrap">
          <table className="biz-table">
            <thead>
              <tr>
                <th>Día</th>
                <th className="num">Vendieron</th>
                <th className="num">A depositar</th>
                <th className="num">Depositado</th>
                <th className="num">Acumulado</th>
                <th className="num">Diferencia</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((row) => (
                <tr key={row.date} className={row.difference !== null && row.difference !== 0 ? 'is-picked' : ''}>
                  <td>{longDate(row.date)}</td>
                  <td className="num">{money(row.sold)}</td>
                  <td className="num">{money(row.toDeposit)}</td>
                  <td className="num">{money(row.deposited)}</td>
                  <td className="num">{money(row.accumulated)}</td>
                  <td className={`num ${row.difference === null || row.difference === 0 ? 'check-ok' : 'check-bad'}`}>
                    {row.difference === null ? 'Sin cierre' : money(row.difference)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

function shown(value: number, asMoney: boolean) {
  if (asMoney) return money(value)
  return value ? value.toLocaleString('es-GT') : ''
}
