import { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { COATS, METHODS, SERVICE_NAMES, SEXES, SIZES } from '../catalog'
import { clientKey, clientProfiles, type ClientProfile } from '../clients'
import { Constancia } from '../components/Constancia'
import { DayBoard } from '../components/DayBoard'
import { Dialog, Field, InvoiceChoice, StatusPill } from '../components/ui'
import { digits, formatName, isoDate, longDate, money, monthCells, monthStart, monthTitle, parseAmount, shiftMonth, show } from '../format'
import { CONTROL_PACKAGES, packageName, packageOf } from '../grooming'
import { useStore, type ChargeNote, type Result } from '../store'
import type { Appointment, AppointmentStatus, GroomingPackage } from '../types'
import { appointmentDue, overlaps, petFiles, petKey, SLOT_CAPACITY, visitMinutes, type PetFile } from '../visit'

type Draft = {
  petName: string
  date: string
  time: string
  status: AppointmentStatus
  clientName: string
  phone: string
  sex: string
  breed: string
  service: string
  packageId: GroomingPackage | ''
  size: string
  coat: string
  allergies: string
  age: string
  request: string
  coatRecovery: boolean
  special: '' | 'domicilio' | 'hospedaje'
  coatRecoveryAmount: string
  cost: string
  employeeCode: string
  petCode: string
  cancelReason: string
}

function petFields(pet: PetFile): Pick<Draft, 'petName' | 'breed' | 'sex' | 'size' | 'coat' | 'allergies' | 'age' | 'petCode'> {
  return {
    petName: pet.petName,
    breed: pet.breed,
    sex: pet.sex || 'Macho',
    size: pet.size || 'Pequeño',
    coat: pet.coat,
    allergies: pet.allergies,
    age: pet.age,
    petCode: pet.petCode ?? '',
  }
}

function Paw() {
  return (
    <svg viewBox="0 0 64 64">
      <ellipse cx="32" cy="40" rx="13" ry="15" />
      <ellipse cx="14" cy="24" rx="6.5" ry="8.5" transform="rotate(-18 14 24)" />
      <ellipse cx="25" cy="13" rx="6.2" ry="8.2" />
      <ellipse cx="40" cy="13" rx="6.2" ry="8.2" />
      <ellipse cx="51" cy="25" rx="6.5" ry="8.5" transform="rotate(16 51 25)" />
    </svg>
  )
}

function blankDraft(): Draft {
  return {
    petName: '',
    date: isoDate(),
    time: '09:00',
    status: 'pendiente',
    clientName: '',
    phone: '',
    sex: 'Macho',
    breed: '',
    service: 'Baño y corte',
    packageId: 'estandar',
    size: 'Pequeño',
    coat: '',
    allergies: '',
    age: '',
    request: '',
    coatRecovery: false,
    special: '',
    coatRecoveryAmount: '',
    cost: '',
    employeeCode: '',
    petCode: '',
    cancelReason: '',
  }
}

function fromAppointment(item: Appointment): Draft {
  return {
    petName: item.petName,
    date: item.date,
    time: item.time,
    status: item.status,
    clientName: item.clientName,
    phone: item.phone,
    sex: item.sex,
    breed: item.breed,
    service: item.service,
    packageId: item.packageId === null ? '' : item.packageId ?? (item.report ? packageOf(item.report) : ''),
    size: item.size,
    coat: item.coat,
    allergies: item.allergies,
    age: item.age ?? '',
    request: item.request ?? '',
    coatRecovery: Boolean(item.coatRecovery),
    special: item.special ?? '',
    coatRecoveryAmount: item.coatRecoveryAmount ? String(item.coatRecoveryAmount) : '',
    cost: String(item.cost),
    employeeCode: item.employeeCode ?? '',
    petCode: item.petCode ?? '',
    cancelReason: item.cancelReason ?? '',
  }
}

export function Citas() {
  const { state, currentUser, allows, addAppointment, updateAppointment, certifyFolio } = useStore()
  const workers = state.users.filter((item) => item.employeeCode && item.active)
  const today = isoDate()
  const [query, setQuery] = useState('')
  const [month, setMonth] = useState(() => monthStart(today))
  const [selected, setSelected] = useState(today)
  const [chipLimit, setChipLimit] = useState(3)
  const [sheet, setSheet] = useState<Appointment | null>(null)
  const [sheetIntent, setSheetIntent] = useState<'form' | 'print'>('form')
  const [completeTarget, setCompleteTarget] = useState<Appointment | null>(null)
  const [payMethod, setPayMethod] = useState<(typeof METHODS)[number]>('Efectivo')
  const [invoiced, setInvoiced] = useState(false)
  const [editing, setEditing] = useState<Appointment | 'new' | null>(null)
  const [draft, setDraft] = useState<Draft>(blankDraft())
  const [clientFocus, setClientFocus] = useState(false)
  const [formError, setFormError] = useState('')
  const [costTarget, setCostTarget] = useState<Appointment | null>(null)
  const [costValue, setCostValue] = useState('')
  const [costError, setCostError] = useState('')
  const [cashNote, setCashNote] = useState<ChargeNote | null>(null)
  const [cashError, setCashError] = useState('')
  const [completeError, setCompleteError] = useState('')
  const [cancelTarget, setCancelTarget] = useState<Appointment | null>(null)
  const [cancelReason, setCancelReason] = useState('')
  const [cancelError, setCancelError] = useState('')
  const [cancelNotice, setCancelNotice] = useState('')
  const [menuId, setMenuId] = useState<string | null>(null)
  const [params, setParams] = useSearchParams()

  useEffect(() => {
    const id = params.get('constancia')
    const pet = params.get('nueva')
    if (!id && !pet) return
    if (id) {
      const found = state.appointments.find((item) => item.id === id)
      if (found) setSheet(found)
    }
    if (pet) {
      const file = petFiles(state.appointments).find((item) => item.key === pet)
      setEditing('new')
      setPayMethod('Efectivo')
      setFormError('')
      setDraft({
        ...blankDraft(),
        date: today,
        employeeCode: currentUser?.employeeCode ?? '',
        ...(file
          ? { petName: file.petName, clientName: file.clientName, phone: file.phone, breed: file.breed, sex: file.sex || 'Macho', size: file.size || 'Pequeño', coat: file.coat, allergies: file.allergies, age: file.age }
          : {}),
      })
    }
    setParams({}, { replace: true })
  }, [params, setParams, state.appointments, today, currentUser?.employeeCode])

  useEffect(() => {
    const media = window.matchMedia('(max-width: 800px)')
    const apply = () => setChipLimit(media.matches ? 2 : 3)
    apply()
    media.addEventListener('change', apply)
    return () => media.removeEventListener('change', apply)
  }, [])

  useEffect(() => {
    if (!menuId) return
    function onPointer(event: PointerEvent) {
      const target = event.target
      if (target instanceof Element && target.closest('.slot-more')) return
      setMenuId(null)
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') setMenuId(null)
    }
    document.addEventListener('pointerdown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [menuId])

  const needle = query.trim().toLowerCase()
  const matches = (item: Appointment) => {
    if (!needle) return true
    return [item.clientName, item.petName, item.phone, item.breed, item.service, String(item.folio), item.employeeCode ?? '', item.request ?? '', item.age ?? '', item.cancelReason ?? '']
      .join(' ')
      .toLowerCase()
      .includes(needle)
  }

  const cells = useMemo(() => monthCells(month), [month])
  const monthKey = month.slice(0, 7)
  const byDay = useMemo(() => {
    const grouped = new Map<string, Appointment[]>()
    for (const item of state.appointments) {
      if (!matches(item)) continue
      grouped.set(item.date, [...(grouped.get(item.date) ?? []), item].sort((a, b) => a.time.localeCompare(b.time)))
    }
    return grouped
  }, [state.appointments, needle])
  const selectedItems = byDay.get(selected) ?? []
  const dayItems = state.appointments.filter((item) => item.date === selected)
  const pending = dayItems.filter((item) => item.status === 'pendiente').length
  const done = dayItems.filter((item) => item.status === 'completada').length
  const cancelled = dayItems.filter((item) => item.status === 'cancelada').length
  const sales = dayItems.filter((item) => item.status === 'completada').reduce((sum, item) => sum + item.cost, 0)
  const dayLabel = selected === today ? 'hoy' : longDate(selected)

  useEffect(() => {
    if (!needle) return
    const latest = state.appointments
      .filter((item) =>
        [item.clientName, item.petName, item.phone, item.breed, item.service, String(item.folio), item.employeeCode ?? '', item.request ?? '', item.age ?? '', item.cancelReason ?? '']
          .join(' ')
          .toLowerCase()
          .includes(needle),
      )
      .sort((a, b) => b.date.localeCompare(a.date) || b.time.localeCompare(a.time))[0]
    if (!latest) return
    setSelected(latest.date)
    setMonth(monthStart(latest.date))
  }, [needle, state.appointments])

  function openEdit(item: Appointment) {
    setEditing(item)
    setDraft(fromAppointment(item))
    setPayMethod('Efectivo')
    setFormError('')
  }

  function openNew(date = selected, time = '09:00') {
    setEditing('new')
    setPayMethod('Efectivo')
    setDraft({ ...blankDraft(), date, time, employeeCode: currentUser?.employeeCode ?? '' })
    setSelected(date)
    setMonth(monthStart(date))
    setFormError('')
  }

  /** Muestra lo que pasó en caja al guardar una cita, o por qué no se pudo. */
  function charged(result: Result<ChargeNote | null>) {
    if (!result.ok) {
      setCashError(result.error)
      setCashNote(null)
      return false
    }
    setCashError('')
    setCashNote(result.value)
    return true
  }

  function openCancel(item: Appointment) {
    setCancelTarget(item)
    setCancelReason(item.cancelReason ?? '')
    setCancelError('')
    setMenuId(null)
  }

  function moveAppointment(id: string, patch: { date?: string; time?: string }) {
    charged(updateAppointment(id, patch))
  }

  function patch<K extends keyof Draft>(key: K, value: Draft[K]) {
    setDraft((current) => ({ ...current, [key]: value }))
  }

  const profiles = useMemo(() => clientProfiles(state), [state])
  const clientMatches = useMemo(() => {
    const query = draft.clientName.trim().toLowerCase()
    if (query.length < 2) return []
    return profiles.filter((item) => item.name.toLowerCase().includes(query)).slice(0, 6)
  }, [profiles, draft.clientName])
  const pickedProfile = useMemo(() => {
    const phone = digits(draft.phone).slice(-8)
    if (phone.length >= 8) {
      const byPhone = profiles.filter((item) => digits(item.phone).slice(-8) === phone)
      if (byPhone.length === 1) return byPhone[0]
    }
    const name = draft.clientName.trim().toLowerCase()
    const byName = profiles.filter((item) => item.name.trim().toLowerCase() === name)
    return byName.length === 1 ? byName[0] : undefined
  }, [profiles, draft.clientName, draft.phone])
  const pickedPets = useMemo(() => {
    if (!pickedProfile) return []
    return petFiles(state.appointments).filter((pet) => clientKey(pet.phone, pet.clientName) === pickedProfile.key)
  }, [pickedProfile, state.appointments])

  function petsOf(profile: ClientProfile) {
    return petFiles(state.appointments).filter((pet) => clientKey(pet.phone, pet.clientName) === profile.key)
  }

  function chooseClient(profile: ClientProfile) {
    const pets = petsOf(profile)
    setDraft((current) => ({
      ...current,
      clientName: profile.name,
      phone: profile.phone || current.phone,
      ...(pets.length === 1 ? petFields(pets[0]) : {}),
    }))
    setClientFocus(false)
  }

  function closeMenu(run: () => void) {
    setMenuId(null)
    run()
  }

  function actions(item: Appointment) {
    const open = menuId === item.id
    return (
      <div className="slot-actions">
        {item.status === 'pendiente' ? (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => {
              setMenuId(null)
              setCompleteTarget(item)
              setCompleteError('')
              setPayMethod('Efectivo')
            }}
          >
            Completar
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => closeMenu(() => {
              setSheetIntent('form')
              setSheet(item)
            })}
          >
            Constancia
          </button>
        )}
        {item.status === 'cancelada' ? (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => openCancel(item)}>
            Motivo
          </button>
        ) : allows('citas_cancelar') ? (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => openCancel(item)}>
            Cancelar
          </button>
        ) : null}
        <div className="slot-more">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            aria-expanded={open}
            aria-haspopup="menu"
            onClick={() => setMenuId(open ? null : item.id)}
          >
            Más
          </button>
          {open ? (
            <div className="slot-menu" role="menu">
              <button type="button" role="menuitem" onClick={() => closeMenu(() => openEdit(item))}>
                Editar
              </button>
              {item.status === 'pendiente' ? (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => closeMenu(() => {
                    setSheetIntent('form')
                    setSheet(item)
                  })}
                >
                  Constancia
                </button>
              ) : null}
              <button
                type="button"
                role="menuitem"
                onClick={() => closeMenu(() => {
                  setSheetIntent('print')
                  setSheet(item)
                })}
              >
                Imprimir
              </button>
              {allows('costos') ? (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => closeMenu(() => {
                    setCostTarget(item)
                    setCostValue(String(item.cost))
                    setCostError('')
                  })}
                >
                  Editar costo
                </button>
              ) : null}
              {allows('fichas') ? (
                <Link role="menuitem" to={`/admin/fichas/${encodeURIComponent(petKey(item))}`} onClick={() => setMenuId(null)}>
                  Ficha
                </Link>
              ) : null}
              {allows('whatsapp') ? (
                <Link role="menuitem" to={`/admin/whatsapp?tel=${digits(item.phone)}`} onClick={() => setMenuId(null)}>
                  WhatsApp
                </Link>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    )
  }

  return (
    <section className="stack">
      <header className="page-head">
        <div>
          <p className="eyebrow">Operación</p>
          <h1>Citas</h1>
        </div>
        <button type="button" className="btn btn-primary" onClick={() => openNew()}>
          Nueva cita
        </button>
      </header>

      {cashError ? (
        <p className="form-error" role="alert">
          {cashError}
        </p>
      ) : null}
      {cancelNotice ? (
        <p className="banner" role="status">
          {cancelNotice}
        </p>
      ) : null}
      {cashNote ? (
        <p className="banner">
          {cashNote.removed
            ? `Se retiró ${cashNote.document} de caja.`
            : `${cashNote.created ? 'Caja' : 'Caja actualizada'}: ${cashNote.document} · ${money(cashNote.amount)}`}
        </p>
      ) : null}

      <div className="kpis">
        <article className="kpi">
          <span>Pendientes ({dayLabel})</span>
          <strong className="num hot">{pending}</strong>
        </article>
        <article className="kpi">
          <span>Completadas ({dayLabel})</span>
          <strong className="num ok">{done}</strong>
        </article>
        <article className="kpi">
          <span>Canceladas ({dayLabel})</span>
          <strong className="num">{cancelled}</strong>
        </article>
        <article className="kpi">
          <span>Ventas ({dayLabel})</span>
          <strong className="num cyan">{money(sales)}</strong>
        </article>
      </div>

      <form
        className="filters filters-search"
        onSubmit={(event) => {
          event.preventDefault()
        }}
      >
        <Field label="Buscar">
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Teléfono, cliente, mascota..."
          />
        </Field>
      </form>

      <div className="agenda">
      <section className="cal" aria-label="Calendario de citas">
        <header className="cal-head">
          <h2>{monthTitle(month)}</h2>
          <div className="cal-tools">
            <button type="button" className="cal-arrow" aria-label="Mes anterior" onClick={() => setMonth((current) => shiftMonth(current, -1))}>
              ‹
            </button>
            <button type="button" className="cal-arrow" aria-label="Mes siguiente" onClick={() => setMonth((current) => shiftMonth(current, 1))}>
              ›
            </button>
            <button type="button" className="cal-add" aria-label="Nueva cita" onClick={() => openNew(selected)}>
              +
            </button>
          </div>
        </header>
        <div className="cal-grid">
          {['D', 'L', 'M', 'M', 'J', 'V', 'S'].map((label, index) => (
            <span key={`${label}-${index}`} className="cal-dow">
              {label}
            </span>
          ))}
          {cells.map((iso) => {
            const items = byDay.get(iso) ?? []
            const visible = items.slice(0, chipLimit)
            const extra = items.length - visible.length
            const inMonth = iso.startsWith(monthKey)
            return (
              <button
                key={iso}
                type="button"
                aria-pressed={iso === selected}
                aria-label={`${longDate(iso)}, ${items.length === 1 ? '1 cita' : `${items.length} citas`}`}
                className={['cal-day', inMonth ? '' : 'out', iso === selected ? 'selected' : '', iso === today ? 'today' : ''].filter(Boolean).join(' ')}
                onClick={() => setSelected(iso)}
                onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => {
                  event.preventDefault()
                  const id = event.dataTransfer.getData('text/pups-id')
                  const time = event.dataTransfer.getData('text/pups-time')
                  if (!id || !time) return
                  moveAppointment(id, { date: iso, time })
                  setSelected(iso)
                  setMonth(monthStart(iso))
                }}
              >
                <span className="cal-num">{Number(iso.slice(8))}</span>
                {visible.map((item) => (
                  <span
                    key={item.id}
                    className={`cal-chip ${item.status}`}
                    draggable
                    onDragStart={(event) => {
                      event.stopPropagation()
                      event.dataTransfer.setData('text/pups-id', item.id)
                      event.dataTransfer.setData('text/pups-time', item.time)
                      event.dataTransfer.effectAllowed = 'move'
                    }}
                  >
                    <b>{item.time.slice(0, 5)}</b>
                    <span>{formatName(item.petName)}</span>
                  </span>
                ))}
                {extra > 0 ? <span className="cal-more">+{extra}</span> : null}
              </button>
            )
          })}
        </div>
      </section>

      <section className="day-column">
        <header className="day-head">
          <div>
            <h2>{selected === today ? 'Hoy' : longDate(selected)}</h2>
            {selected === today ? <p>{longDate(selected)}</p> : null}
          </div>
          <span className="day-count">
            {selectedItems.length} {selectedItems.length === 1 ? 'cita' : 'citas'}
          </span>
        </header>
        <DayBoard
          items={selectedItems}
          onMove={(id, time) => moveAppointment(id, { time })}
          onCreate={(time) => openNew(selected, time)}
        />
      </section>
      </div>

      <section className="module-panel">
        <header className="module-bar">
          <h2>Detalle del día</h2>
          <span>
            {selectedItems.length} {selectedItems.length === 1 ? 'cita' : 'citas'}
          </span>
        </header>
        {selectedItems.length === 0 ? (
          <p className="empty">Este día no tiene citas. El + del calendario abre una aquí.</p>
        ) : (
          <div className="schedule">
            {selectedItems.map((item) => (
              <article key={item.id} className="slot">
                <time className="num">{item.time}</time>
                <div>
                  <strong>
                    #{item.folio} · {formatName(item.petName)}
                    {item.petCode ? ` · ${item.petCode}` : ''}
                  </strong>
                  <span>
                    {formatName(item.clientName)} · {show(item.service)}
                    {packageName(item.packageId) ? ` · ${packageName(item.packageId)}` : ''} · {visitMinutes(item)} min
                    {item.size?.trim() ? ` · ${item.size.trim()}` : ''}
                    {item.age?.trim() ? ` · ${item.age.trim()}` : ''}
                    {item.employeeCode ? ` · ${item.employeeCode}` : ''}
                  </span>
                  {item.coatRecovery ? (
                    <em className="slot-note">Recuperación de manto{item.coatRecoveryAmount ? ` · ${money(item.coatRecoveryAmount)}` : ''}</em>
                  ) : null}
                  {item.request?.trim() ? <span className="hint">{item.request.trim()}</span> : null}
                  {item.status === 'cancelada' && item.cancelReason?.trim() ? (
                    <em className="slot-note">Cancelada: {item.cancelReason.trim()}</em>
                  ) : null}
                  {(() => {
                    const peers = state.appointments.filter((other) => overlaps(item, other))
                    if (peers.length === 0) return null
                    return (
                      <em className="clash">
                        {peers.length + 1}/{SLOT_CAPACITY} en este horario ·{' '}
                        {peers.map((other) => `${formatName(other.petName)} ${other.time}`).join(', ')}
                      </em>
                    )
                  })()}
                </div>
                <StatusPill status={item.status} />
                <b className="num">{money(appointmentDue(item))}</b>
                {actions(item)}
              </article>
            ))}
          </div>
        )}
      </section>

      {state.leads.length > 0 ? (
        <section>
          <h2>Mensajes del sitio</h2>
          <div className="records">
            {state.leads.map((lead) => (
              <article key={lead.id} className="record">
                <header>
                  <div>
                    <strong>{lead.name}</strong>
                    <span>{lead.phone || 'Sin teléfono'}</span>
                  </div>
                </header>
                <p>{lead.message}</p>
              </article>
            ))}
          </div>
        </section>
      ) : null}

      {sheet ? (
        <Constancia
          appointment={sheet}
          history={state.appointments}
          intent={sheetIntent}
          onClose={() => setSheet(null)}
          onSave={(patch) => {
            const result = updateAppointment(sheet.id, patch)
            if (!result.ok) return result.error
            setSheet((current) => (current ? { ...current, ...patch } : current))
            return null
          }}
        />
      ) : null}

      {editing ? (
        <Dialog labelledBy="edit-title" onClose={() => setEditing(null)}>
          <form
            className="drawer cita-form"
            onSubmit={(event) => {
              event.preventDefault()
              if (!draft.clientName.trim() || !draft.phone.trim() || !draft.petName.trim() || !draft.date || !draft.time) {
                setFormError('Cliente, teléfono, mascota, fecha y hora son obligatorios.')
                return
              }
              const cost = parseAmount(draft.cost)
              if (!Number.isFinite(cost) || cost < 0) {
                setFormError('El costo debe ser un número válido.')
                return
              }
              const extraRaw = draft.coatRecoveryAmount.trim()
              const extra = extraRaw === '' ? 0 : parseAmount(extraRaw)
              if (draft.coatRecovery && (!Number.isFinite(extra) || extra < 0)) {
                setFormError('El cobro de recuperación de manto debe ser un número válido.')
                return
              }
              const cancelReason = draft.cancelReason.trim()
              if (draft.status === 'cancelada' && !cancelReason) {
                setFormError('Escribe el motivo de la cancelación.')
                return
              }
              const packageId = draft.packageId || null
              const previous = editing === 'new' ? undefined : editing.report
              const age = draft.age.trim()
              const report = previous
                ? { ...previous, age, packageId: packageId ?? previous.packageId, plan: packageId === 'premium' ? 'premium' as const : packageId ? 'grooming' as const : previous.plan }
                : undefined
              const payload = {
                petName: draft.petName.trim(),
                date: draft.date,
                time: draft.time,
                status: draft.status,
                clientName: draft.clientName.trim(),
                phone: draft.phone.trim(),
                sex: draft.sex,
                breed: draft.breed.trim(),
                service: draft.service,
                packageId,
                ...(report ? { report } : {}),
                size: draft.size,
                coat: draft.coat,
                allergies: draft.allergies.trim(),
                age: age || undefined,
                request: draft.request.trim() || undefined,
                coatRecovery: draft.coatRecovery || undefined,
                special: draft.special || undefined,
                coatRecoveryAmount: draft.coatRecovery && extra > 0 ? extra : undefined,
                cost: allows('costos') || editing === 'new' ? cost : editing.cost,
                employeeCode: draft.employeeCode,
                petCode: draft.petCode.trim() || undefined,
                cancelReason: draft.status === 'cancelada' ? cancelReason : undefined,
              }
              const charging = allows('citas_cobrar') && payload.status === 'completada' && (editing === 'new' || editing.status !== 'completada')
              const method = charging ? payMethod : undefined
              const result = editing === 'new' ? addAppointment(payload, method, invoiced) : updateAppointment(editing.id, payload, method, invoiced)
              if (!result.ok) {
                setFormError(result.error)
                return
              }
              if (editing === 'new') {
                setCashNote(null)
                setCashError('')
              } else charged(result as Result<ChargeNote | null>)
              setEditing(null)
            }}
          >
            <header className="cita-mast">
              <span className="cita-paws" aria-hidden="true">
                <Paw />
                <Paw />
                <Paw />
                <Paw />
                <Paw />
              </span>
              <div>
                <p>Agenda</p>
                <h2 id="edit-title">{editing === 'new' ? 'Nueva cita' : `Editar #${editing.folio}`}</h2>
                <span>
                  {longDate(draft.date)} · {draft.time || 'sin hora'}
                </span>
              </div>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(null)}>
                Cerrar
              </button>
            </header>
            <div className="drawer-grid">
              <div className="client-field">
                <Field label="Cliente">
                  <input
                    value={draft.clientName}
                    autoComplete="off"
                    required
                    onFocus={() => setClientFocus(true)}
                    onBlur={() => {
                      setClientFocus(false)
                      const name = draft.clientName.trim().toLowerCase()
                      const exact = profiles.filter((item) => item.name.trim().toLowerCase() === name)
                      if (exact.length !== 1) return
                      const pets = petsOf(exact[0])
                      setDraft((current) => ({
                        ...current,
                        clientName: exact[0].name,
                        phone: current.phone.trim() ? current.phone : exact[0].phone,
                        ...(pets.length === 1 && !current.petName.trim() ? petFields(pets[0]) : {}),
                      }))
                    }}
                    onChange={(event) => {
                      patch('clientName', event.target.value)
                      setClientFocus(true)
                    }}
                  />
                </Field>
                {clientFocus && clientMatches.length > 0 ? (
                  <ul className="client-suggest" role="listbox">
                    {clientMatches.map((profile) => (
                      <li key={profile.key}>
                        <button
                          type="button"
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => chooseClient(profile)}
                        >
                          <strong>{formatName(profile.name)}</strong>
                          <small>
                            {profile.phone || 'Sin teléfono'}
                            {profile.pets.length
                              ? ` · ${profile.pets.map((pet) => formatName(pet.name)).join(', ')}`
                              : ''}
                          </small>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
              <Field label="Teléfono">
                <input value={draft.phone} onChange={(event) => patch('phone', event.target.value)} required />
              </Field>
              {pickedProfile && pickedPets.length > 0 ? (
                <div className="field-wide">
                  <p className="hint">
                    {pickedPets.length === 1
                      ? `Cliente conocido. Se cargaron los datos de ${formatName(pickedPets[0].petName)}. Ajusta solo lo de la mascota.`
                      : `${formatName(pickedProfile.name)} tiene ${pickedPets.length} mascotas. Elige cuál y ajusta sus datos.`}
                  </p>
                  <div className="pet-picks">
                    {pickedPets.map((pet) => (
                      <button
                        key={pet.key}
                        type="button"
                        aria-pressed={draft.petName.trim().toLowerCase() === pet.petName.trim().toLowerCase()}
                        onClick={() => setDraft((current) => ({ ...current, ...petFields(pet) }))}
                      >
                        {formatName(pet.petName)}
                        {pet.breed ? ` · ${pet.breed}` : ''}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}
              <Field label="Mascota">
                <input value={draft.petName} onChange={(event) => patch('petName', event.target.value)} required />
              </Field>
              <Field label="Código de mascota">
                <input
                  className="num"
                  value={draft.petCode}
                  onChange={(event) => patch('petCode', event.target.value)}
                  placeholder={editing === 'new' ? 'Se asigna al guardar' : 'P-1001'}
                />
              </Field>
              <Field label="Fecha">
                <input type="date" value={draft.date} onChange={(event) => patch('date', event.target.value)} required />
              </Field>
              <Field label="Hora">
                <input type="time" value={draft.time} onChange={(event) => patch('time', event.target.value)} required />
              </Field>
              <Field label="Empleado">
                <select value={draft.employeeCode} onChange={(event) => patch('employeeCode', event.target.value)}>
                  <option value="">Sin código</option>
                  {workers.map((worker) => (
                    <option key={worker.id} value={worker.employeeCode}>
                      {worker.employeeCode} · {[worker.name, worker.lastName].filter(Boolean).join(' ')}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Estado">
                <select value={draft.status} onChange={(event) => patch('status', event.target.value as AppointmentStatus)}>
                  <option value="pendiente">Pendiente</option>
                  <option value="completada">Completada</option>
                  <option value="cancelada" disabled={!allows('citas_cancelar') && (editing === 'new' || editing.status !== 'cancelada')}>
                    Cancelada
                  </option>
                </select>
              </Field>
              {draft.status === 'cancelada' ? (
                <Field label="Motivo de la cancelación">
                  <textarea
                    rows={2}
                    value={draft.cancelReason}
                    onChange={(event) => patch('cancelReason', event.target.value)}
                    placeholder="El perrito no se dejó"
                  />
                </Field>
              ) : null}
              {allows('citas_cobrar') && draft.status === 'completada' && (editing === 'new' || editing.status !== 'completada') ? (
                <>
                  <Field label="Medio de pago">
                    <select value={payMethod} onChange={(event) => setPayMethod(event.target.value as (typeof METHODS)[number])}>
                      {METHODS.map((method) => (
                        <option key={method}>{method}</option>
                      ))}
                    </select>
                  </Field>
                  <InvoiceChoice value={invoiced} onChange={setInvoiced} />
                </>
              ) : null}
              <Field label="Sexo">
                <select value={draft.sex} onChange={(event) => patch('sex', event.target.value)}>
                  {SEXES.map((sex) => (
                    <option key={sex}>{sex}</option>
                  ))}
                </select>
              </Field>
              <Field label="Raza">
                <input value={draft.breed} onChange={(event) => patch('breed', event.target.value)} />
              </Field>
              <Field label="Edad">
                <input value={draft.age} onChange={(event) => patch('age', event.target.value)} placeholder="2 años" />
              </Field>
              <Field label="Tamaño">
                <select value={draft.size} onChange={(event) => patch('size', event.target.value)}>
                  {(draft.size && !(SIZES as readonly string[]).includes(draft.size) ? [draft.size, ...SIZES] : SIZES).map((size) => (
                    <option key={size}>{size}</option>
                  ))}
                </select>
              </Field>
              <Field label="Servicio">
                <select value={draft.service} onChange={(event) => patch('service', event.target.value)}>
                  <option value="">Por definir</option>
                  {SERVICE_NAMES.map((service) => (
                    <option key={service}>{service}</option>
                  ))}
                </select>
              </Field>
              <Field label="Paquete">
                <div className="choice-row" role="group" aria-label="Paquete">
                  {CONTROL_PACKAGES.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      aria-pressed={draft.packageId === item.id}
                      onClick={() => patch('packageId', item.id)}
                    >
                      {item.label}
                    </button>
                  ))}
                  <button type="button" aria-pressed={draft.packageId === ''} onClick={() => patch('packageId', '')}>
                    Sin paquete
                  </button>
                </div>
              </Field>
              <Field label="Pelaje">
                <select value={draft.coat} onChange={(event) => patch('coat', event.target.value)}>
                  <option value="">Sin anotar</option>
                  {COATS.map((coat) => (
                    <option key={coat}>{coat}</option>
                  ))}
                </select>
              </Field>
              <Field label="Enf. / alergias">
                <input value={draft.allergies} onChange={(event) => patch('allergies', event.target.value)} />
              </Field>
              <div className="field-wide">
                <Field label="Requerimiento del cliente">
                  <textarea
                    rows={2}
                    value={draft.request}
                    onChange={(event) => patch('request', event.target.value)}
                    placeholder="Algo extra además del baño"
                  />
                </Field>
              </div>
              <Field label="Tipo de servicio">
                <select value={draft.special} onChange={(event) => patch('special', event.target.value as Draft['special'])}>
                  <option value="">Normal</option>
                  <option value="domicilio">Domicilio</option>
                  <option value="hospedaje">Hospedaje</option>
                </select>
              </Field>
              <div className="field-wide coat-extra">
                <label className="check-line">
                  <input
                    type="checkbox"
                    checked={draft.coatRecovery}
                    onChange={(event) => patch('coatRecovery', event.target.checked)}
                  />
                  Recuperación de manto
                </label>
                <p className="hint">Adicional al servicio. Se cobra aparte del baño y del paquete.</p>
                {draft.coatRecovery ? (
                  <Field label="Cobro extra (Q)">
                    <input
                      className="num"
                      inputMode="decimal"
                      value={draft.coatRecoveryAmount}
                      onChange={(event) => patch('coatRecoveryAmount', event.target.value)}
                      placeholder="0.00"
                    />
                  </Field>
                ) : null}
              </div>
              {allows('costos') || editing === 'new' ? (
                <Field label="Costo (Q)">
                  <input
                    className="num"
                    inputMode="decimal"
                    value={draft.cost}
                    onChange={(event) => patch('cost', event.target.value)}
                  />
                </Field>
              ) : null}
            </div>
            {formError ? <p className="form-error">{formError}</p> : null}
            <button type="submit" className="btn btn-primary">
              Guardar
            </button>
          </form>
        </Dialog>
      ) : null}

      {cancelTarget ? (
        <Dialog labelledBy="cancel-title" onClose={() => setCancelTarget(null)}>
          <form
            className="dialog"
            onSubmit={(event) => {
              event.preventDefault()
              const reason = cancelReason.trim()
              if (!reason) {
                setCancelError('Escribe el motivo de la cancelación.')
                return
              }
              const editingReason = cancelTarget.status === 'cancelada'
              const result = updateAppointment(
                cancelTarget.id,
                editingReason ? { cancelReason: reason } : { status: 'cancelada', cancelReason: reason },
              )
              if (!result.ok) {
                setCancelError(result.error)
                return
              }
              charged(result)
              setCancelNotice(
                editingReason
                  ? `Motivo de #${cancelTarget.folio} actualizado. La constancia sigue guardada.`
                  : `Cita #${cancelTarget.folio} cancelada. La constancia queda guardada para enviarla al cliente.`,
              )
              setCancelTarget(null)
            }}
          >
            <h2 id="cancel-title">{cancelTarget.status === 'cancelada' ? 'Motivo' : 'Cancelar'} #{cancelTarget.folio}</h2>
            <p className="hint">
              {formatName(cancelTarget.petName)} · {formatName(cancelTarget.clientName)}. La constancia no se borra: pueden abrirla y mandarla por WhatsApp.
            </p>
            <Field label="Motivo de la cancelación">
              <textarea
                rows={3}
                value={cancelReason}
                onChange={(event) => setCancelReason(event.target.value)}
                placeholder="El perrito no se dejó"
                autoFocus
              />
            </Field>
            {cancelError ? <p className="form-error">{cancelError}</p> : null}
            <div className="overlay-actions">
              <button type="button" className="btn btn-ghost" onClick={() => setCancelTarget(null)}>
                Volver
              </button>
              <button type="submit" className="btn btn-primary">
                {cancelTarget.status === 'cancelada' ? 'Guardar motivo' : 'Cancelar cita'}
              </button>
            </div>
          </form>
        </Dialog>
      ) : null}

      {completeTarget ? (
        <Dialog labelledBy="done-title" onClose={() => setCompleteTarget(null)}>
          <form
            className="dialog"
            onSubmit={(event) => {
              event.preventDefault()
              const result = updateAppointment(completeTarget.id, { status: 'completada' }, allows('citas_cobrar') ? payMethod : undefined, allows('citas_cobrar') ? invoiced : false)
              if (!result.ok) {
                setCompleteError(result.error)
                return
              }
              charged(result)
              setCompleteTarget(null)
              if (invoiced && allows('citas_cobrar')) {
                void certifyFolio(completeTarget.folio).then((message) => { if (message) setCashError(message) })
              }
            }}
          >
            <h2 id="done-title">Completar #{completeTarget.folio}</h2>
            <p className="hint">
              {formatName(completeTarget.petName)} · {money(appointmentDue(completeTarget))}.
              {completeTarget.coatRecovery ? ' Incluye recuperación de manto.' : ''}
              {allows('citas_cobrar') ? ' El cobro entra a caja con este medio.' : ' Queda completada. El cobro lo registra quien puede cobrar citas.'}
            </p>
            {allows('citas_cobrar') ? (
              <>
                <Field label="Medio de pago">
                  <select value={payMethod} onChange={(event) => setPayMethod(event.target.value as (typeof METHODS)[number])}>
                    {METHODS.map((method) => (
                      <option key={method}>{method}</option>
                    ))}
                  </select>
                </Field>
                <InvoiceChoice value={invoiced} onChange={setInvoiced} />
              </>
            ) : null}
            {completeError ? <p className="form-error">{completeError}</p> : null}
            <div className="overlay-actions">
              <button type="button" className="btn btn-ghost" onClick={() => setCompleteTarget(null)}>
                Volver
              </button>
              <button type="submit" className="btn btn-primary">
                {allows('citas_cobrar') ? 'Completar y cobrar' : 'Completar'}
              </button>
            </div>
          </form>
        </Dialog>
      ) : null}

      {costTarget ? (
        <Dialog labelledBy="cost-title" onClose={() => setCostTarget(null)}>
          <form
            className="dialog"
            onSubmit={(event) => {
              event.preventDefault()
              const value = parseAmount(costValue)
              if (!Number.isFinite(value) || value < 0) {
                setCostError('Escribe un monto válido.')
                return
              }
              const result = updateAppointment(costTarget.id, { cost: value })
              if (!result.ok) {
                setCostError(result.error)
                return
              }
              charged(result)
              setCostTarget(null)
            }}
          >
            <h2 id="cost-title">Editar costo · #{costTarget.folio}</h2>
            <Field label="Costo (Q)">
              <input className="num" inputMode="decimal" value={costValue} onChange={(event) => setCostValue(event.target.value)} autoFocus />
            </Field>
            {costError ? <p className="form-error">{costError}</p> : null}
            <div className="overlay-actions">
              <button type="button" className="btn btn-ghost" onClick={() => setCostTarget(null)}>
                Cancelar
              </button>
              <button type="submit" className="btn btn-amber">
                Guardar costo
              </button>
            </div>
          </form>
        </Dialog>
      ) : null}
    </section>
  )
}
