import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { allows as userAllows, allowsAny, settingAllowed } from './access'
import { emitIncoming, incomingCount } from './chime'
import { parseBackup } from './backup'
import { createSeed, DATA_VERSION } from './seed'
import { newId, normalizePhone, samePhone } from './format'
import { installedApp } from './standalone'
import * as ops from './ops'
import { resolvePetCode, slotTaken } from './visit'
import type { ChargeNote, Op } from './ops'
import type { InventoryImportRow } from './inventoryImport'
import type { ShopLine } from './shop'
import {
  PERMISSIONS_VERSION,
  type Appointment,
  type AppState,
  type CashClose,
  type CashCount,
  type Attendance,
  type CashDeposit,
  type CatalogItem,
  type ControlField,
  type Conversation,
  type DailyExpense,
  type DepositSettlement,
  type FixedCost,
  type Lead,
  type ExpenseAuth,
  type Movement,
  type Payable,
  type PayrollLine,
  type PayrollRun,
  type Permission,
  type Purchase,
  type Sale,
  type Settings,
  type StockMove,
  type Supplier,
  type Task,
  type TaskStatus,
  type User,
} from './types'

export type { ChargeNote } from './ops'

function readFileBase64(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const value = typeof reader.result === 'string' ? reader.result : ''
      const comma = value.indexOf(',')
      resolve(comma >= 0 ? value.slice(comma + 1) : value)
    }
    reader.onerror = () => reject(new Error('No se pudo leer la imagen.'))
    reader.readAsDataURL(file)
  })
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: string }

type Mutation = (current: AppState) => AppState | null

type PublicData = {
  revision: number
  products: CatalogItem[]
  settings: Pick<Settings, 'whatsapp' | 'address' | 'hours' | 'promoText' | 'promoLink' | 'facebook' | 'instagram' | 'reviews' | 'gallery'>
  busy: { date: string; time: string; minutes: number }[]
}

const DENIED = 'No tienes permiso para esta acción.'
const OFFLINE = 'No hay conexión con el equipo del local. Revisa la red e inténtalo de nuevo.'
const KEY = 'pups-monica-v1'
const SYNC = 'pups-sync'
const TOKEN = 'pups-token'
const PUBLIC = 'pups-public'
const WEAK = 'pups-weak'
const MUST_CHANGE = 'pups-must-change'
const EXPIRED = 'pups-expired'
const POLL_MS = 3000
const PUBLIC_POLL_MS = 20_000

/** Copia ligera para localStorage: las fotos que todavía no subieron pesan y el cupo del navegador es corto. */
function lightweight(state: AppState): AppState {
  const light = (value?: string) => (value?.startsWith('data:') ? '' : value)
  return {
    ...state,
    appointments: state.appointments.map((item) => ({
      ...item,
      beforePhoto: light(item.beforePhoto),
      afterPhoto: light(item.afterPhoto),
      report: item.report ? { ...item.report, photos: item.report.photos?.map((photo) => light(photo) ?? '') } : item.report,
    })),
    products: state.products?.map((item) => ({ ...item, image: light(item.image) ?? '' })),
    deposits: state.deposits?.map((item) => (item.photo ? { ...item, photo: light(item.photo) ?? '' } : item)),
  }
}

function absorb(remote: AppState, sessionUserId: string | null): AppState {
  const seed = createSeed()
  return {
    ...seed,
    ...remote,
    sessionUserId,
    settings: { ...seed.settings, ...remote.settings },
    conversations: remote.conversations ?? [],
    leads: remote.leads ?? [],
    controlRows: remote.controlRows ?? [],
    products: Array.isArray(remote.products) ? remote.products : seed.products,
  }
}

/** Estado del sitio público: sin datos de clientes, solo catálogo, datos del negocio y horas ocupadas. */
function anonymous(data?: PublicData | null): AppState {
  const seed = createSeed()
  const busy: Appointment[] = (data?.busy ?? []).map((item, index) => ({
    id: `ocupado-${index}`,
    folio: 0,
    petName: '',
    date: item.date,
    time: item.time,
    status: 'pendiente',
    clientName: '',
    phone: '',
    sex: '',
    breed: '',
    service: item.minutes >= 90 ? 'Premium' : item.minutes <= 30 ? 'Corte higiénico' : 'Baño y corte',
    size: '',
    coat: '',
    allergies: '',
    cost: 0,
  }))
  return {
    ...seed,
    users: [],
    appointments: busy,
    movements: [],
    leads: [],
    conversations: [],
    controlRows: [],
    sales: [],
    stockMoves: [],
    suppliers: [],
    purchases: [],
    payables: [],
    fixedCosts: [],
    payrolls: [],
    tasks: [],
    cashCloses: [],
    deposits: [],
    settlements: [],
    settlementOpenings: [],
    dailyExpenses: [],
    attendance: [],
    products: data?.products ?? seed.products,
    settings: { ...seed.settings, ...(data?.settings ?? {}) },
    sessionUserId: null,
    revision: data?.revision ?? 0,
  }
}

const MERGED = ['appointments', 'movements', 'leads', 'conversations', 'sales', 'stockMoves', 'suppliers', 'purchases', 'payables', 'fixedCosts', 'payrolls', 'tasks', 'cashCloses', 'deposits', 'settlements', 'settlementOpenings', 'dailyExpenses', 'attendance', 'products', 'expenseAuths'] as const

type Merged = (typeof MERGED)[number]

/** Registros que este equipo creó, cambió o borró y todavía no suben, por colección. */
export type Touched = Partial<Record<Merged, string[]>>

/** Anota qué registros cambió una operación comparando el estado antes y después. */
export function touchedBy(before: AppState, after: AppState, into: Touched = {}): Touched {
  for (const key of MERGED) {
    const old = (before[key] ?? []) as { id: string }[]
    const now = (after[key] ?? []) as { id: string }[]
    if (old === now) continue
    const ids = new Set(into[key] ?? [])
    const previous = new Map(old.map((item) => [item.id, item]))
    for (const item of now) {
      const was = previous.get(item.id)
      if (was !== item && JSON.stringify(was) !== JSON.stringify(item)) ids.add(item.id)
      previous.delete(item.id)
    }
    for (const id of previous.keys()) ids.add(id)
    if (ids.size) into[key] = [...ids]
  }
  return into
}

function unite(first: Touched, second: Touched): Touched {
  const result: Touched = { ...first }
  for (const [key, ids] of Object.entries(second) as [Merged, string[]][]) result[key] = [...new Set([...(result[key] ?? []), ...ids])]
  return result
}

const sequence = (value: string) => Number(value.replace(/\D/g, '')) || 0

/**
 * Une lo hecho sin conexión con lo que el servidor guardó mientras tanto. De los registros que este equipo tocó
 * gana su versión; del resto, la del servidor. Las existencias suman los movimientos de kárdex de los dos lados y
 * los números de documento que choquen se renumeran junto con sus referencias.
 * Sin la lista de registros tocados (copias viejas) solo se suman los registros nuevos.
 */
