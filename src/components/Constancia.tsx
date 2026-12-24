import QRCode from 'qrcode'
import { useEffect, useMemo, useState } from 'react'
import { flushSync } from 'react-dom'
import { Link } from 'react-router-dom'
import { Dialog, Field } from './ui'
import { SEXES } from '../catalog'
import { constanciaPdf, loadJpeg, saveConstanciaPdf } from '../constanciaPdf'
import { digits, formatName, longDate, money, newId } from '../format'
import { useStore } from '../store'
import { BEHAVIOR_AREAS, EGRESO_GROUPS, EGRESO_ITEMS, GROOMING_PACKAGES, INGRESO_ITEMS, packageLabel, PHOTO_SLOTS, readReport } from '../grooming'
import { shrinkImage } from '../image'
import type { Appointment, BehaviorArea, CheckItem, GroomingPackage, GroomingReport, Mark } from '../types'
import { applyPlan, priceFor, type PlanId } from '../visit'
import { WORK_ACTIVITIES, workLabel } from '../work'

type Draft = {
  clientName: string
  phone: string
  petName: string
  breed: string
  sex: string
  allergies: string
  report: GroomingReport
}

function fromAppointment(appointment: Appointment): Draft {
  const report = readReport(appointment.report)
  if (!appointment.report && appointment.packageId) {
    report.packageId = appointment.packageId
    report.plan = appointment.packageId === 'premium' ? 'premium' : 'grooming'
  }
  if (!report.photos[0] && appointment.beforePhoto) report.photos[0] = appointment.beforePhoto
  if (!report.photos[2] && appointment.afterPhoto) report.photos[2] = appointment.afterPhoto
  if (!report.age.trim() && appointment.age?.trim()) report.age = appointment.age.trim()
  return {
    clientName: appointment.clientName,
    phone: appointment.phone,
    petName: appointment.petName,
    breed: appointment.breed,
    sex: appointment.sex || 'Macho',
    allergies: appointment.allergies,
    report,
  }
}

/** La hoja tiene que salir del diálogo fijo antes de imprimir; si no, el PDF del celular queda en blanco. */
function armConstanciaPrint() {
  const on = () => document.body.classList.add('constancia-print')
  const off = () => {
    document.body.classList.remove('constancia-print')
    window.removeEventListener('beforeprint', on)
    window.removeEventListener('afterprint', off)
  }
  on()
  window.addEventListener('beforeprint', on)
  window.addEventListener('afterprint', off)
}

/** El QR se arma aquí, sin pedirlo a otra página: así sale siempre al imprimir y al guardar el PDF. */
function qrJpegUrl(text: string) {
  const canvas = document.createElement('canvas')
  return QRCode.toDataURL(canvas, text, { type: 'image/jpeg', margin: 2, width: 360, errorCorrectionLevel: 'M' })
}

/** QR en SVG, armado al momento: está listo antes de abrir el cuadro de imprimir. */
function qrSvgUrl(text: string) {
  try {
    const qr = QRCode.create(text, { errorCorrectionLevel: 'M' })
    const size = qr.modules.size
    const margin = 2
    let path = ''
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        if (qr.modules.data[y * size + x]) path += `M${x + margin} ${y + margin}h1v1h-1z`
      }
    }
    const side = size + margin * 2
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${side} ${side}" shape-rendering="crispEdges"><rect width="${side}" height="${side}" fill="#fff"/><path d="${path}" fill="#17191d"/></svg>`
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
  } catch {
    return ''
  }
}

function useQr(text: string) {
  return useMemo(() => (text ? qrSvgUrl(text) : ''), [text])
}

function markLabel(value: Mark) {
  if (value === 'si') return 'Sí'
  if (value === 'no') return 'No'
  return ''
}

