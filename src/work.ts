import { isoDate } from './format'
import { round2 } from './ops'
import type { Appointment, User, WorkId, WorkLog } from './types'

/** Lo que un trabajador marca en la ficha de egreso. Es interno: el cliente no lo ve. */
export const WORK_ACTIVITIES: { id: WorkId; label: string }[] = [
  { id: 'corte', label: 'Corte' },
  { id: 'bano', label: 'Baño' },
  { id: 'unas', label: 'Corte de uñas' },
  { id: 'manto', label: 'Recuperación de manto' },
  { id: 'vacuna', label: 'Vacunas' },
]

export const WORK_IDS = WORK_ACTIVITIES.map((item) => item.id)

export function workLabel(id: string) {
  return WORK_ACTIVITIES.find((item) => item.id === id)?.label ?? id
}

/** Tarifa en quetzales de una actividad para ese trabajador. 0 si no la tiene configurada. */
export function workRate(user: Pick<User, 'serviceRates'>, id: WorkId) {
  const value = Number(user.serviceRates?.[workLabel(id)])
  return Number.isFinite(value) && value > 0 ? round2(value) : 0
}

export function cleanActivities(value: unknown): WorkId[] {
  if (!Array.isArray(value)) return []
  const wanted = new Set(value.filter((item): item is WorkId => typeof item === 'string' && (WORK_IDS as string[]).includes(item)))
  return WORK_IDS.filter((id) => wanted.has(id))
}

/** Actividades que otro trabajador ya firmó en esta visita. */
export function takenActivities(appointment: Pick<Appointment, 'work'>, exceptUserId?: string) {
  const taken = new Set<WorkId>()
  for (const log of appointment.work ?? []) {
    if (exceptUserId && log.userId === exceptUserId) continue
    for (const id of log.activities) taken.add(id)
  }
  return taken
}

export type WorkDayRow = {
  userId: string
  name: string
  code: string
  visits: { folio: number; petName: string; activities: WorkId[]; amount: number }[]
  counts: Record<WorkId, number>
  total: number
}

/** Reporte de un día: lo que cada trabajador firmó y cuánto suma con sus tarifas. */
export function dailyWork(users: User[], appointments: Appointment[], date: string): WorkDayRow[] {
  const rows = new Map<string, WorkDayRow>()
  const byId = new Map(users.map((user) => [user.id, user]))
  for (const appointment of appointments) {
    if (appointment.status === 'cancelada') continue
    for (const log of appointment.work ?? []) {
      if (signedDay(appointment, log) !== date) continue
      const user = byId.get(log.userId)
      const row =
        rows.get(log.userId) ??
        ({
          userId: log.userId,
          name: log.name,
          code: log.employeeCode,
          visits: [],
          counts: { corte: 0, bano: 0, unas: 0, manto: 0, vacuna: 0 },
          total: 0,
        } satisfies WorkDayRow)
      let amount = 0
      for (const id of log.activities) {
        row.counts[id] += 1
        amount = round2(amount + (user ? workRate(user, id) : 0))
      }
      row.visits.push({ folio: appointment.folio, petName: appointment.petName, activities: log.activities, amount })
      row.total = round2(row.total + amount)
      rows.set(log.userId, row)
    }
  }
  return [...rows.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name, 'es'))
}

/** Comisión del mes por lo firmado en las fichas. */
export function monthWorkPay(user: User, appointments: Appointment[], period: string) {
  let amount = 0
  let count = 0
  for (const appointment of appointments) {
    if (appointment.status === 'cancelada') continue
    for (const log of appointment.work ?? []) {
      if (log.userId !== user.id || !signedDay(appointment, log).startsWith(period)) continue
      for (const id of log.activities) {
        amount = round2(amount + workRate(user, id))
        count += 1
      }
    }
  }
  return { amount, count }
}

/** Fecha con la que cuenta la firma: la guardada al firmar, o la de la cita en firmas viejas. */
export function workDate(appointment: Pick<Appointment, 'date'>, log: Pick<WorkLog, 'date'>) {
  return log.date && /^\d{4}-\d{2}-\d{2}$/.test(log.date) ? log.date : appointment.date
}

/** Día en que se firmó. La comisión cuenta al firmar, aunque la cita siga pendiente. */
export function signedDay(appointment: Pick<Appointment, 'date'>, log: Pick<WorkLog, 'at' | 'date'>) {
  if (typeof log.at === 'string' && log.at) {
    const parsed = new Date(log.at)
    if (!Number.isNaN(parsed.getTime())) return isoDate(parsed)
  }
  return workDate(appointment, log)
}

/** Limpia firmas que vienen de un respaldo. Un guardado normal no puede inventarlas. */
export function cleanWorkLogs(value: unknown): WorkLog[] {
  if (!Array.isArray(value)) return []
  const logs: WorkLog[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const row = item as Partial<WorkLog>
    const activities = cleanActivities(row.activities)
    const userId = typeof row.userId === 'string' ? row.userId.trim().slice(0, 80) : ''
    if (!userId || activities.length === 0) continue
    const date = typeof row.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.date) ? row.date : undefined
    logs.push({
      userId,
      name: typeof row.name === 'string' ? row.name.trim().slice(0, 120) : '',
      employeeCode: typeof row.employeeCode === 'string' ? row.employeeCode.trim().slice(0, 20) : '',
      activities,
      at: typeof row.at === 'string' && row.at ? row.at.slice(0, 40) : new Date().toISOString(),
      ...(date ? { date } : {}),
    })
  }
  return logs
}

export function sameWork(a: WorkLog[] | undefined, b: WorkLog[] | undefined) {
  return JSON.stringify(a ?? []) === JSON.stringify(b ?? [])
}