export function mergeOffline(remote: AppState, local: AppState, touched?: Touched): AppState {
  const merged: AppState = { ...remote }
  const remoteIds = new Set<string>()
  for (const key of MERGED) {
    const theirs = (remote[key] ?? []) as { id: string }[]
    const mine = (local[key] ?? []) as { id: string }[]
    for (const item of theirs) remoteIds.add(`${key}:${item.id}`)
    const known = new Set(theirs.map((item) => item.id))
    const added = mine.filter((item) => !known.has(item.id) && (!touched || touched[key]?.includes(item.id)))
    if (!touched) {
      if (key !== 'products' && added.length) (merged as Record<string, unknown>)[key] = [...added, ...theirs]
      continue
    }
    const ids = new Set(touched[key] ?? [])
    const own = new Map(mine.map((item) => [item.id, item]))
    const kept = theirs.flatMap((item) => {
      if (!ids.has(item.id)) return [item]
      const next = own.get(item.id)
      return next ? [mergeRecord(key, item, next)] : []
    })
    ;(merged as Record<string, unknown>)[key] = [...added, ...kept]
  }

  const freshMoves = (local.stockMoves ?? []).filter((item) => !remoteIds.has(`stockMoves:${item.id}`))
  if (touched && merged.products) {
    merged.products = merged.products.map((item) => {
      if (!remoteIds.has(`products:${item.id}`)) return item
      const theirs = remote.products?.find((product) => product.id === item.id)
      if (!theirs) return item
      const delta = freshMoves.filter((move) => move.productId === item.id).reduce((sum, move) => sum + move.qty, 0)
      return { ...item, stock: theirs.stock + delta }
    })
  }

  const fresh = (key: Merged, id: string) => !remoteIds.has(`${key}:${id}`)
  const renames = new Map<string, string>()
  const serials = [
    ['sales', 'VEN'],
    ['purchases', 'COM'],
    ['payables', 'CXP'],
  ] as const
  for (const [key, prefix] of serials) {
    const list = (merged[key] ?? []) as { id: string; number: string }[]
    const used = new Set(((remote[key] ?? []) as { number: string }[]).map((item) => item.number))
    let top = Math.max(remote.counters?.[prefix] ?? 0, ...list.map((item) => sequence(item.number)))
    ;(merged as Record<string, unknown>)[key] = list.map((item) => {
      if (!fresh(key, item.id) || !used.has(item.number)) {
        used.add(item.number)
        return item
      }
      top += 1
      const number = `${prefix}-${String(top).padStart(4, '0')}`
      renames.set(item.number, number)
      used.add(number)
      return { ...item, number }
    })
  }

  const usedFolios = new Set(remote.appointments.map((item) => item.folio))
  let topFolio = ops.nextFolio(merged) - 1
  const folios = new Map<number, number>()
  merged.appointments = merged.appointments.map((item) => {
    if (!fresh('appointments', item.id) || !usedFolios.has(item.folio)) {
      usedFolios.add(item.folio)
      return item
    }
    topFolio += 1
    folios.set(item.folio, topFolio)
    usedFolios.add(topFolio)
    return { ...item, folio: topFolio }
  })

  const rename = (text: string) => {
    let next = text
    for (const [from, to] of renames) next = next.split(from).join(to)
    return next
  }
  const usedDocs = new Set(remote.movements.map((item) => item.document))
  /** Documento viejo y nuevo de cada movimiento renumerado, por id del movimiento. */
  const documents = new Map<string, { from: string; to: string }>()
  const renumbered: Movement[] = []
  for (const original of merged.movements) {
    if (!fresh('movements', original.id)) {
      usedDocs.add(original.document)
      renumbered.push(original)
      continue
    }
    let item: Movement = { ...original, concept: rename(original.concept), notes: rename(original.notes) }
    if (item.folio != null && folios.has(item.folio)) item = { ...item, folio: folios.get(item.folio) }
    if (usedDocs.has(item.document)) {
      const document = ops.nextDocument({ ...merged, movements: [...renumbered, ...merged.movements] }, item.type)
      documents.set(item.id, { from: item.document, to: document })
      item = { ...item, document }
    }
    usedDocs.add(item.document)
    renumbered.push(item)
  }
  merged.movements = renumbered
  merged.stockMoves = (merged.stockMoves ?? []).map((item) => (fresh('stockMoves', item.id) && renames.has(item.reference) ? { ...item, reference: renames.get(item.reference)! } : item))
  merged.sales = (merged.sales ?? []).map((item) => {
    const movement = renumbered.find((candidate) => candidate.saleId === item.id && !candidate.reverses)
    const change = movement ? documents.get(movement.id) : undefined
    return change && item.document === change.from ? { ...item, document: change.to } : item
  })
  merged.payables = (merged.payables ?? []).map((item) => {
    const swap = new Map(
      renumbered.flatMap((candidate) => {
        const change = candidate.payableId === item.id ? documents.get(candidate.id) : undefined
        return change ? [[change.from, change.to] as const] : []
      }),
    )
    if (!swap.size && !(renames.size && fresh('payables', item.id))) return item
    return {
      ...item,
      concept: fresh('payables', item.id) ? rename(item.concept) : item.concept,
      payments: item.payments.map((payment) => ({ ...payment, document: swap.get(payment.document) ?? payment.document })),
    }
  })
  return ops.withCounters(merged)
}

/** Versión de este equipo de un registro que existe en los dos lados. */
function mergeRecord(key: Merged, theirs: { id: string }, mine: { id: string }) {
  if (key === 'payables') {
    const remote = theirs as Payable
    const local = mine as Payable
    const seen = new Set(remote.payments.map((item) => item.id))
    return { ...local, payments: [...remote.payments, ...local.payments.filter((item) => !seen.has(item.id))] }
  }
  if (key === 'appointments') {
    const remote = theirs as Appointment
    const local = mine as Appointment
    return { ...local, beforePhoto: local.beforePhoto || remote.beforePhoto, afterPhoto: local.afterPhoto || remote.afterPhoto }
  }
  if (key === 'products') {
    const remote = theirs as CatalogItem
    const local = mine as CatalogItem
    return { ...local, image: local.image || remote.image }
  }
  return mine
}

function readJson<T>(storage: Storage, key: string): T | null {
  try {
    return JSON.parse(storage.getItem(key) ?? 'null') as T | null
  } catch {
    return null
  }
}

function readSession(): { token: string; userId: string } | null {
  const found = readJson<{ token: string; userId: string }>(sessionStorage, TOKEN) ?? readJson<{ token: string; userId: string }>(localStorage, TOKEN)
  return found && typeof found.token === 'string' && typeof found.userId === 'string' ? found : null
}

function saveSession(session: { token: string; userId: string }, remember: boolean) {
  sessionStorage.setItem(TOKEN, JSON.stringify(session))
  if (remember || installedApp()) localStorage.setItem(TOKEN, JSON.stringify(session))
  else localStorage.removeItem(TOKEN)
}

function clearSession() {
  sessionStorage.removeItem(TOKEN)
  sessionStorage.removeItem(WEAK)
  sessionStorage.removeItem(MUST_CHANGE)
  localStorage.removeItem(TOKEN)
}

function readCache(): AppState | null {
  const parsed = readJson<AppState>(localStorage, KEY)
  if (!parsed || parsed.version !== DATA_VERSION || !Array.isArray(parsed.users) || !Array.isArray(parsed.appointments)) return null
  return absorb(parsed, null)
}

type SyncMark = { base: number; dirty: boolean; touched?: Touched }

function readSync(): SyncMark {
  return readJson<SyncMark>(localStorage, SYNC) ?? { base: 0, dirty: false }
}

function persist(payload: AppState, sync: SyncMark) {
  const body = { ...payload, sessionUserId: null }
  try {
    localStorage.setItem(SYNC, JSON.stringify(sync))
  } catch {
    /* Sin cupo ni para la marca de sincronización. */
  }
  try {
    localStorage.setItem(KEY, JSON.stringify(body))
  } catch {
    try {
      localStorage.setItem(KEY, JSON.stringify(lightweight(body)))
    } catch {
      /* Sin cupo: el servidor del local sigue siendo la copia principal. */
    }
  }
}

