import { useState } from 'react'
import { EXPENSE_METHODS } from '../catalog'
import { amountOf, Field, Flash } from '../components/ui'
import { isoDate, money } from '../format'
import { areaLabel, findExpenseAuth, normalizeExpenseCode, PETTY_CASH, pettyBalance } from '../ops'
import { useStore } from '../store'

export function ReportarGasto() {
  const { state, reportExpenseAuth } = useStore()
  const [code, setCode] = useState('')
  const [concept, setConcept] = useState('')
  const [amount, setAmount] = useState('')
  const [date, setDate] = useState(isoDate())
  const [method, setMethod] = useState<string>(PETTY_CASH)
  const [notes, setNotes] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const normalized = normalizeExpenseCode(code)
  const match = normalized.length >= 4 ? findExpenseAuth(state, normalized) : undefined
  const pending = match?.status === 'pendiente' ? match : undefined
  const petty = pettyBalance(state.movements)
  const lookupError = !match ? '' : match.status === 'usado' ? 'Ese código ya se usó.' : match.status === 'anulado' ? 'Esa autorización se anuló.' : ''

  return (
    <section className="stack">
      <header className="page-head">
        <div>
          <h1>Reportar gasto</h1>
          <p className="lede">Escribe el código que te dieron al autorizar el gasto. Si se gastó menos, reporta lo que sí se gastó. El código se usa una sola vez.</p>
        </div>
      </header>
      <form
        className="ledger biz-form"
        onSubmit={(event) => {
          event.preventDefault()
          const result = reportExpenseAuth({
            code,
            amount: amountOf(amount),
            concept,
            notes,
            date,
            method,
          })
          if (!result.ok) {
            setError(result.error)
            setNotice('')
            return
          }
          setError('')
          setNotice(`Quedó el gasto ${result.value.movement.document} por ${money(result.value.movement.amount)} con el código ${result.value.auth.code}.`)
          setCode('')
          setConcept('')
          setAmount('')
          setNotes('')
          setDate(isoDate())
        }}
      >
        <Field label="Código">
          <input
            value={code}
            onChange={(event) => {
              setCode(event.target.value)
              setError('')
            }}
            autoCapitalize="characters"
            autoComplete="off"
            placeholder="Ej. P7K2"
            required
          />
        </Field>
        {pending ? (
          <div className="auth-card">
            <strong>{pending.concept}</strong>
            <p>
              Autorizado hasta {money(pending.amount)} · {pending.category} · {areaLabel(pending.area)}
            </p>
          </div>
        ) : null}
        <Flash error={error || (normalized.length >= 4 ? lookupError : '')} notice={notice} />
        {pending ? (
          <>
            <Field label="Qué se compró">
              <input value={concept} onChange={(event) => setConcept(event.target.value)} placeholder={pending.concept} required />
            </Field>
            <div className="form-pair">
              <Field label="Monto (Q)">
                <input className="num" inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} required />
              </Field>
              <Field label="Fecha">
                <input type="date" value={date} max={isoDate()} onChange={(event) => setDate(event.target.value)} required />
              </Field>
            </div>
            <p className="hint">No puede pasar de {money(pending.amount)}.</p>
            <Field label="Pagado con">
              <select value={method} onChange={(event) => setMethod(event.target.value)}>
                {EXPENSE_METHODS.map((item) => (
                  <option key={item}>{item}</option>
                ))}
              </select>
            </Field>
            {method === PETTY_CASH ? <p className="hint">En caja chica hay {money(petty)}.</p> : null}
            <Field label="Detalle">
              <input value={notes} onChange={(event) => setNotes(event.target.value)} placeholder="Proveedor, factura…" />
            </Field>
            <button type="submit" className="btn btn-primary">
              Reportar gasto
            </button>
          </>
        ) : null}
      </form>
    </section>
  )
}