export function Constancia({
  appointment,
  history,
  intent = 'form',
  embedded = false,
  onClose,
  onSave,
}: {
  appointment: Appointment
  history: Appointment[]
  intent?: 'form' | 'print'
  embedded?: boolean
  onClose: () => void
  /** Devuelve el motivo si no se pudo guardar. */
  onSave: (patch: Partial<Appointment>) => string | null
}) {
  const { allows, signWork, state } = useStore()
  const live = state.appointments.find((item) => item.id === appointment.id) ?? appointment
  const [picked, setPicked] = useState<string[]>([])
  const [pin, setPin] = useState('')
  const [workNote, setWorkNote] = useState('')
  const [workError, setWorkError] = useState('')
  const [signing, setSigning] = useState(false)
  const [draft, setDraft] = useState<Draft>(() => fromAppointment(appointment))
  const [saved, setSaved] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [printError, setPrintError] = useState('')
  const [fileNote, setFileNote] = useState('')
  const report = draft.report
  const suggested = priceFor(report.plan, appointment.size)
  const photoCount = report.photos.filter((item) => Boolean(item?.trim())).length
  const cancelNote = appointment.status === 'cancelada' ? appointment.cancelReason?.trim() ?? '' : ''

  useEffect(() => {
    if (intent !== 'print') return
    if (!report.photos.some((item) => item?.trim())) {
      setPrintError('Para imprimir o enviar la constancia hace falta al menos una foto.')
      return
    }
    const frame = window.requestAnimationFrame(() => {
      armConstanciaPrint()
      void document.body.offsetHeight
      window.print()
    })
    return () => window.cancelAnimationFrame(frame)
  }, [intent])

  const tutors = useMemo(() => {
    const byName = new Map<string, Appointment>()
    for (const item of history) {
      const key = item.clientName.trim().toLowerCase()
      if (!key || item.id === appointment.id) continue
      const previous = byName.get(key)
      if (!previous || item.date > previous.date) byName.set(key, item)
    }
    return [...byName.values()]
  }, [appointment.id, history])

  function touch() {
    setSaved(false)
    setDirty(true)
  }

  function close() {
    if (dirty && !window.confirm('La constancia tiene cambios sin guardar. ¿Cerrar de todos modos?')) return
    onClose()
  }

  function patchReport(patch: Partial<GroomingReport>) {
    touch()
    setDraft((current) => ({ ...current, report: { ...current.report, ...patch } }))
  }

  function setCheck(group: 'ingreso' | 'egreso', key: string, patch: Partial<CheckItem>) {
    touch()
    setDraft((current) => ({
      ...current,
      report: {
        ...current.report,
        [group]: {
          ...current.report[group],
          [key]: { ...current.report[group][key], ...patch },
        },
      },
    }))
  }

  function setBehavior(key: BehaviorArea, patch: Partial<CheckItem>) {
    touch()
    setDraft((current) => {
      const behavior = current.report.behavior ?? {}
      const item = behavior[key] ?? { value: '', note: '' }
      return { ...current, report: { ...current.report, behavior: { ...behavior, [key]: { ...item, ...patch } } } }
    })
  }

  function setIngreso(key: string, patch: Partial<CheckItem>) {
    touch()
    setDraft((current) => {
      const next = { ...current.report.ingreso, [key]: { ...current.report.ingreso[key], ...patch } }
      if (patch.value === 'si') {
        if (key === 'unas-normales') next['unas-largas'] = { ...next['unas-largas'], value: 'no' }
        if (key === 'unas-largas') next['unas-normales'] = { ...next['unas-normales'], value: 'no' }
        if (key === 'nudos-piel') next.nudos = { ...next.nudos, value: 'si' }
        if (key === 'oidos-sucios') next['oidos-normales'] = { ...next['oidos-normales'], value: 'no' }
        if (key === 'oidos-normales') next['oidos-sucios'] = { ...next['oidos-sucios'], value: 'no' }
      }
      if (patch.value === 'no' && key === 'nudos') next['nudos-piel'] = { ...next['nudos-piel'], value: 'no' }
      return { ...current, report: { ...current.report, ingreso: next } }
    })
  }

  function save() {
    const ackToken = report.ackToken || newId().replace(/-/g, '').slice(0, 24)
    const nextReport: GroomingReport = {
      ...report,
      address: report.address.trim(),
      age: report.age.trim(),
      weight: report.weight.trim(),
      recommendations: report.recommendations.trim(),
      savedAt: new Date().toISOString(),
      ackToken,
    }
    const problem = onSave({
      clientName: draft.clientName.trim(),
      phone: draft.phone.trim(),
      petName: draft.petName.trim(),
      breed: draft.breed.trim(),
      sex: draft.sex,
      allergies: draft.allergies.trim(),
      age: nextReport.age,
      packageId: nextReport.packageId,
      report: nextReport,
      beforePhoto: report.photos[0] ?? '',
      afterPhoto: report.photos[2] ?? '',
    })
    flushSync(() => {
      setSaveError(problem ?? '')
      setSaved(!problem)
      if (!problem) {
        setDirty(false)
        if (!report.ackToken) setDraft((current) => ({ ...current, report: { ...current.report, ackToken } }))
      }
    })
    return problem ? false : ackToken
  }

  function needsPhoto() {
    if (photoCount > 0) return false
    setPrintError('Para imprimir o enviar la constancia hace falta al menos una foto.')
    setFileNote('')
    return true
  }

  function printSheet() {
    if (needsPhoto()) return
    setPrintError('')
    setFileNote('')
    if (!save()) return
    armConstanciaPrint()
    void document.body.offsetHeight
    window.print()
  }

  async function downloadSheet() {
    if (needsPhoto()) return
    setPrintError('')
    setFileNote('')
    const token = save()
    if (!token) return
    const filename = `Constancia-${appointment.folio}.pdf`
    const loaded = await Promise.all(
      PHOTO_SLOTS.map(async ({ label, index }) => ({ label, jpeg: await loadJpeg(report.photos[index] ?? '') })),
    )
    const withPhoto = PHOTO_SLOTS.filter(({ index }) => Boolean(report.photos[index]?.trim())).length
    const photos = loaded.flatMap((item) => (item.jpeg ? [{ label: item.label, jpeg: item.jpeg }] : []))
    const conformeLink = `${window.location.origin}/conforme/${token}`
    const qr = report.ackedAt ? null : await loadJpeg(await qrJpegUrl(conformeLink).catch(() => ''))
    const bytes = constanciaPdf({
      folio: appointment.folio,
      when: `${longDate(appointment.date)} · ${appointment.time}`,
      packageLabel: packageLabel(report),
      petName: pet,
      encargado: encargadoLines,
      pet: [petTitle, petMeta, allergy].filter(Boolean),
      voice: `Hoy fui a grooming. Me llamo ${pet} y me realizaron lo siguiente.`,
      ingreso: checkLines(INGRESO_ITEMS, report.ingreso),
      egreso: checkLines(EGRESO_ITEMS, report.egreso),
      behavior: BEHAVIOR_AREAS.flatMap((area) => {
        const current = report.behavior?.[area.key]
        if (!current?.value && !current?.note?.trim()) return []
        const mark = current.value === 'si' ? 'Con dificultad' : current.value === 'no' ? 'Sin dificultad' : ''
        return [[mark, area.label, current.note?.trim()].filter(Boolean).join(' · ')]
      }),
      recommendations: report.recommendations,
      cancelReason: cancelNote,
      photos,
      conformeUrl: conformeLink,
      qr: qr ?? undefined,
      ackedLabel: report.ackedAt ? `El cliente marcó Conforme el ${longDate(report.ackedAt.slice(0, 10))}.` : '',
    })
    const result = await saveConstanciaPdf(bytes, filename)
    if (result === 'cancel') return
    const lost = withPhoto - photos.length
    const base = result === 'shared' ? `PDF listo: ${filename}.` : `Se descargó ${filename}.`
    setFileNote(lost > 0 ? `${base} ${lost === 1 ? 'Una foto no se pudo incluir' : `${lost} fotos no se pudieron incluir`}: revisa la conexión y vuelve a descargarlo.` : base)
  }

  const pet = formatName(draft.petName) === '—' ? 'tu perrito' : formatName(draft.petName)
  const encargadoLines = [draft.clientName.trim() ? formatName(draft.clientName) : '', draft.phone.trim(), report.address.trim()].filter(
    (line) => line.trim() !== '' && line !== '—',
  )
  const petTitle = [
    draft.petName.trim() ? formatName(draft.petName) : '',
    appointment.petCode?.trim() || '',
    draft.breed.trim() ? formatName(draft.breed) : '',
  ]
    .filter((line) => line.trim() !== '' && line !== '—')
    .join(' · ')
  const petMeta = [draft.sex.trim(), markLabel(report.castrated), report.age.trim(), report.weight.trim()].filter((line) => line.trim() !== '').join(' · ')
  const allergy = draft.allergies.trim()
  const ingresoPicked = pickedItems(INGRESO_ITEMS, report.ingreso)
  const egresoPicked = pickedItems(EGRESO_ITEMS, report.egreso)
  const ackToken = report.ackToken || ''
  const conformeUrl = ackToken ? `${typeof window !== 'undefined' ? window.location.origin : ''}/conforme/${ackToken}` : ''
  const qrSrc = useQr(conformeUrl)

  const sheet = (
    <div className={embedded ? 'constancia-page' : 'report-shell'}>
        <form
          className="report-form no-print"
          onSubmit={(event) => {
            event.preventDefault()
            if (!save()) return
            if (!embedded) onClose()
          }}
        >
          <header className="constancia-mast">
            <img src="/logo.png" alt="" />
            <div>
              <p className="eyebrow">Visita #{appointment.folio}</p>
              <h2 id="constancia-title">Constancia de grooming</h2>
              <p className="hint">
                {longDate(appointment.date)} · {appointment.time}
              </p>
            </div>
            <div className="constancia-mast-side">
              <label className="grooming-pick">
                <span>Grooming</span>
                <select
                  aria-label="Tipo de grooming"
                  value={report.packageId}
                  onChange={(event) => {
                    const packageId = event.target.value as GroomingPackage
                    const plan: PlanId = packageId === 'premium' ? 'premium' : 'grooming'
                    touch()
                    setPrintError('')
                    setDraft((current) => ({
                      ...current,
                      report: { ...applyPlan(current.report, plan), packageId },
                    }))
                  }}
                >
                  {GROOMING_PACKAGES.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </label>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => void downloadSheet()}>
                Descargar PDF
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={printSheet}>
                Imprimir
              </button>
              {allows('whatsapp') && digits(appointment.phone).length >= 8 ? (
                <Link className="btn btn-ghost btn-sm" to={`/admin/whatsapp?tel=${digits(appointment.phone)}`}>
                  WhatsApp
                </Link>
              ) : null}
              {embedded ? null : (
                <button type="button" className="btn btn-ghost btn-sm" onClick={close}>
                  Cerrar
                </button>
              )}
            </div>
          </header>
          <p className="hint">
            {report.plan === 'premium'
              ? 'Premium incluye baño, cepillado, uñas, oídos y deslanado. Dientes y glándulas salen en la constancia solo si se marcan. Se imprime y se envía con las fotos que haya; basta una.'
              : 'Grooming incluye baño, cepillado, uñas y oídos.'}{' '}
            {suggested != null
              ? `Tarifa de ${appointment.size}: ${money(suggested)}.`
              : 'Elige el tamaño en la cita para ver la tarifa.'}
          </p>
          {suggested != null && suggested !== appointment.cost ? (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSaveError(onSave({ cost: suggested }) ?? '')}>
              Aplicar tarifa {money(suggested)}
            </button>
          ) : null}

          <section className="report-block photo-block">
            <h3>Fotografías</h3>
            <div className="photo-grid">
              {PHOTO_SLOTS.map(({ label, index }) => (
                <div key={index} className="photo-slot">
                  <span>{label}</span>
                  {report.photos[index] ? <img src={report.photos[index]} alt="" /> : <span className="photo-empty">Sin foto</span>}
                  <label className="photo-shoot">
                    {report.photos[index] ? 'Cambiar foto' : 'Tomar foto'}
                    <input
                      type="file"
                      accept="image/*"
                      capture="environment"
                      onChange={async (event) => {
                        const file = event.target.files?.[0]
                        event.target.value = ''
                        if (!file) return
                        try {
                          const data = await shrinkImage(file)
                          const photos = [...report.photos]
                          photos[index] = data
                          patchReport({ photos })
                          setSaveError('')
                        } catch {
                          setSaveError('No se pudo leer esa foto. Prueba con otra o toma la foto desde la cámara en formato JPG.')
                        }
                      }}
                    />
                  </label>
                  {report.photos[index] ? (
                    <button
                      type="button"
                      className="text-btn"
                      onClick={() => {
                        const photos = [...report.photos]
                        photos[index] = ''
                        patchReport({ photos })
                      }}
                    >
                      Quitar
                    </button>
                  ) : null}
                </div>
              ))}
            </div>
          </section>

          <section className="report-block">
            <h3>Datos de la encargada o el encargado</h3>
            <div className="drawer-grid tutor-grid">
              <Field label="Nombre">
                <input
                  list={`tutores-${appointment.id}`}
                  value={draft.clientName}
                  onChange={(event) => {
                    touch()
                    setDraft((current) => ({ ...current, clientName: event.target.value }))
                  }}
                  onBlur={() => {
                    const found = tutors.find((item) => item.clientName.trim().toLowerCase() === draft.clientName.trim().toLowerCase())
                    if (!found) return
                    setDraft((current) => ({
                      ...current,
                      phone: current.phone || found.phone,
                      report: { ...current.report, address: current.report.address || found.report?.address || '' },
                    }))
                  }}
                  placeholder="Escribe para buscar o anota uno nuevo"
                />
                <datalist id={`tutores-${appointment.id}`}>
                  {tutors.map((item) => (
                    <option key={item.id} value={item.clientName} />
                  ))}
                </datalist>
              </Field>
              <Field label="Teléfono">
                <input
                  value={draft.phone}
                  onChange={(event) => {
                    touch()
                    setDraft((current) => ({ ...current, phone: event.target.value }))
                  }}
                />
              </Field>
              <Field label="Dirección">
                <input value={report.address} onChange={(event) => patchReport({ address: event.target.value })} />
              </Field>
            </div>
          </section>

          <section className="report-block">
            <h3>Datos del perrito o la perrita</h3>
            <div className="drawer-grid pet-grid">
              <Field label="Nombre">
                <input
                  value={draft.petName}
                  onChange={(event) => {
                    touch()
                    setDraft((current) => ({ ...current, petName: event.target.value }))
                  }}
                />
              </Field>
              <Field label="Raza">
                <input
                  value={draft.breed}
                  onChange={(event) => {
                    touch()
                    setDraft((current) => ({ ...current, breed: event.target.value }))
                  }}
                />
              </Field>
              <Field label="Edad">
                <input value={report.age} onChange={(event) => patchReport({ age: event.target.value })} placeholder="3 años" />
              </Field>
              <Field label="Peso">
                <input value={report.weight} onChange={(event) => patchReport({ weight: event.target.value })} placeholder="6.4 kg" />
              </Field>
              <Field label="Sexo">
                <select
                  value={draft.sex}
                  onChange={(event) => {
                    touch()
                    setDraft((current) => ({ ...current, sex: event.target.value }))
                  }}
                >
                  {SEXES.map((sex) => (
                    <option key={sex}>{sex}</option>
                  ))}
                </select>
              </Field>
              <Field label="Castrado">
                <select value={report.castrated} onChange={(event) => patchReport({ castrated: event.target.value as Mark })}>
                  <option value="">Sin anotar</option>
                  <option value="si">Sí</option>
                  <option value="no">No</option>
                </select>
              </Field>
              <Field label="Enfermedades / alergias">
                <input
                  value={draft.allergies}
                  onChange={(event) => {
                    touch()
                    setDraft((current) => ({ ...current, allergies: event.target.value }))
                  }}
                />
              </Field>
            </div>
          </section>

          <p className="sheet-voice">Hoy fui a grooming. Me llamo {pet} y me realizaron lo siguiente.</p>
          <section className="report-block">
            <h3>Ingreso</h3>
            <div className="check-sheet">
              <div className="check-head">
                <span>Característica</span>
                <span>Sí / No</span>
                <span>Otros / ubicación</span>
              </div>
              {INGRESO_ITEMS.map((item) => (
                <YesNo
                  key={item.key}
                  label={item.label}
                  item={report.ingreso[item.key]}
                  onChange={(patch) => setIngreso(item.key, patch)}
                />
              ))}
            </div>
          </section>

          <section className="report-block">
            <h3>Egreso</h3>
            {EGRESO_GROUPS.map((group) => (
              <div key={group.title} className="report-block">
                <p className="eyebrow">{group.title}</p>
                {group.items.map((item) => (
                  <YesNo
                    key={item.key}
                    label={item.label}
                    item={report.egreso[item.key]}
                    onChange={(patch) => setCheck('egreso', item.key, patch)}
                  />
                ))}
              </div>
            ))}
          </section>

          <section className="report-block">
            <h3>Comportamiento</h3>
            <p className="hint">Cómo se dejó trabajar en cada área. Queda en su ficha para la próxima visita; no sale impreso.</p>
            <div className="check-sheet">
              <div className="check-head">
                <span>Área</span>
                <span>Dificultad</span>
                <span>Cómo se portó</span>
              </div>
              {BEHAVIOR_AREAS.map((area) => (
                <YesNo
                  key={area.key}
                  label={area.label}
                  item={report.behavior?.[area.key]}
                  placeholder="Ej. se pone nervioso con la secadora"
                  choices={['Con dificultad', 'Sin dificultad']}
                  onChange={(patch) => setBehavior(area.key, patch)}
                />
              ))}
            </div>
          </section>

          {live.status === 'cancelada' ? null : (
          <section className="report-block no-print work-sign">
            <h3>¿Qué trabajaste hoy?</h3>
            <p className="hint">Interno: el cliente no lo ve y no sale impreso. Marca lo que hiciste y firma con tu PIN para que la comisión quede a tu nombre.</p>
            {(live.work ?? []).length ? (
              <ul className="work-signed">
                {(live.work ?? []).map((log) => (
                  <li key={log.userId}>
                    <strong>{log.name}</strong> · {log.employeeCode} · {log.activities.map((id) => workLabel(id)).join(', ')}
                  </li>
                ))}
              </ul>
            ) : null}
            <div className="work-picks" role="group" aria-label="Actividades">
              {WORK_ACTIVITIES.map((item) => {
                const on = picked.includes(item.id)
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={on}
                    className={on ? 'btn btn-primary btn-sm' : 'btn btn-ghost btn-sm'}
                    onClick={() => setPicked((current) => (current.includes(item.id) ? current.filter((id) => id !== item.id) : [...current, item.id]))}
                  >
                    {item.label}
                  </button>
                )
              })}
            </div>
            <div className="work-pin">
              <Field label="PIN del trabajador">
                <input
                  className="num"
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={6}
                  value={pin}
                  onChange={(event) => setPin(event.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="3 a 6 números"
                />
              </Field>
              <button
                type="button"
                className="btn btn-primary"
                disabled={signing || picked.length === 0 || pin.length < 3}
                onClick={() => {
                  setSigning(true)
                  setWorkError('')
                  setWorkNote('')
                  void signWork(live.id, picked, pin).then((problem) => {
                    setSigning(false)
                    setPin('')
                    if (problem) setWorkError(problem)
                    else setWorkNote(live.status === 'pendiente' ? 'Firmado. La comisión ya quedó a nombre de quien puso el PIN. La cita puede seguir pendiente hasta que se complete y se cobre.' : 'Firmado. La comisión quedó a nombre de quien puso el PIN.')
                  })
                }}
              >
                {signing ? 'Firmando…' : 'Firmar con PIN'}
              </button>
            </div>
            {workNote ? <p className="banner">{workNote}</p> : null}
            {workError ? (
              <p className="form-error" role="alert">
                {workError}
              </p>
            ) : null}
          </section>
          )}

          <section className="report-block">
            <h3>Observaciones o recomendaciones</h3>
            <textarea
              rows={4}
              value={report.recommendations}
              onChange={(event) => patchReport({ recommendations: event.target.value })}
              placeholder="Lo que notamos y qué debe cuidar en casa"
            />
            {cancelNote ? (
              <p className="hint">
                <strong>Motivo de la cancelación:</strong> {cancelNote}
              </p>
            ) : null}
          </section>

          {saved ? <p className="banner">Constancia guardada. Ya se puede ver en Constancias.</p> : null}
          {report.ackedAt ? (
            <p className="banner">El cliente marcó Conforme el {longDate(report.ackedAt.slice(0, 10))}.</p>
          ) : report.ackToken ? (
            <p className="hint">Descargar PDF guarda el archivo en el celular. Imprimir abre Guardar como PDF, con el QR del conforme.</p>
          ) : null}
          {fileNote ? <p className="banner">{fileNote}</p> : null}
          {saveError ? (
            <p className="form-error" role="alert">
              {saveError}
            </p>
          ) : null}
          {printError ? <p className="banner error">{printError}</p> : null}
          {photoCount === 0 ? <p className="hint">Para imprimir o enviar basta una foto.</p> : null}
          <div className="overlay-actions">
            <button type="submit" className="btn btn-ghost">
              Guardar
            </button>
            <button type="button" className="btn btn-primary" onClick={() => void downloadSheet()}>
              Descargar PDF
            </button>
            <button type="button" className="btn btn-ghost" onClick={printSheet}>
              Imprimir
            </button>
          </div>
        </form>

        <article className="sheet constancia-sheet only-print">
          <header className="sheet-head">
            <img src="/logo.png" alt="" />
            <div className="sheet-brandblock">
              <strong>PUP'S</strong>
              <span>Pet Shop y Grooming</span>
            </div>
            <div className="sheet-docmeta">
              <h2>Constancia de grooming</h2>
              <p className="sheet-folio num">
                #{appointment.folio} · {longDate(appointment.date)} · {appointment.time}
              </p>
            </div>
            <span className={`plan-badge ${report.plan}`}>{packageLabel(report)}</span>
          </header>
          <div className="sheet-people">
            <section>
              <h3>Encargado</h3>
              {encargadoLines.map((line) => (
                <p key={line}>{line}</p>
              ))}
            </section>
            <section>
              <h3>Perrito</h3>
              {petTitle ? <p>{petTitle}</p> : null}
              {petMeta ? <p>{petMeta}</p> : null}
              {allergy ? <p>{allergy}</p> : null}
            </section>
          </div>
          <div className="sheet-work">
            <p className="sheet-voice">Hoy fui a grooming. Me llamo {pet} y me realizaron lo siguiente.</p>
            <div className="sheet-columns">
              {ingresoPicked.length ? (
                <section>
                  <h3>Ingreso</h3>
                  <PickedList items={ingresoPicked} values={report.ingreso} />
                </section>
              ) : null}
              {egresoPicked.length ? (
                <section>
                  <h3>Egreso</h3>
                  <PickedList items={egresoPicked} values={report.egreso} />
                </section>
              ) : null}
            </div>
            {report.recommendations.trim() ? (
              <div className="sheet-reco">
                <h3>Observaciones o recomendaciones</h3>
                <p className="sheet-note">{report.recommendations.trim()}</p>
              </div>
            ) : null}
            {cancelNote ? (
              <div className="sheet-reco">
                <h3>Motivo de la cancelación</h3>
                <p className="sheet-note">{cancelNote}</p>
              </div>
            ) : null}
          </div>
          {report.photos.some(Boolean) ? (
            <div className="sheet-photos">
              {PHOTO_SLOTS.map(({ label, index }) =>
                report.photos[index] ? (
                  <figure key={index}>
                    <img src={report.photos[index]} alt="" />
                    <figcaption>{label}</figcaption>
                  </figure>
                ) : null,
              )}
            </div>
          ) : null}
          <footer className="sheet-close">
            <div className="sheet-sign">
              <span>Revisé cómo llegó</span>
              <span>Recibí el egreso</span>
            </div>
            {conformeUrl ? (
              <div className="sheet-conforme">
                {qrSrc ? <img src={qrSrc} alt="Código QR para marcar Conforme" width={100} height={100} /> : null}
                <div>
                  <strong>Conforme</strong>
                  {report.ackedAt ? (
                    <p>Registrado el {longDate(report.ackedAt.slice(0, 10))}.</p>
                  ) : (
                    <p>
                      Escanea el código o abre{' '}
                      <a href={conformeUrl}>{conformeUrl.replace(/^https?:\/\//, '')}</a> y toca Conforme.
                    </p>
                  )}
                </div>
              </div>
            ) : null}
            <p className="sheet-foot">PUP'S · Pet Shop y Grooming · Constancia #{appointment.folio}</p>
          </footer>
        </article>
      </div>
  )

  if (embedded) return sheet
  return (
    <Dialog labelledBy="constancia-title" onClose={close}>
      {sheet}
    </Dialog>
  )
}

function YesNo({
  label,
  item,
  placeholder = 'Ubicación u otro',
  choices = ['Sí', 'No'],
  onChange,
}: {
  label: string
  item?: CheckItem
  placeholder?: string
  choices?: [string, string]
  onChange: (patch: Partial<CheckItem>) => void
}) {
  const value = item?.value ?? ''
  return (
    <div className="yesno">
      <span>{label}</span>
      <div className="choice-row">
        <button type="button" aria-pressed={value === 'si'} onClick={() => onChange({ value: value === 'si' ? '' : 'si' })}>
          {choices[0]}
        </button>
        <button type="button" aria-pressed={value === 'no'} onClick={() => onChange({ value: value === 'no' ? '' : 'no' })}>
          {choices[1]}
        </button>
      </div>
      <input
        value={item?.note ?? ''}
        placeholder={placeholder}
        onChange={(event) => onChange({ note: event.target.value })}
      />
    </div>
  )
}

function checkLines(items: readonly { key: string; label: string }[], values: Record<string, CheckItem>) {
  return pickedItems(items, values).map((item) => {
    const current = values[item.key]
    const note = current?.note?.trim()
    return [markLabel(current?.value ?? ''), item.label, note].filter(Boolean).join(' · ')
  })
}

function pickedItems(items: readonly { key: string; label: string }[], values: Record<string, CheckItem>) {
  return items.filter((item) => {
    const current = values[item.key]
    return current?.value === 'si' || current?.value === 'no' || Boolean(current?.note?.trim())
  })
}

function PickedList({ items, values }: { items: readonly { key: string; label: string }[]; values: Record<string, CheckItem> }) {
  return (
    <ul className="sheet-picks">
      {items.map((item) => {
        const note = values[item.key]?.note?.trim()
        const mark = markLabel(values[item.key]?.value ?? '')
        return (
          <li key={item.key} className={values[item.key]?.value === 'no' ? 'is-no' : undefined}>
            {mark ? <b>{mark}</b> : null} {item.label}
            {note ? <em> · {note}</em> : null}
          </li>
        )
      })}
    </ul>
  )
}