function clearCache() {
  localStorage.removeItem(KEY)
  localStorage.removeItem(SYNC)
}

function outgoing(state: AppState): AppState {
  return { ...state, sessionUserId: null, users: state.users.map(({ password: _password, ...user }) => user as User) }
}

type Store = {
  state: AppState
  currentUser: User | null
  isAdmin: boolean
  /** Hay sesión guardada y los datos del servidor todavía vienen en camino. */
  booting: boolean
  /** Hay cambios de este equipo que todavía no llegan al servidor. */
  unsynced: boolean
  /** Aviso cuando otro equipo cambió lo mismo y un cambio de aquí no se pudo aplicar. */
  syncNotice: string
  dismissSyncNotice: () => void
  weakPassword: boolean
  /** Entró con una clave temporal y todavía no elige la suya. */
  mustChangePassword: boolean
  allows: (permission: Permission) => boolean
  login: (username: string, password: string, remember?: boolean) => Promise<{ ok: true } | { ok: false; error: string }>
  logout: () => void
  changeOwnPassword: (current: string, next: string) => Promise<string | null>
  bookAppointment: (
    input: Omit<Appointment, 'id' | 'folio' | 'status' | 'cost'>,
  ) => Promise<{ ok: true; folio: number; whatsapp?: boolean } | { ok: false; error: string }>
  placeShopOrder: (input: { name: string; phone: string; lines: ShopLine[] }) => Promise<{ ok: true; document: string; total: number } | { ok: false; error: string }>
  addLead: (lead: Omit<Lead, 'id' | 'createdAt'>) => Promise<string | null>
  addAppointment: (appointment: Omit<Appointment, 'id' | 'folio'>, method?: string, invoiced?: boolean) => Result<Appointment>
  updateAppointment: (id: string, patch: Partial<Appointment>, method?: string, invoiced?: boolean) => Result<ChargeNote | null>
  setVisitPhoto: (id: string, slot: 'antes' | 'despues', data: string) => boolean
  addUser: (user: Omit<User, 'id' | 'active' | 'password'> & { password: string }) => Promise<string | null>
  updateUser: (
    id: string,
    patch: {
      name: string
      lastName?: string
      phone?: string
      email?: string
      salary?: number
      bonus?: number
      incentive?: number
      commissionRate?: number
      salaryAdvance?: number
      workerExpense?: number
      username: string
      role: User['role']
      permissions: Permission[]
      password?: string
    },
  ) => Promise<string | null>
  /** `null` borra la cifra escrita a mano y el mes vuelve al cálculo automático. */
  setControl: (year: number, month: number, field: ControlField, value: number | null) => void
  toggleUser: (id: string) => string | null
  addMovement: (movement: Omit<Movement, 'id' | 'document'> & { document?: string }) => Result<Movement>
  issueExpenseAuth: (input: Omit<ops.ExpenseAuthDraft, 'by'>) => Result<ExpenseAuth>
  cancelExpenseAuth: (id: string) => Result<ExpenseAuth>
  reportExpenseAuth: (input: Omit<ops.ExpenseReport, 'by'>) => Result<{ auth: ExpenseAuth; movement: Movement }>
  saveProduct: (product: CatalogItem) => string | null
  importInventory: (rows: InventoryImportRow[]) => Result<ops.InventoryImportResult>
  recordSale: (input: Omit<ops.SaleInput, 'userId'>) => Result<Sale>
  settleOrder: (movementId: string, method: string, invoiced?: boolean) => Result<Movement>
  voidSale: (saleId: string, reason: string) => Result<Sale>
  adjustStock: (input: { productId: string; qty: number; kind: 'ajuste' | 'consumo'; note: string }) => Result<StockMove>
  saveSupplier: (supplier: Supplier) => Result<Supplier>
  recordPurchase: (input: ops.PurchaseInput) => Result<Purchase>
  placeSupplierOrder: (input: ops.SupplierOrderInput) => Result<Purchase>
  reopenSupplierOrder: (purchaseId: string) => Result<Purchase>
  receiveSupplierOrder: (purchaseId: string, choices: ops.ReceiveChoice[]) => Result<Purchase>
  correctPurchasePrices: (purchaseId: string, costs: number[]) => Result<Purchase>
  cancelPurchase: (purchaseId: string) => Result<Purchase>
  savePayable: (input: Parameters<typeof ops.savePayable>[1]) => Result<Payable>
  payPayable: (input: { payableId: string; amount: number; method: string; date: string }) => Result<Movement>
  saveFixedCost: (item: FixedCost) => Result<FixedCost>
  payFixedCost: (input: { fixedId: string; period: string; amount: number; method: string; date: string; withTax?: boolean }) => Result<Movement>
  saveDailyExpense: (item: DailyExpense) => Result<DailyExpense>
  payDailyExpense: (input: { dailyId: string; amount?: number; method?: string }) => Result<Movement>
  createSettlement: (input: { to: string; slips: ops.SettlementSlip[]; note: string }) => Result<DepositSettlement>
  updateWorker: (id: string, patch: ops.WorkerPatch) => Result<User>
  /** Guarda el PIN de un trabajador. El PIN no se queda en el navegador. */
  setWorkerPin: (userId: string, pin: string) => Promise<string | null>
  /** Firma con el PIN lo que se trabajó en una visita. */
  signWork: (appointmentId: string, activities: string[], pin: string) => Promise<string | null>
  payPayroll: (input: { period: string; lines: PayrollLine[]; method: string; date: string }) => Result<PayrollRun>
  voidPayroll: (id: string) => Result<null>
  saveTask: (task: Omit<Task, 'createdAt'> & { createdAt?: string }) => Result<Task>
  setTaskStatus: (id: string, status: TaskStatus) => Result<Task>
  removeTask: (id: string) => Result<null>
  closeCash: (input: { date: string; opening: number; counted: number; note: string; count?: CashCount; slips?: ops.SlipInput[] }) => Result<CashClose>
  recordDeposit: (input: { date: string; amount: number; bank: string; reference: string; note: string }) => Result<CashDeposit>
  removeDeposit: (id: string) => Result<null>
  recordEmployeePurchase: (input: Omit<Parameters<typeof ops.recordEmployeePurchase>[1], 'userId'>) => Result<Sale>
  settleEmployeeCredit: (saleId: string, method: string) => Result<Movement>
  clockIn: () => Result<Attendance>
  clockOut: () => Result<Attendance>
  saveAttendance: (record: Attendance) => Result<Attendance>
  removeAttendance: (id: string) => Result<null>
  setTaxRegime: (regime: Settings['taxRegime']) => void
  updateSettings: (patch: Partial<Settings>) => void
  ensureThread: (phone: string, name: string, petName: string) => string | null
  sendMessage: (conversationId: string, body: string, template?: boolean) => Promise<string | null>
  /** Manda una foto JPG o PNG al hilo. El texto, si lo hay, va como pie de foto. */
  sendImage: (conversationId: string, file: File, caption: string) => Promise<string | null>
  felStatus: () => Promise<{ configured: boolean; emitterReady: boolean }>
  lookupNit: (nit: string) => Promise<{ ok: true; name: string } | { ok: false; error: string }>
  certifySale: (saleId: string) => Promise<string | null>
  certifyMovement: (movementId: string) => Promise<string | null>
  certifyFolio: (folio: number) => Promise<string | null>
  voidCertifiedSale: (saleId: string, reason: string) => Promise<string | null>
  waCloudStatus: () => Promise<{ configured: boolean; phoneNumberId: string; template: string } | null>
  /** Baja un archivo de WhatsApp con la sesión y lo deja listo para mostrar. */
  waMedia: (id: string) => Promise<{ url: string; mime: string } | { error: string }>
  markRead: (conversationId: string) => void
  resetDemo: () => void
  exportBackup: () => string | null
  importBackup: (raw: string) => string | null
}

