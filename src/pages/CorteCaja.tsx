import { useState, type ChangeEvent } from 'react'
import { closeDaySheets } from '../closePdf'
import { cashClosePdf, saveConstanciaPdf } from '../constanciaPdf'
import { amountOf, Field, Flash, Metrics, Tag } from '../components/ui'
import { count, isoDate, longDate, money } from '../format'
import { shrinkImage } from '../image'
import {
  accountsFor,
  BILLS,
  canonicalMethod,
  cashOnHand,
  cashSplit,
  cashSummary,
  closeWindow,
  COINS,
  countTotals,
  depositRollup,
  depositSuggestion,
  isBankRefill,
  lineAmount,
  methodBreakdown,
  round2,
  sinceDeposit,
  type SlipInput,
} from '../ops'
import { useStore } from '../store'
import type { BankAccount, CashClose, CashCount, CashDeposit, CashSplit, DepositKind, Movement } from '../types'

const splitTotal = (part: CashSplit['facturado']) => round2(part.ventas + part.servicios)

const isPdfFile = (value: string) => value.startsWith('data:application/pdf') || /\.pdf($|\?)/i.test(value)

function readDataUrl(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

function range(from: string, to: string) {
  return from === to ? longDate(to) : `${longDate(from)} al ${longDate(to)}`
}

const denomination = (value: number) => (value >= 1 ? `Q${value}` : `Q${value.toFixed(2)}`)

const KINDS: { kind: DepositKind; label: string }[] = [
  { kind: 'servicios', label: 'Servicios' },
  { kind: 'ventas', label: 'Ventas' },
]

type SlipDraft = { accountId: string; reference: string; amount?: string; photo: string; skip: boolean; reason: string }
const blankSlip = (): SlipDraft => ({ accountId: '', reference: '', photo: '', skip: false, reason: '' })

function quantities(texts: Record<string, string>) {
  return Object.fromEntries(
    Object.entries(texts)
      .map(([key, text]) => [key, Math.floor(Number(text.replace(/\D/g, '')) || 0)] as const)
      .filter(([, qty]) => qty > 0),
  )
}

function stamp(value: string) {
  return new Date(value).toLocaleString('es-GT', { dateStyle: 'medium', timeStyle: 'short' })
}

export function CorteCaja() {
  const { state, closeCash, currentUser, isAdmin } = useStore()
  const [date, setDate] = useState(isoDate())
  const [bills, setBills] = useState<Record<string, string>>({})
  const [coins, setCoins] = useState<Record<string, string>>({})
  const [slips, setSlips] = useState<Record<DepositKind, SlipDraft>>({ servicios: blankSlip(), ventas: blankSlip() })
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const closes = state.cashCloses ?? []
  const closed = closes.find((item) => (item.from ?? item.date) <= date && date <= item.date)
  const live = closeWindow(state, date, 0)
  const again = live.again
  const savedDeposits = closed ? (state.deposits ?? []).filter((item) => item.closeId !== closed.id) : state.deposits
  const savedSummary = closed ? cashSummary(state.movements, closed.date, closed.opening, { from: closed.from ?? closed.date, deposits: savedDeposits }) : null
  const summary = again || !closed ? live.summary : savedSummary!
  const split = closed?.split ?? summary.split
  const names = new Map(state.users.map((user) => [user.id, user.name]))
  const charges = summary.movements.filter((item) => item.type === 'ingreso' && item.method !== 'Pedido').length
  const methods = methodBreakdown(summary.movements)
  const rowOf = (method: string) => methods.find((item) => item.method === method)

  const draft: CashCount = { bills: quantities(bills), coins: quantities(coins) }
  const totals = countTotals(draft)
  const touched = Object.keys(draft.bills).length + Object.keys(draft.coins).length > 0
  const difference = touched ? round2(totals.total - summary.expected) : null
  const partsOf = (method: string) => {
    const part = cashSplit(summary.movements, method)
    return {
      servicios: Math.max(0, round2(part.facturado.servicios + part.sinFactura.servicios)),
      ventas: Math.max(0, round2(part.facturado.ventas + part.sinFactura.ventas)),
    }
  }
  const cashParts = partsOf('Efectivo')
  const cardParts = partsOf('Tarjeta')
  const wireParts = partsOf('Transferencia')
  const refillOf = (method: string) =>
    round2(
      summary.movements
        .filter((item) => isBankRefill(item) && canonicalMethod(item.method) === method)
        .reduce((sum, item) => sum + item.amount, 0),
    )
  const proposal = depositSuggestion(summary, cashParts)
  const suggested: Record<DepositKind, number> = {
    servicios: proposal.servicios,
    ventas: proposal.ventas,
  }
  const collected: Record<DepositKind, number> = {
    servicios: cashParts.servicios,
    ventas: cashParts.ventas,
  }
  const accounts = Object.fromEntries(KINDS.map(({ kind }) => [kind, accountsFor(state.settings, kind)])) as Record<DepositKind, BankAccount[]>
  const slipAmount = (kind: DepositKind) => {
    const slip = slips[kind]
    if (slip.skip) return 0
    const typed = slip.amount ?? (suggested[kind] ? String(suggested[kind]) : '')
    const value = amountOf(typed)
    return Number.isFinite(value) && value > 0 ? round2(value) : 0
  }
  const noAccounts = !(state.settings.bankAccounts ?? []).some((item) => item.active)
  const deposit = round2(slipAmount('servicios') + slipAmount('ventas'))
  const inDrawer = touched ? totals.total : summary.expected
  const stays = round2(inDrawer - deposit)

  function patchSlip(kind: DepositKind, patch: Partial<SlipDraft>) {
    setSlips((current) => ({ ...current, [kind]: { ...current[kind], ...patch } }))
  }

  async function onPhoto(kind: DepositKind, event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name)
    if (!isPdf && !file.type.startsWith('image/')) {
      setError('La boleta se carga como foto (JPG o PNG) o como PDF.')
      return
    }
    if (isPdf && file.size > 4 * 1024 * 1024) {
      setError('El PDF pesa más de 4 MB. Usa uno más liviano o toma una foto.')
      return
    }
    try {
      patchSlip(kind, { photo: isPdf ? await readDataUrl(file) : await shrinkImage(file, 1400, 0.8) })
      setError('')
    } catch {
      setError('No se pudo leer esa foto. Prueba con otra.')
    }
  }

  const pending = (() => {
    if (deposit > round2(inDrawer)) {
      return `Las boletas suman ${money(deposit)} y en la gaveta ${touched ? 'hay' : 'deben haber'} ${money(inDrawer)}. No se deposita más de lo que hay: lo que ya salió en gastos o depósitos no va en la boleta.`
    }
    if (!touched && (summary.expected > 0 || deposit > 0)) {
      return `Cuenta el efectivo que entró este día. Deben ser ${money(summary.expected)}: lo cobrado en efectivo, menos los gastos y los depósitos de hoy. La tarjeta y la transferencia no se cuentan, y los días anteriores no entran en este cierre.`
    }
    if (difference !== null && difference !== 0 && !note.trim()) {
      return difference > 0 ? `Sobran ${money(difference)}. Anota el motivo para cerrar.` : `Faltan ${money(-difference)}. Anota el motivo para cerrar.`
    }
    if (deposit > round2(totals.total)) {
      return `Las boletas suman ${money(deposit)} y contaste ${money(totals.total)}. Solo se deposita efectivo, y no más de lo que hay en la gaveta.`
    }
    for (const { kind, label } of KINDS) {
      const amount = slipAmount(kind)
      const slip = slips[kind]
      if (amount === 0) {
        if (slip.skip && !slip.reason.trim() && suggested[kind] > 0) return `Anota por qué no se deposita lo de ${label.toLowerCase()}.`
        continue
      }
      if (!accounts[kind].length) return `Falta la cuenta bancaria de ${label.toLowerCase()}. Se agrega abajo. La tarjeta y la transferencia no van en esta boleta.`
      if (!(slip.accountId || accounts[kind].length === 1)) return `Elige la cuenta de la boleta de ${label.toLowerCase()}.`
      if (!slip.reference.trim()) return `Anota el número de la boleta de ${label.toLowerCase()}.`
    }
    return ''
  })()

  function close(event: React.FormEvent) {
    event.preventDefault()
    const input: SlipInput[] = KINDS.map(({ kind, label }) => {
      const slip = slips[kind]
      const amount = slipAmount(kind)
      const chosen = slip.accountId || (accounts[kind].length === 1 ? accounts[kind][0].id : '')
      const reason = slip.reason.trim() || (amount === 0 && suggested[kind] === 0 ? `No hubo efectivo de ${label.toLowerCase()}.` : slip.reason)
      return { kind, accountId: chosen, reference: slip.reference, amount, photo: slip.photo || undefined, reason }
    })
    const result = closeCash({ date, opening: 0, counted: totals.total, note, count: draft, slips: input })
    if (!result.ok) {
      setError(result.error)
      setNotice('')
      return
    }
    setError('')
    setNotice(`Corte del ${range(result.value.from ?? result.value.date, result.value.date)} cerrado.`)
    setBills({})
    setCoins({})
    setSlips({ servicios: blankSlip(), ventas: blankSlip() })
    setNote('')
  }

  const orderedCloses = [...closes].sort((a, b) => a.date.localeCompare(b.date))

  function sheetsOf(item: CashClose) {
    const who = names.get(item.closedBy ?? '') || ''
    const number = orderedCloses.findIndex((close) => close.id === item.id) + 1
    return closeDaySheets({ ...item, closedLabel: who || 'Cerrado' }, state.movements, {
      number,
      responsable: who,
      recibe: 'Monica Martinez',
      accounts: state.settings.bankAccounts,
    })
  }

  const openSheets = closeDaySheets({ date: summary.date, from: summary.from, opening: summary.opening, count: touched ? draft : undefined }, state.movements, {
    number: orderedCloses.length + 1,
    responsable: currentUser?.name || '',
    recibe: 'Monica Martinez',
    accounts: state.settings.bankAccounts,
  })

  async function downloadSheets(days: ReturnType<typeof closeDaySheets>, filename: string) {
    try {
      const result = await saveConstanciaPdf(cashClosePdf({ title: 'Corte de caja', days }), filename)
      if (result !== 'cancel') setNotice(result === 'shared' ? 'El PDF quedó listo para compartir.' : 'El PDF del corte quedó descargado.')
      setError('')
    } catch {
      setError('No se pudo armar el PDF del corte.')
    }
  }

  function downloadAll() {
    return downloadSheets(orderedCloses.flatMap((item) => sheetsOf(item)), 'cortes-por-dia.pdf')
  }

  return (
    <section className="stack">
      <header className="page-head">
        <div>
          <p className="eyebrow">Ventas y caja</p>
          <h1>Corte de caja</h1>
          <p className="lede">
            Cada cierre es solo de ese día. Si el lunes entraron Q500, el cierre es Q500. Lo de varios días se suma al registrar el depósito.
          </p>
        </div>
        <label className="field">
          <span>Día</span>
          <input type="date" value={date} max={isoDate()} onChange={(event) => setDate(event.target.value || isoDate())} />
        </label>
      </header>

      <Metrics
        items={[
          { label: 'Cobrado este día', value: money(summary.income), detail: `${count(charges, 'cobro', 'cobros')} · ${longDate(summary.date)}`, tone: 'ok' },
          { label: 'Efectivo cobrado', value: money(rowOf('Efectivo')?.neto ?? 0), detail: 'Entradas menos salidas en efectivo' },
          { label: 'Tarjeta', value: money(rowOf('Tarjeta')?.neto ?? 0), detail: refillOf('Tarjeta') ? `${money(refillOf('Tarjeta'))} del banco a caja chica, aparte` : 'Va al banco, no a la caja' },
          { label: 'Transferencia', value: money(rowOf('Transferencia')?.neto ?? 0), detail: refillOf('Transferencia') ? `${money(refillOf('Transferencia'))} del banco a caja chica, aparte` : 'Va al banco, no a la caja' },
          {
            label: 'Efectivo de este día',
            value: money(closed && !again ? closed.expected : summary.expected),
            detail: `Entradas ${money(summary.cashIn)} − salidas ${money(summary.cashOut)}${summary.deposited ? ` − depósitos ${money(summary.deposited)}` : ''}`,
          },
        ]}
      />

      {isAdmin ? <AdminCash state={state} /> : null}

      {noAccounts ? <BankAccounts /> : null}

      {closed && !again ? null : (
        <form className="ledger close-form" onSubmit={close}>
          <header className="module-bar">
            <h2>{again ? 'Otro corte de este día' : 'Cerrar el corte'}</h2>
            <Tag tone="warn">Abierto</Tag>
          </header>
          <div className="biz-form">
            {again ? (
              <p className="hint">Este día ya tiene un corte. Este otro cuenta solo lo que entró después, sin volver a sumar el cierre anterior.</p>
            ) : (
              <p className="hint">Este cierre es solo del {longDate(date)}. Los otros días no se suman aquí.</p>
            )}
            <div className="pay-board">
              {(
                [
                  ['Efectivo', 'cash', 'Está en la gaveta. Es lo único que se cuenta y se deposita.'],
                  ['Tarjeta', 'card', 'Ya entró al banco. No va en el conteo ni en la boleta.'],
                  ['Transferencia', 'wire', 'Ya entró al banco. No va en el conteo ni en la boleta.'],
                ] as const
              ).map(([method, tone, note]) => {
                const row = rowOf(method)
                return (
                  <article key={method} className={`pay-card ${tone}`}>
                    <header>
                      <span>{method}</span>
                      <strong className="num">{money(row?.neto ?? 0)}</strong>
                    </header>
                    <p>
                      <span>Servicios</span>
                      <b className="num">{money(row?.servicios ?? 0)}</b>
                    </p>
                    <p>
                      <span>Ventas</span>
                      <b className="num">{money(row?.ventas ?? 0)}</b>
                    </p>
                    {row?.otros ? (
                      <p>
                        <span>Otros</span>
                        <b className="num">{money(row.otros)}</b>
                      </p>
                    ) : null}
                    {row?.egresos ? (
                      <p>
                        <span>{method === 'Efectivo' ? '− Gastos en efectivo' : '− Salidas'}</span>
                        <b className="num">{money(row.egresos)}</b>
                      </p>
                    ) : null}
                    {refillOf(method) ? (
                      <p>
                        <span>A caja chica</span>
                        <b className="num">{money(refillOf(method))}</b>
                      </p>
                    ) : null}
                    <small>{refillOf(method) ? 'Salió del banco a la caja chica. No resta lo que pagaron los clientes.' : note}</small>
                  </article>
                )
              })}
            </div>
            <div className="cash-eq">
              <div>
                <span>Efectivo de servicios</span>
                <b className="num">{money(cashParts.servicios)}</b>
              </div>
              <div>
                <span>Efectivo de ventas</span>
                <b className="num">{money(cashParts.ventas)}</b>
              </div>
              <div>
                <span>− Salidas en efectivo</span>
                <b className="num">{money(summary.cashOut)}</b>
              </div>
              {summary.deposited ? (
                <div>
                  <span>− Depósitos de este día</span>
                  <b className="num">{money(summary.deposited)}</b>
                </div>
              ) : null}
              <div className="total">
                <span>Cierre de este día</span>
                <b className="num">{money(summary.expected)}</b>
              </div>
              <p>Este total es solo del {longDate(date)}. Tarjeta {money(rowOf('Tarjeta')?.neto ?? 0)} y transferencia {money(rowOf('Transferencia')?.neto ?? 0)} no están ahí.</p>
            </div>

            <h3 className="step-title">
              <b>1</b> Conteo de efectivo <small>cuántos hay × el valor de cada uno, antes de depositar</small>
            </h3>
            <div className="count-grid">
              <CountTable title="Billetes" values={BILLS} texts={bills} onChange={setBills} subtotal={totals.bills} minRows={Math.max(BILLS.length, COINS.length)} />
              <CountTable title="Monedas" values={COINS} texts={coins} onChange={setCoins} subtotal={totals.coins} minRows={Math.max(BILLS.length, COINS.length)} />
            </div>
            <div className="count-total">
              <div>
                <span>Efectivo contado</span>
                <strong className="num">{money(totals.total)}</strong>
              </div>
              <div>
                <span>Efectivo esperado</span>
                <strong className="num">{money(summary.expected)}</strong>
              </div>
              <div>
                <span>Diferencia</span>
                <strong className={`num ${difference === null ? '' : difference === 0 ? 'check-ok' : 'check-bad'}`}>{difference === null ? '—' : money(difference)}</strong>
              </div>
            </div>
            {difference !== null ? (
              <p className={difference === 0 ? 'check-ok' : 'check-bad'}>
                {difference === 0 ? 'La caja cuadra.' : difference > 0 ? `Sobran ${money(difference)}.` : `Faltan ${money(-difference)}.`}
              </p>
            ) : null}
            <Field label="Observaciones o motivo">
              <textarea rows={2} value={note} onChange={(event) => setNote(event.target.value)} placeholder="Obligatorio si hay diferencia" />
            </Field>

            <h3 className="step-title">
              <b>2</b> Boletas de depósito <small>una de servicios y otra de ventas, a cuentas distintas</small>
            </h3>
            <div className="slip-grid">
              {KINDS.map(({ kind, label }) => {
                const slip = slips[kind]
                const list = accounts[kind]
                const chosen = slip.accountId || (list.length === 1 ? list[0].id : '')
                return (
                  <fieldset key={kind} className="slip-card">
                    <legend>Boleta de {label.toLowerCase()}</legend>
                    <p className="hint">
                      En efectivo, para esta boleta: <b>{money(suggested[kind])}</b>
                      {collected[kind] > suggested[kind] ? <> · de {money(collected[kind])} cobrados</> : null}
                    </p>
                    <p className="hint">
                      En tarjeta {money(kind === 'servicios' ? cardParts.servicios : cardParts.ventas)} y en transferencia{' '}
                      {money(kind === 'servicios' ? wireParts.servicios : wireParts.ventas)}. Eso no se deposita otra vez.
                    </p>
                    <label className="check-line">
                      <input type="checkbox" checked={slip.skip} onChange={(event) => patchSlip(kind, { skip: event.target.checked })} />
                      No se deposita lo de {label.toLowerCase()} en este corte
                    </label>
                    {slip.skip ? (
                      <Field label="Motivo">
                        <input value={slip.reason} onChange={(event) => patchSlip(kind, { reason: event.target.value })} placeholder="Por qué no se deposita" />
                      </Field>
                    ) : (
                      <>
                        <Field label="Cuenta">
                          {list.length ? (
                            <select value={chosen} onChange={(event) => patchSlip(kind, { accountId: event.target.value })}>
                              <option value="">Elige la cuenta</option>
                              {list.map((item) => (
                                <option key={item.id} value={item.id}>
                                  {item.name} · {item.bank} {item.number}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <p className="hint">No hay cuentas para {label.toLowerCase()}. El administrador las agrega abajo, en Cuentas bancarias.</p>
                          )}
                        </Field>
                        <div className="form-pair">
                          <Field label="Monto (Q)">
                            <input
                              className="num"
                              inputMode="decimal"
                              value={slip.amount ?? (suggested[kind] ? String(suggested[kind]) : '')}
                              onChange={(event) => patchSlip(kind, { amount: event.target.value })}
                            />
                          </Field>
                          <Field label="No. de boleta">
                            <input value={slip.reference} onChange={(event) => patchSlip(kind, { reference: event.target.value })} />
                          </Field>
                        </div>
                        <div className="slip-photo">
                          {slip.photo ? isPdfFile(slip.photo) ? <span className="photo-empty">PDF adjunto</span> : <img src={slip.photo} alt={`Boleta de ${label.toLowerCase()}`} /> : <span className="photo-empty">Sin foto ni PDF de la boleta</span>}
                          <div className="row-actions">
                            <label className="btn btn-ghost btn-sm">
                              Tomar foto
                              <input type="file" accept="image/*" capture="environment" hidden onChange={(event) => void onPhoto(kind, event)} />
                            </label>
                            <label className="btn btn-ghost btn-sm">
                              Cargar archivo
                              <input type="file" accept="image/*,application/pdf,.pdf" hidden onChange={(event) => void onPhoto(kind, event)} />
                            </label>
                            {slip.photo ? (
                              <button type="button" className="btn btn-ghost btn-sm" onClick={() => patchSlip(kind, { photo: '' })}>
                                Quitar
                              </button>
                            ) : null}
                          </div>
                        </div>
                      </>
                    )}
                  </fieldset>
                )
              })}
            </div>
            {proposal.withheld > 0 ? (
              <p className="hint">
                {money(proposal.withheld)} cobrados en efectivo ya salieron de la gaveta en gastos o depósitos. Las boletas piden solo lo que todavía se puede depositar.
              </p>
            ) : null}
            <div className="count-total">
              <div>
                <span>Se deposita</span>
                <strong className="num">{money(deposit)}</strong>
              </div>
              <div>
                <span>{touched ? 'Queda en caja' : 'Quedaría en caja'}</span>
                <strong className={`num ${stays < 0 ? 'check-bad' : ''}`}>{money(stays)}</strong>
              </div>
            </div>
            {pending ? <p className="close-block">{pending}</p> : <p className="close-ready">La gaveta cuadra con el efectivo. La tarjeta y la transferencia quedan fuera del depósito.</p>}
            <Flash error={error} notice={notice} />
            <button type="submit" className="btn btn-primary" disabled={Boolean(pending)}>
              Cerrar caja
            </button>
          </div>
        </form>
      )}

      {closed && notice ? <Flash notice={notice} /> : null}

      <CloseReport
        key={closed?.id ?? 'abierto'}
        closed={closed}
        summary={closed && savedSummary ? savedSummary : summary}
        split={split}
        methods={methods}
        count={closed ? closed.count : touched ? draft : undefined}
        deposits={state.deposits ?? []}
        names={names}
        onPdf={() => void downloadSheets(closed ? sheetsOf(closed) : openSheets, `corte-${(closed ?? summary).date}.pdf`)}
      />

      {noAccounts ? null : <BankAccounts />}

      <Deposits />

      <div className="ledger">
        <header className="module-bar">
          <h2>Cortes anteriores</h2>
          <div className="row-actions no-print">
            <span>{closes.length}</span>
            <button type="button" className="btn btn-ghost btn-sm" disabled={closes.length === 0} onClick={() => void downloadAll()}>
              PDF por día
            </button>
          </div>
        </header>
        {closes.length === 0 ? (
          <p className="empty empty-inset">Todavía no hay cortes.</p>
        ) : (
          <div className="table-wrap">
            <table className="biz-table">
              <thead>
                <tr>
                  <th>Cubre</th>
                  <th className="num">Facturado</th>
                  <th className="num">Sin factura</th>
                  <th className="num">Esperado</th>
                  <th className="num">Contado</th>
                  <th className="num">Diferencia</th>
                  <th className="num">Depositado</th>
                  <th>Cerró</th>
                </tr>
              </thead>
              <tbody>
                {[...closes]
                  .sort((a, b) => b.date.localeCompare(a.date))
                  .map((item) => {
                    const itemSplit = item.split ?? cashSplit(state.movements.filter((move) => (item.from ?? item.date) <= move.date && move.date <= item.date))
                    return (
                      <tr key={item.id} className={item.id === closed?.id ? 'is-picked' : ''}>
                        <td>
                          <div className="day-pair">
                            <button type="button" className="linkish" onClick={() => setDate(item.date)}>
                              {range(item.from ?? item.date, item.date)}
                            </button>
                            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void downloadSheets(sheetsOf(item), `corte-${item.date}.pdf`)}>
                              PDF
                            </button>
                          </div>
                        </td>
                        <td className="num">{money(splitTotal(itemSplit.facturado))}</td>
                        <td className="num">{money(splitTotal(itemSplit.sinFactura))}</td>
                        <td className="num">{money(item.expected)}</td>
                        <td className="num">{money(item.counted)}</td>
                        <td className={`num ${item.difference === 0 ? 'check-ok' : 'check-bad'}`}>{money(item.difference)}</td>
                        <td className="num">{item.slips ? money(item.depositedAtClose ?? 0) : '—'}</td>
                        <td>{names.get(item.closedBy ?? '') ?? '—'}</td>
                      </tr>
                    )
                  })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  )
}

function CountTable({
  title,
  values,
  texts,
  onChange,
  subtotal,
  minRows,
}: {
  title: string
  values: readonly number[]
  texts: Record<string, string>
  onChange: (next: Record<string, string>) => void
  subtotal: number
  minRows: number
}) {
  return (
    <div className="count-table">
      <table className="biz-table">
        <thead>
          <tr>
            <th>{title}</th>
            <th className="num">Cantidad</th>
            <th className="num">Monto</th>
          </tr>
        </thead>
        <tbody>
          {values.map((value) => {
            const qty = Math.floor(Number((texts[String(value)] ?? '').replace(/\D/g, '')) || 0)
            return (
              <tr key={value}>
                <td>
                  <strong>{denomination(value)}</strong>
                </td>
                <td className="num">
                  <input
                    className="num"
                    inputMode="numeric"
                    value={texts[String(value)] ?? ''}
                    placeholder="0"
                    aria-label={`${title}: cuántas de ${denomination(value)}`}
                    onFocus={(event) => event.target.select()}
                    onChange={(event) => onChange({ ...texts, [String(value)]: event.target.value.replace(/\D/g, '').slice(0, 5) })}
                  />
                </td>
                <td className="num">{money(lineAmount(value, qty))}</td>
              </tr>
            )
          })}
          {Array.from({ length: Math.max(0, minRows - values.length) }, (_, index) => (
            <tr key={`espacio-${index}`} aria-hidden="true">
              <td />
              <td />
              <td />
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td colSpan={2}>Total {title.toLowerCase()}</td>
            <td className="num">{money(subtotal)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  )
}

type Summary = ReturnType<typeof cashSummary>

function CloseReport({
  closed,
  summary,
  split,
  methods,
  count: counted,
  deposits,
  names,
  onPdf,
}: {
  closed?: CashClose
  summary: Summary
  split: CashSplit
  methods: ReturnType<typeof methodBreakdown>
  count?: CashCount
  deposits: CashDeposit[]
  names: Map<string, string>
  onPdf: () => void
}) {
  const totals = countTotals(counted)
  const slipRows = closed?.slips ?? []
  const photoOf = (id?: string) => deposits.find((item) => item.id === id)?.photo
  const sum = (key: 'ventas' | 'servicios' | 'otros' | 'egresos' | 'neto') => round2(methods.reduce((total, row) => total + row[key], 0))

  function print() {
    document.body.classList.add('close-print')
    const finish = () => {
      document.body.classList.remove('close-print')
      window.removeEventListener('afterprint', finish)
    }
    window.addEventListener('afterprint', finish)
    window.print()
  }

  return (
    <div className="close-report">
      <header className="module-bar">
        <h2>{closed ? 'Reporte del cierre' : 'Vista previa del cierre'}</h2>
        <div className="row-actions no-print">
          {closed ? <Tag tone="ok">Cerrado</Tag> : <Tag tone="warn">Abierto</Tag>}
          <button type="button" className="btn btn-ghost btn-sm" onClick={onPdf}>
            Descargar PDF
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={print}>
            Imprimir reporte
          </button>
        </div>
      </header>

      <div className="report-head">
        <strong>PUP'S · Pet Shop y Grooming</strong>
        <span>Corte de caja · {range(summary.from, summary.date)}</span>
        {closed ? (
          <span>
            Cerró {names.get(closed.closedBy ?? '') ?? '—'} · {stamp(closed.closedAt)}
          </span>
        ) : (
          <span>Aún sin cerrar</span>
        )}
      </div>

      <div className="report-split">
        <div className="statement">
          <div className="head">
            <span>Efectivo</span>
            <span />
          </div>
          {summary.opening ? (
            <div>
              <span>Efectivo al empezar</span>
              <span>{money(summary.opening)}</span>
            </div>
          ) : null}
          <div>
            <span>+ Entradas en efectivo</span>
            <span>{money(summary.cashIn)}</span>
          </div>
          <div>
            <span>− Salidas en efectivo</span>
            <span>{money(summary.cashOut)}</span>
          </div>
          {summary.deposited ? (
            <div>
              <span>− Depósitos previos al corte</span>
              <span>{money(summary.deposited)}</span>
            </div>
          ) : null}
          <div className="sub">
            <span>Efectivo esperado</span>
            <span>{money(closed ? closed.expected : summary.expected)}</span>
          </div>
          <div className="indent">
            <span>No incluye tarjeta ni transferencia.</span>
            <span />
          </div>
          {closed ? (
            <>
              <div>
                <span>Efectivo contado</span>
                <span>{money(closed.counted)}</span>
              </div>
              <div className="total">
                <span>Diferencia</span>
                <span className={closed.difference === 0 ? 'check-ok' : 'check-bad'}>{money(closed.difference)}</span>
              </div>
              {closed.slips ? (
                <>
                  <div>
                    <span>− Depositado en este corte</span>
                    <span>{money(closed.depositedAtClose ?? 0)}</span>
                  </div>
                  <div className="total">
                    <span>Queda en caja</span>
                    <span>{money(round2(closed.counted - (closed.depositedAtClose ?? 0)))}</span>
                  </div>
                </>
              ) : null}
              {closed.note ? (
                <div className="indent">
                  <span>Motivo: {closed.note}</span>
                  <span />
                </div>
              ) : null}
            </>
          ) : null}
        </div>

        <div className="statement">
          <div className="head">
            <span>Desglose del efectivo contado</span>
            <span />
          </div>
          {counted && totals.total > 0 ? (
            <>
              {BILLS.filter((value) => counted.bills[String(value)]).map((value) => (
                <div key={`b${value}`}>
                  <span>
                    {counted.bills[String(value)]} billetes de {denomination(value)}
                  </span>
                  <span>{money(lineAmount(value, counted.bills[String(value)]))}</span>
                </div>
              ))}
              <div className="sub">
                <span>Billetes</span>
                <span>{money(totals.bills)}</span>
              </div>
              {COINS.filter((value) => counted.coins[String(value)]).map((value) => (
                <div key={`c${value}`}>
                  <span>
                    {counted.coins[String(value)]} monedas de {denomination(value)}
                  </span>
                  <span>{money(lineAmount(value, counted.coins[String(value)]))}</span>
                </div>
              ))}
              <div className="sub">
                <span>Monedas</span>
                <span>{money(totals.coins)}</span>
              </div>
              <div className="total">
                <span>Total contado</span>
                <span>{money(totals.total)}</span>
              </div>
            </>
          ) : (
            <p className="empty empty-inset">{closed ? 'Este corte se cerró antes del desglose: solo guardó el total contado.' : 'Cuenta billetes y monedas arriba y aparecen aquí.'}</p>
          )}
        </div>
      </div>

      <header className="module-bar">
        <h2>Cobros por método de pago</h2>
        <span>{range(summary.from, summary.date)}</span>
      </header>
      {methods.length === 0 ? (
        <p className="empty empty-inset">Sin movimientos en esos días.</p>
      ) : (
        <div className="table-wrap">
          <table className="biz-table">
            <thead>
              <tr>
                <th>Método</th>
                <th className="num">Ventas</th>
                <th className="num">Servicios</th>
                <th className="num">Otros ingresos</th>
                <th className="num">Salidas</th>
                <th className="num">Neto</th>
              </tr>
            </thead>
            <tbody>
              {methods.map((row) => (
                <tr key={row.method}>
                  <td>
                    <strong>{row.method}</strong>
                  </td>
                  <td className="num">{money(row.ventas)}</td>
                  <td className="num">{money(row.servicios)}</td>
                  <td className="num">{money(row.otros)}</td>
                  <td className="num">{row.egresos ? `− ${money(row.egresos)}` : money(0)}</td>
                  <td className={`num ${row.neto >= 0 ? 'ok-text' : 'hot-text'}`}>{money(row.neto)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td>Total</td>
                <td className="num">{money(sum('ventas'))}</td>
                <td className="num">{money(sum('servicios'))}</td>
                <td className="num">{money(sum('otros'))}</td>
                <td className="num">{money(sum('egresos'))}</td>
                <td className="num">{money(sum('neto'))}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}

      <header className="module-bar">
        <h2>Facturado y sin factura</h2>
        <span>{range(summary.from, summary.date)}</span>
      </header>
      <div className="split-close">
        <SplitStatement title="Cierre facturado" part={split.facturado} />
        <SplitStatement title="Cierre sin factura" part={split.sinFactura} note="Ventas que salieron del inventario y servicios cobrados sin factura." />
      </div>

      {closed?.slips ? (
        <>
          <header className="module-bar">
            <h2>Boletas del corte</h2>
            <span>{money(closed.depositedAtClose ?? 0)}</span>
          </header>
          <div className="slip-report">
            {slipRows.map((slip) => {
              const photo = photoOf(slip.depositId)
              return (
                <article key={slip.kind} className="slip-card">
                  <h3>{slip.kind === 'servicios' ? 'Servicios' : 'Ventas'}</h3>
                  {slip.amount > 0 ? (
                    <>
                      <p className="num slip-amount">{money(slip.amount)}</p>
                      <p>
                        {slip.accountName} · boleta {slip.reference}
                      </p>
                      {photo ? (
                        <a href={photo} target="_blank" rel="noreferrer" className="slip-thumb">
                          {isPdfFile(photo) ? <span>PDF · abrir boleta</span> : <img src={photo} alt={`Boleta de ${slip.kind}`} />}
                        </a>
                      ) : (
                        <p className="hint">Sin foto de la boleta.</p>
                      )}
                    </>
                  ) : (
                    <p>
                      No se depositó. <b>Motivo:</b> {slip.reason}
                    </p>
                  )}
                </article>
              )
            })}
          </div>
        </>
      ) : null}

      <header className="module-bar">
        <h2>Movimientos</h2>
        <span>{summary.movements.length}</span>
      </header>
      <div className="table-wrap">
        <table className="biz-table">
          <tbody>
            {summary.movements.map((item: Movement) => (
              <tr key={item.id}>
                <td>
                  <strong>{item.concept}</strong>
                  <small>
                    {item.document} · {item.method}
                    {summary.from !== summary.date ? ` · ${longDate(item.date)}` : ''}
                    {item.type === 'ingreso' && item.method !== 'Pedido' ? (item.invoiced ? ' · con factura' : ' · sin factura') : ''}
                  </small>
                </td>
                <td className={`num ${item.type === 'ingreso' ? 'ok-text' : 'hot-text'}`}>
                  {item.type === 'ingreso' ? '+' : '−'} {money(item.amount)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function SplitStatement({ title, part, note }: { title: string; part: CashSplit['facturado']; note?: string }) {
  return (
    <div className="statement">
      <div className="head">
        <span>{title}</span>
        <span />
      </div>
      <div>
        <span>Ventas</span>
        <span>{money(part.ventas)}</span>
      </div>
      <div>
        <span>Servicios</span>
        <span>{money(part.servicios)}</span>
      </div>
      <div className="total">
        <span>Total</span>
        <span>{money(splitTotal(part))}</span>
      </div>
      {note ? (
        <div className="indent">
          <span>{note}</span>
          <span />
        </div>
      ) : null}
    </div>
  )
}

const USES: Record<BankAccount['use'], string> = { servicios: 'Servicios', ventas: 'Ventas', ambas: 'Servicios y ventas' }

function BankAccounts() {
  const { state, allows, updateSettings } = useStore()
  const list = state.settings.bankAccounts ?? []
  const canEdit = allows('negocio')
  const [form, setForm] = useState<{ name: string; bank: string; number: string; use: BankAccount['use'] }>({ name: '', bank: '', number: '', use: 'servicios' })
  const [error, setError] = useState('')

  function save(next: BankAccount[]) {
    updateSettings({ bankAccounts: next })
  }

  return (
    <div className="ledger">
      <header className="module-bar">
        <h2>Cuentas bancarias para las boletas</h2>
        <span>{list.filter((item) => item.active).length} activas</span>
      </header>
      {list.length === 0 ? (
        <p className="empty empty-inset">Todavía no hay cuentas. {canEdit ? 'Agrega la de servicios y la de ventas.' : 'El administrador las agrega aquí.'}</p>
      ) : (
        <div className="table-wrap">
          <table className="biz-table">
            <thead>
              <tr>
                <th>Cuenta</th>
                <th>Banco y número</th>
                <th>Se usa en</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.map((item) => (
                <tr key={item.id}>
                  <td>
                    <strong>{item.name}</strong>
                    {item.active ? null : <small>Desactivada</small>}
                  </td>
                  <td>
                    {item.bank} {item.number}
                  </td>
                  <td>{USES[item.use]}</td>
                  <td>
                    {canEdit ? (
                      <div className="row-actions">
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => save(list.map((row) => (row.id === item.id ? { ...row, active: !row.active } : row)))}>
                          {item.active ? 'Desactivar' : 'Activar'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => {
                            if (window.confirm(`¿Quitar la cuenta ${item.name}? Las boletas ya registradas se conservan.`)) save(list.filter((row) => row.id !== item.id))
                          }}
                        >
                          Quitar
                        </button>
                      </div>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {canEdit ? (
        <form
          className="biz-form"
          onSubmit={(event) => {
            event.preventDefault()
            if (!form.name.trim() || !form.bank.trim() || !form.number.trim()) {
              setError('Escribe el nombre, el banco y el número de la cuenta.')
              return
            }
            setError('')
            save([...list, { id: `cta-${Date.now().toString(36)}`, name: form.name.trim(), bank: form.bank.trim(), number: form.number.trim(), use: form.use, active: true }])
            setForm({ name: '', bank: '', number: '', use: form.use === 'servicios' ? 'ventas' : 'servicios' })
          }}
        >
          <div className="form-pair">
            <Field label="Nombre de la cuenta">
              <input value={form.name} onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))} placeholder="Ej. Cuenta de servicios" />
            </Field>
            <Field label="Banco">
              <input value={form.bank} onChange={(event) => setForm((current) => ({ ...current, bank: event.target.value }))} placeholder="Ej. Banco Industrial" />
            </Field>
            <Field label="Número de cuenta">
              <input value={form.number} onChange={(event) => setForm((current) => ({ ...current, number: event.target.value }))} />
            </Field>
            <Field label="Se usa en">
              <select value={form.use} onChange={(event) => setForm((current) => ({ ...current, use: event.target.value as BankAccount['use'] }))}>
                {Object.entries(USES).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <Flash error={error} />
          <button type="submit" className="btn btn-primary">
            Agregar cuenta
          </button>
        </form>
      ) : null}
    </div>
  )
}

function AdminCash({ state }: { state: Parameters<typeof depositRollup>[0] }) {
  const today = isoDate()
  const roll = depositRollup(state, today)
  const openFrom = [...roll.rows].reverse().find((row) => row.accumulated === 0)?.date
  const visible = roll.rows.filter((row) => !openFrom || row.date > openFrom).slice(-21)
  const differences = roll.rows.filter((row) => row.difference !== null && row.difference !== 0)
  return (
    <div className="ledger">
      <header className="module-bar">
        <h2>Lo que ve administración</h2>
        <span>{differences.length ? count(differences.length, 'día con diferencia', 'días con diferencia') : 'Sin diferencias'}</span>
      </header>
      <p className="section-note">Cada fila es un día. El acumulado junta esos días para el depósito. Si quien cerró contó otra cosa, la diferencia queda marcada.</p>
      <Metrics
        items={[
          { label: 'Vendieron', value: money(roll.sold), detail: 'Cobros de todos los días, sin pedidos' },
          { label: 'Van a depositar', value: money(Math.max(0, roll.toDeposit)), detail: 'Efectivo que todavía no tiene boleta', tone: 'ok' },
          { label: 'Acumulado', value: money(roll.toDeposit), detail: 'Suma de cada día, menos lo ya depositado' },
          {
            label: 'Diferencias',
            value: money(round2(differences.reduce((sum, row) => sum + (row.difference ?? 0), 0))),
            detail: differences.length ? 'El conteo del informe no cuadra con el día' : 'Los informes cuadran con lo cobrado',
            tone: differences.length ? 'bad' : undefined,
          },
        ]}
      />
      {visible.length === 0 ? (
        <p className="empty empty-inset">Todavía no hay días con cobros.</p>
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

function Deposits() {
  const { state, allows, recordDeposit, removeDeposit } = useStore()
  const today = isoDate()
  const onHand = cashOnHand(state, today)
  const suggested = onHand
  const since = sinceDeposit(state, today)
  const windowMethods = methodBreakdown(state.movements.filter((item) => since.from <= item.date && item.date <= today))
  const deposits = [...(state.deposits ?? [])].sort((a, b) => b.date.localeCompare(a.date) || b.at.localeCompare(a.at))
  const names = new Map(state.users.map((user) => [user.id, user.name]))
  const [form, setForm] = useState({ date: today, amount: suggested ? String(suggested) : '', bank: '', reference: '', note: '' })
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  return (
    <div className="ledger">
      <header className="module-bar">
        <h2>Depósitos al banco</h2>
        <span>{since.last ? `Último: ${longDate(since.last.date)}` : 'Sin depósitos'}</span>
      </header>
      <p className="section-note">Las boletas del corte quedan aquí solas. Este formulario es para un depósito suelto, fuera de un corte.</p>
      <div className="biz-split deposit-split">
        <div>
          <div className="statement">
            <div>
              <span>Efectivo de cada día, ya sumado</span>
              <span>{money(onHand)}</span>
            </div>
            <div className="total">
              <span>Total a depositar</span>
              <span>{money(suggested)}</span>
            </div>
          </div>
          <div className="statement">
            <div className="head">
              <span>Cobrado después del último depósito</span>
              <span />
            </div>
            {windowMethods.map((row) => (
              <div key={row.method}>
                <span>{row.method}{row.method === 'Efectivo' ? '' : ' · no se deposita'}</span>
                <span>{money(row.neto)}</span>
              </div>
            ))}
            <div className="total">
              <span>Total cobrado</span>
              <span>{money(round2(windowMethods.reduce((sum, row) => sum + row.neto, 0)))}</span>
            </div>
          </div>
        </div>
        <form
          className="biz-form"
          onSubmit={(event) => {
            event.preventDefault()
            const result = recordDeposit({ ...form, amount: amountOf(form.amount) })
            if (!result.ok) {
              setError(result.error)
              setNotice('')
              return
            }
            setError('')
            setNotice(`Depósito de ${money(result.value.amount)} registrado. El efectivo en caja bajó.`)
            const remaining = round2(Math.max(0, onHand - result.value.amount))
            setForm({ date: today, amount: remaining > 0 ? String(remaining) : '', bank: form.bank, reference: '', note: '' })
          }}
        >
          <p className="deposit-total">
            <span>Total a depositar ahora</span>
            <strong className="num">{money(suggested)}</strong>
          </p>
          <div className="form-pair">
            <Field label="Fecha">
              <input type="date" value={form.date} max={today} onChange={(event) => setForm({ ...form, date: event.target.value })} required />
            </Field>
            <Field label="Monto (Q)">
              <input
                className="num"
                inputMode="decimal"
                value={form.amount}
                placeholder={suggested ? String(suggested) : ''}
                onChange={(event) => setForm({ ...form, amount: event.target.value })}
                required
              />
            </Field>
            <Field label="Banco">
              <input value={form.bank} onChange={(event) => setForm({ ...form, bank: event.target.value })} placeholder="Ej. Banco Industrial" />
            </Field>
            <Field label="No. de boleta">
              <input value={form.reference} onChange={(event) => setForm({ ...form, reference: event.target.value })} required />
            </Field>
          </div>
          <Field label="Nota">
            <input value={form.note} onChange={(event) => setForm({ ...form, note: event.target.value })} placeholder="Opcional" />
          </Field>
          <Flash error={error} notice={notice} />
          <button type="submit" className="btn btn-primary">
            Registrar depósito de {money(amountOf(form.amount) || suggested)}
          </button>
        </form>
      </div>
      {deposits.length ? (
        <div className="table-wrap">
          <table className="biz-table">
            <thead>
              <tr>
                <th>Fecha</th>
                <th>Banco y boleta</th>
                <th className="num">Monto</th>
                <th>Registró</th>
                <th>Foto</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {deposits.map((item) => (
                <tr key={item.id}>
                  <td>{longDate(item.date)}</td>
                  <td>
                    <strong>{item.bank || 'Banco'}</strong>
                    <small>
                      Boleta {item.reference}
                      {item.kind ? ` · ${item.kind}` : ''}
                      {item.note ? ` · ${item.note}` : ''}
                    </small>
                  </td>
                  <td className="num">{money(item.amount)}</td>
                  <td>{names.get(item.userId ?? '') ?? '—'}</td>
                  <td>
                    {item.photo ? (
                      <a href={item.photo} target="_blank" rel="noreferrer" className="slip-thumb small">
                        {isPdfFile(item.photo) ? <span>PDF</span> : <img src={item.photo} alt={`Boleta ${item.reference}`} />}
                      </a>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td>
                    <button
                      type="button"
                      className="text-btn"
                      disabled={!allows('corte_depositos')}
                      onClick={() => {
                        if (!window.confirm(`¿Quitar el depósito de ${money(item.amount)}?`)) return
                        const result = removeDeposit(item.id)
                        setError(result.ok ? '' : result.error)
                        setNotice(result.ok ? 'Depósito quitado.' : '')
                      }}
                    >
                      Quitar
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  )
}