const Ctx = createContext<Store | null>(null)

export function StoreProvider({ children }: { children: ReactNode }) {
  const bootSession = useRef(readSession())
  const mediaCache = useRef(new Map<string, { url: string; mime: string }>())
  /** Copia de este equipo con cambios sin subir; se une una sola vez al llegar los datos del servidor. */
  const restoreRef = useRef(bootSession.current ? readCache() : null)
  const [state, setState] = useState<AppState>(() => {
    const session = bootSession.current
    const cached = restoreRef.current
    if (session) return { ...(cached ?? anonymous(null)), users: cached?.users ?? [], sessionUserId: session.userId }
    return anonymous(readJson<PublicData>(localStorage, PUBLIC))
  })
  const [unsynced, setUnsynced] = useState(false)
  const [booting, setBooting] = useState(() => Boolean(bootSession.current && !restoreRef.current))
  const [syncNotice, setSyncNotice] = useState('')
  const [weakPassword, setWeakPassword] = useState(() => sessionStorage.getItem(WEAK) === '1')
  const [mustChangePassword, setMustChangePassword] = useState(() => sessionStorage.getItem(MUST_CHANGE) === '1')
  const latest = useRef(state)
  /** Ids de mensajes entrantes ya oídos. Null hasta la primera carga del servidor, para no sonar el historial. */
  const heardInbound = useRef<Set<string> | null>(null)
  const server = useRef<AppState | null>(null)
  const pending = useRef<Mutation[]>([])
  const touched = useRef<Touched>({})
  const token = useRef<string | null>(bootSession.current?.token ?? null)
  const pushing = useRef(false)
  const pushTimer = useRef<number | null>(null)
  const engine = useRef<{ push: () => void; loadPrivate: () => Promise<boolean>; loadPublic: () => Promise<void>; expire: () => void } | null>(null)

  function noticeInbound(next: AppState) {
    if (!token.current || !server.current) {
      if (!token.current) heardInbound.current = null
      return
    }
    const arrived = incomingCount(heardInbound.current ?? new Set(), next.conversations)
    const first = heardInbound.current === null
    heardInbound.current = arrived.next
    if (first || arrived.count === 0) return
    const user = next.users.find((item) => item.id === next.sessionUserId) ?? null
    if (!allowsAny(user, ['whatsapp', 'whatsapp_enviar'])) return
    emitIncoming(arrived.count)
  }

  function show(next: AppState) {
    latest.current = next
    setState(next)
    noticeInbound(next)
    setUnsynced(pending.current.length > 0)
    if (token.current) {
      const saved = readSync()
      const base = server.current?.revision ?? saved.base
      const dirty = pending.current.length > 0 || (!server.current && saved.dirty)
      if (!dirty) touched.current = {}
      persist(next, { base, dirty, touched: server.current ? touched.current : unite(saved.touched ?? {}, touched.current) })
    }
  }

  async function waitSynced() {
    for (let attempt = 0; attempt < 25; attempt++) {
      if (pending.current.length === 0 && !pushing.current) return true
      await engine.current?.push()
      await new Promise((resolve) => window.setTimeout(resolve, 200))
    }
    return pending.current.length === 0
  }

  async function certifyFel(body: { saleId?: string; movementId?: string }) {
    try {
      if (!(await waitSynced())) return 'El cobro todavía no llegó al servidor. La factura se puede reintentar.'
      const response = await request('POST', '/api/fel/certify', body)
      const data = (await response.json().catch(() => ({}))) as { error?: string; state?: AppState }
      if (data.state) {
        server.current = data.state
        pending.current = []
        show(absorb(data.state, latest.current.sessionUserId))
      }
      if (!response.ok) return data.error ?? 'No se pudo certificar la factura.'
      return null
    } catch {
      return OFFLINE
    }
  }

  function request(method: string, url: string, body?: unknown) {
    const headers: Record<string, string> = {}
    if (body !== undefined) headers['content-type'] = 'application/json'
    if (token.current) headers.authorization = `Bearer ${token.current}`
    return fetch(url, { method, cache: 'no-store', headers, body: body === undefined ? undefined : JSON.stringify(body) })
  }

  /** Vuelve a aplicar los cambios pendientes sobre la copia del servidor. Los que ya no caben se descartan con aviso. */
  function rebase() {
    if (!server.current) return
    let next = absorb(server.current, latest.current.sessionUserId)
    const kept: Mutation[] = []
    let dropped = 0
    for (const mutation of pending.current) {
      const applied = mutation(next)
      if (applied) {
        next = applied
        kept.push(mutation)
      } else dropped += 1
    }
    pending.current = kept
    if (dropped) setSyncNotice('Otro equipo cambió los mismos datos al mismo tiempo. Un cambio de este equipo no se pudo aplicar; revisa el registro y vuelve a hacerlo si hace falta.')
    show(next)
  }

  function schedulePush(delay = 150) {
    if (pushTimer.current !== null) window.clearTimeout(pushTimer.current)
    pushTimer.current = window.setTimeout(() => {
      pushTimer.current = null
      engine.current?.push()
    }, delay)
  }

  function commit(mutation: Mutation) {
    const next = mutation(latest.current)
    if (!next) return false
    touchedBy(latest.current, next, touched.current)
    pending.current.push(mutation)
    show(next)
    schedulePush()
    return true
  }

  engine.current = {
    async push() {
      if (pushing.current || !token.current || pending.current.length === 0) return
      if (!server.current) {
        await engine.current?.loadPrivate()
        return
      }
      pushing.current = true
      const sent = pending.current.length
      const payload = outgoing(latest.current)
      let retry = 0
      try {
        const response = await request('PUT', '/api/state', { base: server.current.revision ?? 0, state: payload })
        if (response.status === 200) {
          const body = (await response.json()) as { revision: number; state?: AppState }
          server.current = body.state ?? { ...payload, revision: body.revision }
          pending.current = pending.current.slice(sent)
          rebase()
        } else if (response.status === 409) {
          const body = (await response.json()) as { state: AppState }
          server.current = body.state
          rebase()
          retry = 50
        } else if (response.status === 401) {
          engine.current?.expire()
        } else {
          const body = (await response.json().catch(() => ({}))) as { error?: string }
          pending.current = []
          setSyncNotice(body.error ?? 'El servidor no aceptó el último cambio.')
          rebase()
        }
      } catch {
        retry = 4000
      } finally {
        pushing.current = false
        if (pending.current.length > 0 && retry) schedulePush(retry)
        else if (pending.current.length > 0) schedulePush()
      }
    },
    async loadPrivate() {
      try {
        const response = await request('GET', '/api/state')
        if (response.status === 401) {
          engine.current?.expire()
          return false
        }
        if (!response.ok) return false
        const remote = (await response.json()) as AppState
        const sync = readSync()
        server.current = remote
        const cached = restoreRef.current
        restoreRef.current = null
        if (cached && sync.dirty) {
          const same = (remote.revision ?? 0) === sync.base
          const marks = sync.touched
          if (marks) touched.current = unite(touched.current, marks)
          pending.current = [same ? () => ({ ...cached, revision: remote.revision }) : (current) => mergeOffline(current, cached, marks), ...pending.current]
        }
        rebase()
        if (pending.current.length > 0) schedulePush()
        return true
      } catch {
        return false
      }
    },
    async loadPublic() {
      try {
        const response = await fetch('/api/public', { cache: 'no-store' })
        if (!response.ok) return
        const raw = await response.text()
        const unchanged = raw === localStorage.getItem(PUBLIC) && latest.current.revision === (JSON.parse(raw) as PublicData).revision
        localStorage.setItem(PUBLIC, raw)
        if (!token.current && !unchanged) show(anonymous(JSON.parse(raw) as PublicData))
      } catch {
        /* Sin conexión el sitio sigue con la última copia del catálogo. */
      }
    },
    expire() {
      const dirty = pending.current.length > 0
      clearSession()
      token.current = null
      server.current = null
      pending.current = []
      if (!dirty) clearCache()
      sessionStorage.setItem(EXPIRED, '1')
      setWeakPassword(false)
      show(anonymous(readJson<PublicData>(localStorage, PUBLIC)))
      void engine.current?.loadPublic()
    },
  }

  useEffect(() => {
    if (token.current) void engine.current?.loadPrivate().finally(() => setBooting(false))
    else void engine.current?.loadPublic()

    const poll = async () => {
      // También con la pestaña atrás: el aviso suena cuando cae el mensaje, no al volver.
      if (!token.current || pushing.current || pending.current.length > 0) return
      if (!server.current) {
        await engine.current?.loadPrivate()
        return
      }
      try {
        const response = await request('GET', `/api/state?since=${server.current.revision ?? 0}`)
        if (response.status === 204) return
        if (response.status === 401) {
          engine.current?.expire()
          return
        }
        if (!response.ok || pushing.current || pending.current.length > 0) return
        server.current = (await response.json()) as AppState
        rebase()
      } catch {
        /* Sin red: se reintenta en el siguiente ciclo. */
      }
    }
    const timer = window.setInterval(() => void poll(), POLL_MS)
    const publicTimer = window.setInterval(() => {
      if (!token.current && !document.hidden) void engine.current?.loadPublic()
    }, PUBLIC_POLL_MS)
    const wake = () => {
      if (document.hidden) return
      if (token.current) void poll()
      else void engine.current?.loadPublic()
    }
    const online = () => {
      engine.current?.push()
      wake()
    }
    document.addEventListener('visibilitychange', wake)
    window.addEventListener('online', online)
    return () => {
      window.clearInterval(timer)
      window.clearInterval(publicTimer)
      document.removeEventListener('visibilitychange', wake)
      window.removeEventListener('online', online)
    }
  }, [])

  const api = useMemo<Store>(() => {
    const currentUser = state.users.find((user) => user.id === state.sessionUserId && user.active) ?? null
    const can = (permission: Permission) => userAllows(currentUser, permission)

    /** Aplica una operación al instante y la deja en cola; si otro equipo guardó antes, se repite sobre su versión. */
    function run<T>(permission: Permission | Permission[] | null, op: (current: AppState) => Op<T>): Result<T> {
      if (permission && !(Array.isArray(permission) ? permission.some(can) : can(permission))) return { ok: false, error: DENIED }
      if (!currentUser) return { ok: false, error: 'Vuelve a entrar al panel.' }
      const result = op(latest.current)
      if (!result.ok) return result
      commit((current) => {
        const again = current === latest.current ? result : op(current)
        return again.ok ? ops.withCounters({ ...current, ...again.patch }) : null
      })
      return { ok: true, value: result.value }
    }

    async function setPassword(userId: string, password: string, current?: string) {
      try {
        const response = await request('POST', '/api/password', { userId, password, current })
        if (response.ok) return null
        const body = (await response.json().catch(() => ({}))) as { error?: string }
        return body.error ?? 'No se pudo guardar la clave.'
      } catch {
        return OFFLINE
      }
    }

    async function postPublic<T>(url: string, body: unknown): Promise<{ ok: true; value: T } | { ok: false; error: string }> {
      try {
        const response = await fetch(url, { method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
        const data = (await response.json().catch(() => ({}))) as T & { error?: string }
        if (!response.ok) return { ok: false, error: data.error ?? 'No se pudo enviar. Inténtalo de nuevo.' }
        void engine.current?.loadPublic()
        return { ok: true, value: data }
      } catch {
        return { ok: false, error: 'No se pudo enviar. Revisa la conexión e inténtalo de nuevo.' }
      }
    }

    function teamCheck(users: User[]) {
      return users.some((item) => item.active && item.role === 'Administrador' && userAllows(item, 'equipo'))
    }

    return {
      state,
      currentUser,
      isAdmin: currentUser?.role === 'Administrador',
      booting,
      unsynced,
      syncNotice,
      dismissSyncNotice: () => setSyncNotice(''),
      weakPassword,
      mustChangePassword,
      allows: can,
      login: async (username, password, remember = false) => {
        let response: Response
        try {
          response = await fetch('/api/login', {
            method: 'POST',
            cache: 'no-store',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ username, password, remember }),
          })
        } catch {
          return { ok: false, error: OFFLINE }
        }
        const body = (await response.json().catch(() => ({}))) as { token?: string; userId?: string; weak?: boolean; mustChange?: boolean; error?: string }
        if (!response.ok || !body.token || !body.userId) return { ok: false, error: body.error ?? 'Usuario o clave incorrectos.' }
        saveSession({ token: body.token, userId: body.userId }, remember)
        sessionStorage.removeItem(EXPIRED)
        if (body.weak) sessionStorage.setItem(WEAK, '1')
        else sessionStorage.removeItem(WEAK)
        if (body.mustChange) sessionStorage.setItem(MUST_CHANGE, '1')
        else sessionStorage.removeItem(MUST_CHANGE)
        setWeakPassword(Boolean(body.weak))
        setMustChangePassword(Boolean(body.mustChange))
        token.current = body.token
        server.current = null
        latest.current = { ...latest.current, sessionUserId: body.userId }
        restoreRef.current = readSync().dirty ? readCache() : null
        const loaded = await engine.current?.loadPrivate()
        if (!loaded) {
          clearSession()
          token.current = null
          return { ok: false, error: OFFLINE }
        }
        return { ok: true }
      },
      logout: () => {
        const old = token.current
        const dirty = pending.current.length > 0
        if (old) void fetch('/api/logout', { method: 'POST', headers: { authorization: `Bearer ${old}` }, keepalive: true }).catch(() => undefined)
        clearSession()
        token.current = null
        server.current = null
        pending.current = []
        if (!dirty) clearCache()
        setWeakPassword(false)
        setMustChangePassword(false)
        show(anonymous(readJson<PublicData>(localStorage, PUBLIC)))
        void engine.current?.loadPublic()
      },
      changeOwnPassword: async (current, next) => {
        if (!currentUser) return 'Vuelve a entrar al panel.'
        const problem = await setPassword(currentUser.id, next, current)
        if (!problem) {
          sessionStorage.removeItem(WEAK)
          sessionStorage.removeItem(MUST_CHANGE)
          setWeakPassword(false)
          setMustChangePassword(false)
        }
        return problem
      },
      bookAppointment: async (input) => {
        const result = await postPublic<{ folio: number; whatsapp?: boolean }>('/api/public/booking', input)
        return result.ok ? { ok: true, folio: result.value.folio, whatsapp: result.value.whatsapp } : result
      },
      placeShopOrder: async (input) => {
        const result = await postPublic<{ document: string; total: number }>('/api/public/order', input)
        return result.ok ? { ok: true, document: result.value.document, total: result.value.total } : result
      },
      addLead: async (lead) => {
        const result = await postPublic('/api/public/lead', lead)
        return result.ok ? null : result.error
      },
      addAppointment: (appointment, method, invoiced) =>
        run('citas', (current) => {
          if (slotTaken(current.appointments, appointment.date, appointment.time, appointment.service)) {
            return { ok: false, error: 'Ese horario ya tiene 3 citas. Elige otro.' }
          }
          const employeeCode = (appointment.employeeCode || currentUser?.employeeCode || '').trim()
          const phone = normalizePhone(appointment.phone)
          const petCode = resolvePetCode(current.appointments, { ...appointment, phone })
          const next: Appointment = {
            ...appointment,
            id: newId(),
            folio: ops.nextFolio(current),
            phone,
            petCode,
            employeeCode: employeeCode || undefined,
            employeeId: employeeCode ? current.users.find((item) => item.employeeCode === employeeCode)?.id : undefined,
          }
          const charged = ops.chargeAppointment({ ...current, appointments: [next, ...current.appointments] }, next, method, can('citas_cobrar'), invoiced)
          if (!charged.ok) return charged
          return { ok: true, value: next, patch: { ...charged.patch, appointments: [next, ...current.appointments] } }
        }),
      updateAppointment: (id, patch, method, invoiced) =>
        run('citas', (current) => {
          const previous = current.appointments.find((item) => item.id === id)
          if (!previous) return { ok: false, error: 'Esa cita ya no existe.' }
          const nextPatch = { ...patch }
          if (nextPatch.cost !== undefined && nextPatch.cost !== previous.cost && !can('costos')) nextPatch.cost = previous.cost
          if (nextPatch.status === 'cancelada' && previous.status !== 'cancelada' && !can('citas_cancelar')) {
            return { ok: false, error: 'No tienes permiso para cancelar citas.' }
          }
          if (nextPatch.employeeCode !== undefined) {
            const employeeCode = nextPatch.employeeCode.trim()
            nextPatch.employeeCode = employeeCode || undefined
            nextPatch.employeeId = employeeCode ? current.users.find((item) => item.employeeCode === employeeCode)?.id : undefined
          }
          const next: Appointment = {
            ...previous,
            ...nextPatch,
            id: previous.id,
            folio: previous.folio,
            phone: nextPatch.phone !== undefined ? normalizePhone(nextPatch.phone) : previous.phone,
          }
          if (
            (next.date !== previous.date || next.time !== previous.time || next.service !== previous.service) &&
            slotTaken(current.appointments, next.date, next.time, next.service, next.id)
          ) {
            return { ok: false, error: 'Ese horario ya tiene 3 citas. Elige otro.' }
          }
          if (!next.petCode?.trim()) next.petCode = resolvePetCode(current.appointments.filter((item) => item.id !== id), next)
          const charged = ops.chargeAppointment(current, next, method, can('citas_cobrar'), invoiced)
          if (!charged.ok) return charged
          return {
            ok: true,
            value: charged.value,
            patch: { ...charged.patch, appointments: current.appointments.map((item) => (item.id === id ? next : item)) },
          }
        }),
      setVisitPhoto: (id, slot, data) =>
        run('fichas_fotos', (current) => {
          const previous = current.appointments.find((item) => item.id === id)
          if (!previous) return { ok: false, error: 'Esa cita ya no existe.' }
          const index = slot === 'antes' ? 0 : 2
          let report = previous.report
          if (report) {
            const photos = Array.from({ length: 4 }, (_, photoIndex) => report?.photos?.[photoIndex] ?? '')
            photos[index] = data
            report = { ...report, photos }
          }
          const next: Appointment = { ...previous, ...(slot === 'antes' ? { beforePhoto: data } : { afterPhoto: data }), ...(report ? { report } : {}) }
          return { ok: true, value: null, patch: { appointments: current.appointments.map((item) => (item.id === id ? next : item)) } }
        }).ok,
      addUser: async (user) => {
        if (!can('equipo')) return 'No tienes permiso para gestionar el equipo.'
        const { password, ...rest } = user
        const username = rest.username.trim()
        const name = rest.name.trim()
        if (!name || !username || !password.trim()) return 'Completa nombre, usuario y clave.'
        if (password.trim().length < 8) return 'La clave debe tener al menos 8 caracteres.'
        const id = newId()
        const result = run('equipo', (current) => {
          if (current.users.some((item) => item.username.toLowerCase() === username.toLowerCase())) return { ok: false, error: 'Ese usuario ya existe.' }
          const next: User = {
            ...rest,
            id,
            name,
            username,
            active: true,
            permissionsVersion: rest.permissions ? PERMISSIONS_VERSION : rest.permissionsVersion,
          }
          return { ok: true, value: next, patch: { users: [...current.users, next] } }
        })
        if (!result.ok) return result.error
        return setPassword(id, password)
      },
      updateUser: async (id, patch) => {
        if (!can('equipo')) return 'No tienes permiso para gestionar el equipo.'
        const name = patch.name.trim()
        const username = patch.username.trim()
        if (!name || !username) return 'Completa nombre y usuario.'
        if (patch.password?.trim() && patch.password.trim().length < 8) return 'La clave debe tener al menos 8 caracteres.'
        const result = run('equipo', (current) => {
          const target = current.users.find((item) => item.id === id)
          if (!target) return { ok: false, error: 'Usuario no encontrado.' }
          if (current.users.some((item) => item.id !== id && item.username.toLowerCase() === username.toLowerCase())) return { ok: false, error: 'Ese usuario ya existe.' }
          const next: User = {
            ...target,
            name,
            lastName: patch.lastName !== undefined ? patch.lastName.trim() : target.lastName,
            phone: patch.phone !== undefined ? patch.phone.trim() : target.phone,
            email: patch.email !== undefined ? patch.email.trim() : target.email,
            salary: patch.salary !== undefined ? patch.salary : target.salary,
            bonus: patch.bonus !== undefined ? patch.bonus : target.bonus,
            incentive: patch.incentive !== undefined ? patch.incentive : target.incentive,
            commissionRate: patch.commissionRate !== undefined ? patch.commissionRate : target.commissionRate,
            salaryAdvance: patch.salaryAdvance !== undefined ? patch.salaryAdvance : target.salaryAdvance,
            workerExpense: patch.workerExpense !== undefined ? patch.workerExpense : target.workerExpense,
            username,
            role: patch.role,
            permissions: patch.permissions,
            permissionsVersion: patch.permissions ? PERMISSIONS_VERSION : target.permissionsVersion,
          }
          const users = current.users.map((item) => (item.id === id ? next : item))
          if (!teamCheck(users)) return { ok: false, error: 'Debe quedar un administrador activo con acceso a Equipo.' }
          return { ok: true, value: next, patch: { users } }
        })
        if (!result.ok) return result.error
        return patch.password?.trim() ? setPassword(id, patch.password) : null
      },
      setControl: (year, month, field, value) => {
        run('control_editar', (current) => {
          const rows = current.controlRows ?? []
          const index = rows.findIndex((item) => item.year === year && item.month === month)
          const previous = index >= 0 ? rows[index] : { year, month, values: {} }
          const values = { ...previous.values }
          if (value === null) {
            delete values[field]
            if (field === 'deas') delete values.extra
          } else values[field] = Number.isFinite(value) ? value : 0
          const nextRow = { ...previous, values }
          const controlRows = index >= 0 ? rows.map((item, itemIndex) => (itemIndex === index ? nextRow : item)) : [...rows, nextRow]
          return { ok: true, value: null, patch: { controlRows } }
        })
      },
      toggleUser: (id) => {
        if (id === state.sessionUserId) return 'No puedes desactivar la sesión actual.'
        const result = run('equipo', (current) => {
          if (!current.users.some((item) => item.id === id)) return { ok: false, error: 'Usuario no encontrado.' }
          const users = current.users.map((item) => (item.id === id ? { ...item, active: !item.active } : item))
          if (!teamCheck(users)) return { ok: false, error: 'Debe quedar un administrador activo con acceso a Equipo.' }
          return { ok: true, value: null, patch: { users } }
        })
        return result.ok ? null : result.error
      },
      addMovement: (movement) =>
        run(movement.type === 'egreso' ? ['egresos', 'gastos'] : 'movimientos', (current) => {
          const concept = movement.concept.trim()
          if (!concept || !Number.isFinite(movement.amount) || movement.amount <= 0) return { ok: false, error: 'Concepto y un monto mayor a cero son obligatorios.' }
          if (!movement.method || movement.method === 'Pedido') return { ok: false, error: 'Elige el medio de pago.' }
          if (ops.closedOn(current, movement.date)) return { ok: false, error: 'La caja de ese día ya se cerró.' }
          const short = movement.type === 'egreso' ? ops.pettyShort(current.movements, movement.method, movement.amount) : null
          if (short) return { ok: false, error: short }
          const document = movement.document?.trim() || ops.nextDocument(current, movement.type)
          const next: Movement = { ...movement, id: newId(), at: new Date().toISOString(), document, concept, notes: movement.notes.trim(), amount: ops.round2(movement.amount) }
          return { ok: true, value: next, patch: { movements: [next, ...current.movements] } }
        }),
      issueExpenseAuth: (input) => run('gastos', (current) => ops.issueExpenseAuth(current, { ...input, by: currentUser?.id })),
      cancelExpenseAuth: (id) => run('gastos', (current) => ops.cancelExpenseAuth(current, id)),
      reportExpenseAuth: (input) => run(null, (current) => ops.reportExpenseAuth(current, { ...input, by: currentUser?.id })),
      saveProduct: (product) => {
        const previous = (latest.current.products ?? []).find((item) => item.id === product.id)
        const onlyVisibility = Boolean(previous) && JSON.stringify({ ...previous, active: 0 }) === JSON.stringify({ ...product, active: 0 })
        const result = run(onlyVisibility ? ['tienda_visibilidad', 'tienda_precios'] : ['tienda_precios', 'inventario_crear', 'ajustar', 'compras'], (current) => ops.saveProduct(current, product, can('ajustar')))
        return result.ok ? null : result.error
      },
      importInventory: (rows) => {
        if (!can('inventario_crear') || !can('ajustar')) {
          return { ok: false, error: 'Para subir el inventario hace falta permiso de crear productos y de ajustar existencias.' }
        }
        return run('ajustar', (current) => ops.importInventory(current, rows))
      },
      recordSale: (input) => run('caja', (current) => ops.recordSale(current, { ...input, userId: currentUser?.id })),
      settleOrder: (movementId, method, invoiced) => run('pedidos_cobrar', (current) => ops.settleOrder(current, movementId, method, undefined, invoiced)),
      voidSale: (saleId, reason) => run('anular', (current) => ops.voidSale(current, saleId, reason)),
      adjustStock: (input) => run('ajustar', (current) => ops.adjustStock(current, input)),
      saveSupplier: (supplier) => run('compras', (current) => ops.saveSupplier(current, supplier)),
      recordPurchase: (input) => run('compras', (current) => ops.recordPurchase(current, input)),
      placeSupplierOrder: (input) => run('compras', (current) => ops.placeSupplierOrder(current, input)),
      reopenSupplierOrder: (purchaseId) => run('compras', (current) => ops.reopenSupplierOrder(current, purchaseId)),
      receiveSupplierOrder: (purchaseId, choices) => run('compras', (current) => ops.receiveSupplierOrder(current, purchaseId, choices)),
      correctPurchasePrices: (purchaseId, costs) => run('compras', (current) => ops.correctPurchasePrices(current, purchaseId, costs)),
      cancelPurchase: (purchaseId) => run('compras', (current) => ops.cancelPurchase(current, purchaseId)),
      savePayable: (input) => run('por_pagar', (current) => ops.savePayable(current, input)),
      payPayable: (input) => run('por_pagar', (current) => ops.payPayable(current, input)),
      saveFixedCost: (item) => run('gastos', (current) => ops.saveFixedCost(current, item)),
      payFixedCost: (input) => run('gastos', (current) => ops.payFixedCost(current, input)),
      saveDailyExpense: (item) => run('gastos', (current) => ops.saveDailyExpense(current, item)),
      payDailyExpense: (input) => run(['corte', 'gastos'], (current) => ops.payDailyExpense(current, input)),
      createSettlement: (input) => run(['corte', 'corte_depositos'], (current) => ops.createSettlement(current, { ...input, userId: currentUser?.id })),
      updateWorker: (id, patch) => run('planilla_salarios', (current) => ops.updateWorker(current, id, patch)),
      setWorkerPin: async (userId, pin) => {
        try {
          const response = await request('POST', '/api/pin', { userId, pin })
          if (response.status === 204) {
            await engine.current?.loadPrivate()
            return null
          }
          const body = (await response.json().catch(() => ({}))) as { error?: string }
          return body.error ?? 'No se pudo guardar el PIN.'
        } catch {
          return OFFLINE
        }
      },
      signWork: async (appointmentId, activities, pin) => {
        try {
          const response = await request('POST', '/api/work', { appointmentId, activities, pin })
          const data = (await response.json().catch(() => ({}))) as { error?: string; state?: AppState }
          if (!response.ok) return data.error ?? 'No se pudo firmar.'
          if (data.state) {
            server.current = data.state
            rebase()
          }
          return null
        } catch {
          return OFFLINE
        }
      },
      payPayroll: (input) => run('planilla_pagar', (current) => ops.payPayroll(current, input)),
      voidPayroll: (id) => run('planilla_anular', (current) => ops.voidPayroll(current, id)),
      saveTask: (task) => run('tareas', (current) => ops.saveTask(current, task, currentUser?.id)),
      setTaskStatus: (id, status) => run('tareas', (current) => ops.setTaskStatus(current, id, status)),
      removeTask: (id) =>
        run('tareas', (current) => {
          const task = (current.tasks ?? []).find((item) => item.id === id)
          if (task && task.createdBy !== currentUser?.id && !can('tareas_borrar')) {
            return { ok: false, error: 'Solo quien creó la tarea o un administrador puede borrarla.' }
          }
          return ops.removeTask(current, id)
        }),
      closeCash: (input) => run('corte', (current) => ops.closeCash(current, { ...input, userId: currentUser?.id })),
      recordDeposit: (input) => run('corte_depositos', (current) => ops.recordDeposit(current, { ...input, userId: currentUser?.id })),
      removeDeposit: (id) => run('corte_depositos', (current) => ops.removeDeposit(current, id)),
      recordEmployeePurchase: (input) => run(input.credit ? 'empleados_credito' : 'empleados', (current) => ops.recordEmployeePurchase(current, { ...input, userId: currentUser?.id })),
      settleEmployeeCredit: (saleId, method) => run('empleados_credito', (current) => ops.settleEmployeeCredit(current, saleId, method)),
      clockIn: () => run(null, (current) => ops.clockIn(current, currentUser?.id ?? '')),
      clockOut: () => run(null, (current) => ops.clockOut(current, currentUser?.id ?? '')),
      saveAttendance: (record) => run('asistencia_equipo', (current) => ops.saveAttendance(current, record)),
      removeAttendance: (id) =>
        run('asistencia_equipo', (current) => ({ ok: true, value: null, patch: { attendance: (current.attendance ?? []).filter((item) => item.id !== id) } })),
      setTaxRegime: (regime) => {
        run('conta_regimen', (current) => ({ ok: true, value: null, patch: { settings: ops.changeRegime(current.settings, regime) } }))
      },
      updateSettings: (patch) => {
        const allowed = Object.keys(patch).every((key) => settingAllowed(currentUser, key))
        if (!allowed) return
        run(null, (current) => ({ ok: true, value: null, patch: { settings: { ...current.settings, ...patch } } }))
      },
      ensureThread: (phone, name, petName) => {
        const found = state.conversations.find((item) => samePhone(item.phone, phone))
        if (found) return found.id
        if (!can('whatsapp_enviar')) return null
        const next: Conversation = {
          id: newId(),
          phone: normalizePhone(phone.trim()) || phone.trim(),
          name: name.trim() || 'Cliente',
          petName: petName.trim(),
          unread: 0,
          messages: [],
        }
        const result = run('whatsapp_enviar', (current) => ({ ok: true, value: next.id, patch: { conversations: [next, ...current.conversations] } }))
        return result.ok ? result.value : null
      },
      felStatus: async () => {
        try {
          const response = await request('GET', '/api/fel/status')
          if (!response.ok) return { configured: false, emitterReady: false }
          return (await response.json()) as { configured: boolean; emitterReady: boolean }
        } catch {
          return { configured: false, emitterReady: false }
        }
      },
      lookupNit: async (nit) => {
        try {
          const response = await request('POST', '/api/fel/nit', { nit })
          const data = (await response.json().catch(() => ({}))) as { name?: string; error?: string }
          if (!response.ok || !data.name) return { ok: false, error: data.error ?? 'No se pudo consultar el NIT.' }
          return { ok: true, name: data.name }
        } catch {
          return { ok: false, error: OFFLINE }
        }
      },
      certifySale: async (saleId) => certifyFel({ saleId }),
      certifyMovement: async (movementId) => certifyFel({ movementId }),
      certifyFolio: async (folio) => {
        if (!(await waitSynced())) return 'El cobro todavía no llegó al servidor. La factura se puede reintentar.'
        const movement = latest.current.movements.find((item) => item.folio === folio && item.type === 'ingreso' && item.invoiced && !item.reverses)
        if (!movement) return 'No encontré el cobro de esa cita para facturar.'
        return certifyFel({ movementId: movement.id })
      },
      voidCertifiedSale: async (saleId, reason) => {
        if (!can('anular')) return DENIED
        try {
          if (!(await waitSynced())) return 'El cobro todavía no llegó al servidor. Espera un momento y vuelve a anular.'
          const response = await request('POST', '/api/fel/anular', { saleId, reason })
          const data = (await response.json().catch(() => ({}))) as { error?: string; state?: AppState }
          if (!response.ok) return data.error ?? 'No se pudo anular la factura.'
          if (data.state) {
            server.current = data.state
            pending.current = []
            show(absorb(data.state, latest.current.sessionUserId))
          }
          return null
        } catch {
          return OFFLINE
        }
      },
      sendMessage: async (conversationId, body, template = false) => {
        const text = body.trim()
        if (!text) return 'Escribe el mensaje.'
        if (!can('whatsapp_enviar')) return DENIED
        try {
          const response = await request('POST', '/api/whatsapp/send', { conversationId, text, template })
          const data = (await response.json().catch(() => ({}))) as { error?: string; state?: AppState }
          if (!response.ok) return data.error ?? 'No se pudo enviar por WhatsApp.'
          if (data.state) {
            server.current = data.state
            pending.current = []
            show(absorb(data.state, latest.current.sessionUserId))
          }
          return null
        } catch {
          return OFFLINE
        }
      },
      sendImage: async (conversationId, file, caption) => {
        if (!can('whatsapp_enviar')) return DENIED
        if (file.size === 0) return 'Elige una imagen.'
        if (file.size > 5 * 1024 * 1024) return 'La imagen es muy pesada. El máximo es 5 MB.'
        let image = ''
        try {
          image = await readFileBase64(file)
        } catch (error) {
          return error instanceof Error ? error.message : 'No se pudo leer la imagen.'
        }
        try {
          const response = await request('POST', '/api/whatsapp/image', { conversationId, caption: caption.trim(), image })
          const data = (await response.json().catch(() => ({}))) as { error?: string; state?: AppState }
          if (!response.ok) return data.error ?? 'No se pudo enviar la imagen.'
          if (data.state) {
            server.current = data.state
            pending.current = []
            show(absorb(data.state, latest.current.sessionUserId))
          }
          return null
        } catch {
          return OFFLINE
        }
      },
      waCloudStatus: async () => {
        try {
          const response = await request('GET', '/api/whatsapp/status')
          if (!response.ok) return null
          return (await response.json()) as { configured: boolean; phoneNumberId: string; template: string }
        } catch {
          return null
        }
      },
      waMedia: async (id) => {
        const hit = mediaCache.current.get(id)
        if (hit) return hit
        try {
          const response = await request('GET', `/api/whatsapp/media/${encodeURIComponent(id)}`)
          if (!response.ok) {
            const body = (await response.json().catch(() => null)) as { error?: string } | null
            return { error: body?.error ?? 'No se pudo cargar el archivo.' }
          }
          const blob = await response.blob()
          const loaded = { url: URL.createObjectURL(blob), mime: blob.type }
          mediaCache.current.set(id, loaded)
          return loaded
        } catch {
          return { error: 'No se pudo cargar el archivo. Revisa la conexión.' }
        }
      },
      markRead: (conversationId) => {
        if (!state.conversations.some((item) => item.id === conversationId && item.unread > 0)) return
        run('whatsapp', (current) => ({
          ok: true,
          value: null,
          patch: { conversations: current.conversations.map((item) => (item.id === conversationId ? { ...item, unread: 0 } : item)) },
        }))
      },
      exportBackup: () => {
        if (!can('respaldo')) return null
        return JSON.stringify({ ...outgoing(state), exportedAt: new Date().toISOString() })
      },
      importBackup: (raw) => {
        if (!can('respaldo')) return 'No tienes permiso para restaurar datos.'
        const parsed = parseBackup(raw, state)
        if ('error' in parsed) return parsed.error
        const result = run('respaldo', () => ({ ok: true, value: null, patch: { ...parsed.state, sessionUserId: state.sessionUserId, revision: undefined } }))
        return result.ok ? null : result.error
      },
      resetDemo: () => {
        if (currentUser?.role !== 'Administrador') return
        run('equipo', () => ({ ok: true, value: null, patch: { ...createSeed(), sessionUserId: state.sessionUserId, revision: undefined } }))
      },
    }
  }, [state, booting, unsynced, syncNotice, weakPassword, mustChangePassword])

  return <Ctx.Provider value={api}>{children}</Ctx.Provider>
}

export function useStore() {
  const store = useContext(Ctx)
  if (!store) throw new Error('useStore debe usarse dentro de StoreProvider')
  return store
}
