import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import fs from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { allows, allowsAny, settingAllowed } from '../src/access'
import { cleanSalesTiers, cleanServiceRates } from '../src/payroll'
import { cleanActivities, cleanWorkLogs, takenActivities, workLabel } from '../src/work'
import { BOOKABLE_SERVICES } from '../src/catalog'
import { isoDate, longDate, MEDIA_LABEL, newId, normalizePhone, publicSiteContent } from '../src/format'
import { auditIncoming, closedOn, nextFolio, placeOrder, settleExpenseAuths, voidSale, withCounters } from '../src/ops'
import {
  cancelDocument,
  certifyDocument,
  cleanFelEmitter,
  emitterReady,
  felStatus,
  loadFelConfig,
  lookupNit,
  movementDocument,
  saleDocument,
  stampMovement,
  stampSale,
} from './fel'
import { createSeed, DATA_VERSION } from '../src/seed'
import { visibleCatalog } from '../src/shop'
import type { Appointment, AppState, Attendance, Lead, Movement, Permission, User, WorkLog } from '../src/types'
import { BOOKING_SLOTS, resolvePetCode, slotPassed, slotTaken, visitMinutes } from '../src/visit'
import {
  appendOutbound,
  applyWebhook,
  cacheWaMedia,
  deliverImage,
  dispatchOutbound,
  findThread,
  fromMetaNetwork,
  isOwnWebhook,
  loadWaConfig,
  webhookReceipt,
  loadWaMedia,
  MediaError,
  readOutboundImage,
  validSignature,
  verifyWebhook,
  waStatus,
  withinServiceWindow,
} from './whatsapp'
import { createPushStore, notifyWhatsApp, readDeviceSubscription } from './push'

type Session = { userId: string; expires: number; remember: boolean }
type Auth = { passwords: Record<string, string>; sessions: Record<string, Session>; mustChange?: Record<string, true>; pins?: Record<string, string> }
type Lock = { count: number; strikes: number; until: number }

const HOUR = 3_600_000
const SESSION_MS = 12 * HOUR
const REMEMBER_MS = 30 * 24 * HOUR
const MAX_TRIES = 5
const PRIVATE_LIMIT = 40 * 1024 * 1024
const PUBLIC_LIMIT = 64 * 1024
/** Una foto de 5 MB en base64 cabe aquí. Nginx del sitio ya acepta cuerpos más grandes. */
const IMAGE_LIMIT = 8 * 1024 * 1024
const PUBLIC_WINDOW = 10 * 60_000
const PUBLIC_MAX = 20
const KEEP_BACKUPS = 30
const DEMO_PASSWORD = 'pups2026'
const HASH = /^[0-9a-f]{64}$/
const DATA_URL = /^data:(?:image\/(png|jpe?g|webp|gif)|application\/(pdf));base64,([A-Za-z0-9+/=]+)$/
const MEDIA_NAME = /^[0-9a-f]{32}\.(png|jpg|webp|gif|pdf)$/

/** Quién puede cambiar cada colección. Si llega cambiada sin alguno de esos permisos, se conserva lo del servidor. */
const GUARDED: [keyof AppState, Permission[]][] = [
  ['appointments', ['citas', 'fichas', 'fichas_fotos', 'egresos', 'caja']],
  [
    'movements',
    ['caja', 'movimientos', 'egresos', 'gastos', 'compras', 'por_pagar', 'planilla_pagar', 'planilla_anular', 'pedidos_cobrar', 'anular', 'empleados', 'empleados_credito', 'citas_cobrar', 'corte_depositos'],
  ],
  ['sales', ['caja', 'anular', 'empleados', 'empleados_credito']],
  ['products', ['caja', 'tienda_precios', 'tienda_visibilidad', 'inventario', 'inventario_crear', 'ajustar', 'compras', 'empleados', 'anular', 'pedidos_cobrar']],
  ['stockMoves', ['caja', 'inventario', 'inventario_crear', 'ajustar', 'compras', 'empleados', 'anular', 'pedidos_cobrar']],
  ['payrolls', ['planilla_pagar', 'planilla_anular']],
  ['payables', ['compras', 'por_pagar', 'planilla_pagar', 'planilla_anular']],
  ['purchases', ['compras']],
  ['suppliers', ['compras']],
  ['fixedCosts', ['gastos']],
  ['dailyExpenses', ['gastos']],
  ['cashCloses', ['corte']],
  ['deposits', ['corte', 'corte_depositos']],
  ['settlements', ['corte', 'corte_depositos']],
  ['settlementOpenings', ['respaldo']],
  ['tasks', ['tareas']],
  ['conversations', ['whatsapp', 'whatsapp_enviar']],
  ['controlRows', ['control_editar']],
  ['leads', ['equipo']],
]

/** Quien tenga alguno de estos puede cambiar movimientos que no sean cobros abiertos. */
const BROAD_MOVEMENTS: Permission[] = ['compras', 'gastos', 'por_pagar', 'planilla_pagar', 'planilla_anular', 'equipo']

const LISTS: (keyof AppState)[] = [...GUARDED.map(([key]) => key), 'attendance']
const COUNTER_JUMP = 1000
const MAX_LINE_QTY = 20
const MAX_DAILY_BOOKINGS = 2
const PRUNE_EVERY = 10 * 60_000

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

export function hashSecret(password: string) {
  const salt = randomBytes(16)
  return `scrypt$${salt.toString('hex')}$${scryptSync(password.trim(), salt, 64).toString('hex')}`
}

export function verifySecret(stored: string, password: string) {
  const clean = password.trim()
  if (stored.startsWith('scrypt$')) {
    const [, salt, hash] = stored.split('$')
    if (!salt || !hash) return false
    const expected = Buffer.from(hash, 'hex')
    const derived = scryptSync(clean, Buffer.from(salt, 'hex'), expected.length)
    return timingSafeEqual(derived, expected)
  }
  if (HASH.test(stored)) {
    const legacy = createHash('sha256').update(`pups:${clean}`).digest()
    return timingSafeEqual(legacy, Buffer.from(stored, 'hex'))
  }
  return false
}

let decoyHash = ''

/** Clave de relleno: un usuario inexistente tarda lo mismo en responder que uno real. */
function decoy() {
  if (!decoyHash) decoyHash = hashSecret(randomBytes(16).toString('hex'))
  return decoyHash
}

export function weakSecret(password: string) {
  const clean = password.trim()
  return clean === DEMO_PASSWORD || clean.length < 8
}

function sha(value: string) {
  return createHash('sha256').update(value).digest('hex')
}

function writeAtomic(file: string, data: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(temp, data, { mode: 0o600 })
  fs.renameSync(temp, file)
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T
  } catch {
    return null
  }
}

function send(response: ServerResponse, status: number, body?: unknown) {
  response.statusCode = status
  response.setHeader('Cache-Control', 'no-store')
  if (body === undefined) {
    response.end()
    return
  }
  response.setHeader('Content-Type', 'application/json; charset=utf-8')
  response.end(JSON.stringify(body))
}

function readBody(request: IncomingMessage, limit: number) {
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    request.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > limit) {
        reject(new HttpError(413, 'La información enviada es demasiado grande.'))
        request.destroy()
        return
      }
      chunks.push(Buffer.from(chunk))
    })
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    request.on('error', reject)
  })
}

async function readJsonBody<T>(request: IncomingMessage, limit: number): Promise<T> {
  const raw = await readBody(request, limit)
  try {
    return JSON.parse(raw) as T
  } catch {
    throw new HttpError(400, 'La solicitud no es válida.')
  }
}

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

/** Detrás de un proxy local (PUPS_TRUST_PROXY=1) la IP real llega en X-Real-IP; sin esa variable no se confía en encabezados. */
function clientIp(request: IncomingMessage) {
  const direct = request.socket.remoteAddress ?? 'desconocido'
  const forwarded = request.headers['x-real-ip']
  const ip = process.env.PUPS_TRUST_PROXY === '1' && LOOPBACK.has(direct) && typeof forwarded === 'string' && forwarded.trim() ? forwarded.trim().slice(0, 64) : direct
  return networkOf(ip)
}

/** Una IPv6 se agrupa por su red /64: rotar la parte final no da intentos nuevos. */
export function networkOf(ip: string) {
  const clean = ip.replace(/^::ffff:/, '')
  if (!clean.includes(':')) return clean
  const [head] = clean.split('::')
  const groups = head.split(':').filter(Boolean)
  if (clean.includes('::') && groups.length < 4) return `${groups.join(':')}::/64`
  return `${clean.split(':').slice(0, 4).join(':')}::/64`
}

function text(value: unknown, max = 120) {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function strip(state: AppState): AppState {
  return { ...state, sessionUserId: null, users: state.users.map(({ password: _password, ...user }) => user as User) }
}

/** Lo que cada usuario puede leer: sin claves y sin planillas, salarios ni compras si su rol no los usa. */
export function viewFor(user: User, state: AppState): AppState {
  const base = strip(state)
  const books = allows(user, 'contabilidad') || allows(user, 'equipo')
  const pay = books || allows(user, 'planilla') || allows(user, 'planilla_pagar') || allows(user, 'planilla_salarios') || allows(user, 'asistencia_equipo')
  const buy = books || ['compras', 'gastos', 'por_pagar'].some((permission) => allows(user, permission as Permission))
  return {
    ...base,
    users: pay
      ? base.users
      : base.users.map(({ salary: _salary, bonus: _bonus, commissionRate: _rate, incentive: _incentive, salaryAdvance: _advance, workerExpense: _expense, serviceRates: _rates, salesCommission: _sales, ...item }) => item as User),
    ...(pay ? {} : { payrolls: [] }),
    ...(buy ? {} : { purchases: [], suppliers: [], fixedCosts: [] }),
    ...(buy || pay ? {} : { payables: [] }),
    ...(pay ? {} : { attendance: (base.attendance ?? []).filter((item) => item.userId === user.id) }),
  }
}

/**
 * Quien no lleva planilla solo marca su propia entrada y salida, con la hora del servidor; un registro por día
 * abierto a la vez. Los registros de los demás y las correcciones quedan como estaban.
 */
function limitAttendance(user: User, current: AppState, incoming: Attendance[] | undefined, now = new Date()): Attendance[] {
  const before = current.attendance ?? []
  const known = byId(before)
  const stamp = now.toISOString()
  const today = isoDate(now)
  const result = [...before]
  for (const item of incoming ?? []) {
    if (item.userId !== user.id || typeof item.id !== 'string') continue
    const previous = known.get(item.id)
    if (!previous) {
      // El día lo pone el equipo (hora de Guatemala) si no se aleja más de un día del reloj del servidor.
      const near = /^\d{4}-\d{2}-\d{2}$/.test(item.date) && Math.abs(Date.parse(item.date) - Date.parse(today)) <= 86_400_000
      const date = near ? item.date : today
      if (!user.active || result.some((other) => other.userId === user.id && other.date === date && !other.outAt)) continue
      result.unshift({ id: item.id, userId: user.id, date, inAt: stamp })
    } else if (previous.userId === user.id && !previous.outAt && item.outAt) {
      result[result.indexOf(previous)] = { ...previous, outAt: stamp }
    }
  }
  return result
}

function same(left: unknown, right: unknown) {
  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null)
}

type Keyed = { id: string }

function byId<T extends Keyed>(items: T[] | undefined) {
  return new Map((items ?? []).map((item) => [item.id, item]))
}

/** El sello FEL solo lo escribe el servidor. El panel no puede inventarlo ni borrarlo. */
function keepFel<T extends { id: string; fel?: import('../src/types').FelStamp }>(current: T[], incoming: T[]) {
  const before = byId(current)
  return incoming.map((item) => {
    const previous = before.get(item.id)
    if (!previous) {
      const { fel: _fel, ...rest } = item
      return rest as T
    }
    return { ...item, fel: previous.fel }
  })
}

function keepMovementFel(current: Movement[], incoming: Movement[]) {
  return keepFel(current, incoming)
}

/** Revisa que cada colección tenga la forma esperada antes de guardarla. */
function validShape(incoming: AppState) {
  if (incoming.version !== DATA_VERSION) return false
  if (!Array.isArray(incoming.users) || !Array.isArray(incoming.appointments) || !Array.isArray(incoming.movements)) return false
  if (!incoming.settings || typeof incoming.settings !== 'object' || Array.isArray(incoming.settings)) return false
  for (const key of [...LISTS, 'users', 'expenseAuths'] as (keyof AppState)[]) {
    const value = incoming[key]
    if (value === undefined) continue
    if (!Array.isArray(value)) return false
    if (value.some((item) => !item || typeof item !== 'object' || Array.isArray(item))) return false
    if (key !== 'controlRows' && value.some((item) => typeof (item as Partial<Keyed>).id !== 'string')) return false
  }
  if (incoming.counters !== undefined) {
    if (!incoming.counters || typeof incoming.counters !== 'object') return false
    if (Object.values(incoming.counters).some((value) => typeof value !== 'number' || !Number.isFinite(value) || value < 0)) return false
  }
  return true
}

/** Un día con corte de caja queda congelado: sus movimientos cobrados no se agregan, cambian ni borran. */
function lockClosedDays(current: AppState, incoming: Movement[]) {
  if ((current.cashCloses ?? []).length === 0) return incoming
  const frozen = (item: Movement) => closedOn(current, item.date) && item.method !== 'Pedido'
  const before = byId(current.movements)
  const result = incoming.flatMap((item) => {
    const previous = before.get(item.id)
    if (previous && frozen(previous)) return [previous]
    if (frozen(item)) return previous ? [previous] : []
    return [item]
  })
  const present = new Set(result.map((item) => item.id))
  for (const item of current.movements) if (frozen(item) && !present.has(item.id)) result.push(item)
  return result
}

/** Con solo caja se cambian o quitan cobros de citas y pedidos por cobrar; egresos, compras y planillas quedan como estaban. */
function limitCashier(current: AppState, incoming: Movement[]) {
  const open = (item: Movement) => item.type === 'ingreso' && (item.method === 'Pedido' || item.folio != null)
  const before = byId(current.movements)
  const result = incoming.map((item) => {
    const previous = before.get(item.id)
    return previous && !open(previous) && !same(previous, item) ? previous : item
  })
  const present = new Set(result.map((item) => item.id))
  for (const item of current.movements) if (!open(item) && !present.has(item.id)) result.push(item)
  return result
}

export function createApi(dataDir = path.resolve('data')) {
  const stateFile = path.join(dataDir, 'pups.json')
  const authFile = path.join(dataDir, 'auth.json')
  const mediaDir = path.join(dataDir, 'media')
  const backupDir = path.join(dataDir, 'respaldos')
  const push = createPushStore(path.join(dataDir, 'push.json'))
  const locks = new Map<string, Lock>()
  const publicHits = new Map<string, number[]>()
  let cached: { state: AppState; mtime: number } | null = null

  function loadAuth(): Auth {
    const raw = readJson<Auth>(authFile)
    return { passwords: raw?.passwords ?? {}, sessions: raw?.sessions ?? {}, mustChange: raw?.mustChange ?? {}, pins: raw?.pins ?? {} }
  }

  function saveAuth(auth: Auth) {
    const now = Date.now()
    for (const [key, session] of Object.entries(auth.sessions)) if (session.expires < now) delete auth.sessions[key]
    writeAtomic(authFile, JSON.stringify(auth))
  }

  function backup() {
    if (!fs.existsSync(stateFile)) return
    const day = isoDate()
    const target = path.join(backupDir, `pups-${day}.json`)
    fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 })
    const pushFile = path.join(dataDir, 'push.json')
    const pushCopy = path.join(backupDir, `push-${day}.json`)
    if (fs.existsSync(pushFile) && !fs.existsSync(pushCopy)) {
      fs.copyFileSync(pushFile, pushCopy)
      fs.chmodSync(pushCopy, 0o600)
    }
    if (fs.existsSync(target)) return
    fs.copyFileSync(stateFile, target)
    fs.chmodSync(target, 0o600)
    if (fs.existsSync(authFile)) {
      const authCopy = path.join(backupDir, `auth-${day}.json`)
      fs.copyFileSync(authFile, authCopy)
      fs.chmodSync(authCopy, 0o600)
    }
    const old = fs
      .readdirSync(backupDir)
      .filter((name) => name.startsWith('pups-'))
      .sort()
      .slice(0, -KEEP_BACKUPS)
    for (const name of old) {
      fs.rmSync(path.join(backupDir, name), { force: true })
      fs.rmSync(path.join(backupDir, name.replace('pups-', 'auth-')), { force: true })
      fs.rmSync(path.join(backupDir, name.replace('pups-', 'push-')), { force: true })
    }
  }

  /** Solo se guardan fotos subidas o archivos del propio sitio; una URL externa se descarta. */
  function storeMedia(value: string | undefined) {
    if (!value) return value
    if (!value.startsWith('data:')) return value.startsWith('/') && !value.startsWith('//') ? value : ''
    const match = DATA_URL.exec(value)
    if (!match) return ''
    const buffer = Buffer.from(match[3], 'base64')
    if (match[2] && buffer.subarray(0, 5).toString('latin1') !== '%PDF-') return ''
    const kind = match[1] ?? match[2]
    const extension = kind === 'jpeg' ? 'jpg' : kind
    const name = `${sha(buffer.toString('base64')).slice(0, 32)}.${extension}`
    const file = path.join(mediaDir, name)
    if (!fs.existsSync(file)) {
      fs.mkdirSync(mediaDir, { recursive: true })
      fs.writeFileSync(file, buffer)
    }
    return `/api/media/${name}`
  }

  /** Las fotos viajan como archivo aparte; el estado solo guarda la ruta. */
  function extractMedia(state: AppState) {
    let changed = false
    const swap = (value: string | undefined) => {
      const next = storeMedia(value)
      if (next !== value) changed = true
      return next
    }
    const appointments = state.appointments.map((item) => {
      const beforePhoto = swap(item.beforePhoto)
      const afterPhoto = swap(item.afterPhoto)
      const photos = item.report?.photos?.map((photo) => swap(photo) ?? '')
      return {
        ...item,
        beforePhoto,
        afterPhoto,
        ...(item.report ? { report: { ...item.report, photos: photos ?? item.report.photos } } : {}),
      }
    })
    const products = state.products?.map((item) => ({ ...item, image: swap(item.image) ?? '' }))
    const gallery = state.settings?.gallery?.map((item) => ({ ...item, src: swap(item.src) ?? '' }))
    const settings = gallery ? { ...state.settings, gallery } : state.settings
    const deposits = state.deposits?.map((item) => (item.photo ? { ...item, photo: swap(item.photo) ?? '' } : item))
    return { state: { ...state, appointments, products, settings, ...(deposits ? { deposits } : {}) }, changed }
  }

  /** Pasa las claves del archivo de datos al archivo de acceso. Ninguna clave sale del servidor. */
  function migrate(input: AppState) {
    // Gastos fijos diarios de origen: solo una vez, cuando la lista nunca existió.
    let state: AppState = input.dailyExpenses
      ? input
      : {
          ...input,
          dailyExpenses: [
            { id: 'daily-panel', name: 'Panel', category: 'Otros gastos', amount: 100, method: 'Efectivo', active: true },
            { id: 'daily-pasivos', name: 'Pasivos laborales', category: 'Prestaciones laborales', amount: 100, method: 'Efectivo', active: true },
          ],
        }
    // Comisión por ventas de Isabella y Hugo: desde Q10,000 gana Q200 y desde Q12,000 gana Q500. Solo si aún no tienen escalones.
    const tiered = state.users.some((user) => user.employeeCode && user.salesCommission === undefined && /^(isabella|hugo)\b/i.test(user.name))
    if (tiered) {
      state = {
        ...state,
        users: state.users.map((user) =>
          user.employeeCode && user.salesCommission === undefined && /^(isabella|hugo)\b/i.test(user.name)
            ? { ...user, salesCommission: [{ from: 10000, amount: 200 }, { from: 12000, amount: 500 }] }
            : user,
        ),
      }
    }
    // PIN inicial de Isabella (123) y Hugo (321). Solo si todavía no tienen uno; después se cambia en su perfil.
    const authPins = loadAuth()
    authPins.pins = authPins.pins ?? {}
    let pinsChanged = false
    for (const user of state.users) {
      if (!user.employeeCode || authPins.pins[user.id]) continue
      const pin = /^isabella\b/i.test(user.name) ? '123' : /^hugo\b/i.test(user.name) ? '321' : ''
      if (!pin) continue
      authPins.pins[user.id] = hashSecret(pin)
      pinsChanged = true
    }
    if (pinsChanged) {
      saveAuth(authPins)
      state = { ...state, users: state.users.map((user) => (authPins.pins?.[user.id] ? { ...user, pinSet: true } : user)) }
    }
    const pending = state.users.filter((user) => typeof user.password === 'string' && user.password)
    if (pending.length === 0) return state
    const auth = loadAuth()
    for (const user of pending) {
      if (auth.passwords[user.id]) continue
      const stored = user.password as string
      auth.passwords[user.id] = HASH.test(stored) || stored.startsWith('scrypt$') ? stored : hashSecret(stored)
    }
    saveAuth(auth)
    return strip(state)
  }

  function readState(): AppState {
    if (fs.existsSync(stateFile)) {
      const mtime = fs.statSync(stateFile).mtimeMs
      if (cached && cached.mtime === mtime) return cached.state
      const parsed = readJson<AppState>(stateFile)
      if (parsed && Array.isArray(parsed.users) && Array.isArray(parsed.appointments)) {
        // Saldo inicial del cuadre: hasta el 23 de diciembre van servicios 1,635 y ventas 185; la plataforma cuadra desde el 24.
        const current = parsed.settlementOpenings?.[0]
        const wanted = !current || current.id === 'opening-1' ? [{ id: 'opening-2', date: '2026-12-24', servicios: 1635, ventas: 185 }] : parsed.settlementOpenings
        const clean = migrate(wanted === parsed.settlementOpenings ? parsed : { ...parsed, settlementOpenings: wanted })
        const { state: withMedia, changed } = extractMedia(clean)
        if (clean !== parsed || changed) return writeState({ ...withMedia, revision: (parsed.revision ?? 0) + 1 })
        cached = { state: parsed, mtime }
        return parsed
      }
      fs.copyFileSync(stateFile, `${stateFile}.danado-${Date.now()}`)
    }
    const seed = createSeed()
    return writeState(migrate({ ...seed, revision: 1 }))
  }

  function writeState(state: AppState) {
    backup()
    const ready = { ...state, sessionUserId: null }
    writeAtomic(stateFile, JSON.stringify(ready))
    cached = { state: ready, mtime: fs.statSync(stateFile).mtimeMs }
    return ready
  }

  /** Los consecutivos nunca bajan, aunque se borre un documento o un equipo mande números viejos. */
  function commit(state: AppState, current: AppState) {
    const counters: Record<string, number> = {}
    for (const key of new Set([...Object.keys(state.counters ?? {}), ...Object.keys(current.counters ?? {})])) {
      const saved = current.counters?.[key] ?? 0
      counters[key] = Math.max(saved, Math.min(state.counters?.[key] ?? 0, saved + COUNTER_JUMP))
    }
    return writeState(withCounters({ ...state, counters, revision: (current.revision ?? 0) + 1 }))
  }

  function authenticate(request: IncomingMessage) {
    const header = request.headers.authorization ?? ''
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : ''
    if (!token) return null
    const auth = loadAuth()
    const key = sha(token)
    const session = auth.sessions[key]
    if (!session || session.expires < Date.now()) return null
    const state = readState()
    const user = state.users.find((item) => item.id === session.userId && item.active)
    if (!user) return null
    if (!session.remember && session.expires - Date.now() < SESSION_MS / 2) {
      session.expires = Date.now() + SESSION_MS
      saveAuth(auth)
    }
    return { user, key, state }
  }

  function requireUser(request: IncomingMessage) {
    const found = authenticate(request)
    if (!found) throw new HttpError(401, 'La sesión venció. Vuelve a entrar.')
    return found
  }

  let prunedAt = Date.now()

  /** Los mapas de intentos y solicitudes se limpian solos para no crecer sin fin. */
  function prune(now: number) {
    if (now - prunedAt < PRUNE_EVERY) return
    prunedAt = now
    for (const [ip, hits] of publicHits) if (hits.every((at) => now - at >= PUBLIC_WINDOW)) publicHits.delete(ip)
    for (const [key, lock] of locks) if (lock.until < now - PRUNE_EVERY) locks.delete(key)
  }

  function limitPublic(request: IncomingMessage) {
    const ip = clientIp(request)
    const now = Date.now()
    prune(now)
    const hits = (publicHits.get(ip) ?? []).filter((at) => now - at < PUBLIC_WINDOW)
    if (hits.length >= PUBLIC_MAX) throw new HttpError(429, 'Demasiadas solicitudes. Espera unos minutos.')
    hits.push(now)
    publicHits.set(ip, hits)
  }

  /** Une lo que manda el panel con lo guardado, respetando lo que cada permiso puede cambiar. */
  function guard(user: User, current: AppState, incoming: AppState): AppState {
    if (!validShape(incoming)) throw new HttpError(400, 'Los datos enviados no son válidos.')
    const team = allows(user, 'equipo')
    let users: User[]
    if (team) {
      const auth = loadAuth()
      let adopted = false
      users = incoming.users.map(({ password, ...rest }) => {
        const previous = current.users.find((item) => item.id === rest.id)
        rest = { ...rest, pinSet: previous?.pinSet }
        if (typeof password === 'string' && (HASH.test(password) || password.startsWith('scrypt$')) && !auth.passwords[rest.id]) {
          auth.passwords[rest.id] = password
          adopted = true
        }
        return rest as User
      })
      if (adopted) saveAuth(auth)
      if (!users.some((item) => item.active && item.role === 'Administrador' && allows(item, 'equipo'))) {
        throw new HttpError(400, 'Debe quedar un administrador activo con acceso a Equipo.')
      }
    } else {
      const payroll = allows(user, 'planilla_salarios')
      users = current.users.map((item) => {
        const next = payroll ? incoming.users.find((candidate) => candidate.id === item.id) : undefined
        if (!next) return item
        return {
          ...item,
          commissionRate: next.commissionRate,
          bonus: next.bonus,
          incentive: next.incentive,
          salaryAdvance: next.salaryAdvance,
          workerExpense: next.workerExpense,
          hiredAt: next.hiredAt,
          salary: next.salary,
          salesGoal: next.salesGoal,
          servicesGoal: next.servicesGoal,
          serviceRates: cleanServiceRates(next.serviceRates),
          salesCommission: cleanSalesTiers(next.salesCommission) ?? [],
        }
      })
    }
    const settings = { ...current.settings } as Record<string, unknown>
    const proposed = (incoming.settings ?? {}) as Record<string, unknown>
    for (const key of new Set([...Object.keys(current.settings), ...Object.keys(proposed)])) {
      if (!settingAllowed(user, key)) continue
      if (proposed[key] === undefined) delete settings[key]
      else if (key === 'fel') {
        const emitter = cleanFelEmitter(proposed[key] as Record<string, string>)
        if (!emitter) throw new HttpError(400, 'Los datos fiscales del emisor no son válidos.')
        settings[key] = emitter
      } else settings[key] = proposed[key]
    }
    const merged: AppState = { ...incoming, users, settings: settings as AppState['settings'], sessionUserId: null }
    for (const [key, permissions] of GUARDED) {
      if (!permissions.some((permission) => allows(user, permission)) && !same(incoming[key], current[key])) {
        ;(merged as Record<string, unknown>)[key] = current[key]
      }
    }
    if (!BROAD_MOVEMENTS.some((permission) => allows(user, permission))) {
      merged.movements = limitCashier(current, merged.movements)
    }
    merged.movements = lockClosedDays(current, merged.movements)
    const settled = settleExpenseAuths({
      canManage: allows(user, 'gastos'),
      canDaily: allows(user, 'corte'),
      userId: user.id,
      current,
      guardedMovements: merged.movements,
      incomingMovements: incoming.movements,
      incomingAuths: Array.isArray(incoming.expenseAuths) ? incoming.expenseAuths : undefined,
    })
    merged.expenseAuths = settled.expenseAuths
    merged.movements = lockClosedDays(current, settled.movements)
    if (!allows(user, 'asistencia_equipo')) merged.attendance = limitAttendance(user, current, incoming.attendance)
    // Lo firmado con PIN solo lo escribe el servidor. Un respaldo sí puede restaurarlo.
    {
      const before = byId(current.appointments)
      const restore = allows(user, 'respaldo')
      const kept = merged.appointments.map((item) => {
        const previous = before.get(item.id)
        if (!previous) {
          const { work: _work, ...rest } = item
          return rest
        }
        if (previous.work?.length) return { ...item, work: previous.work }
        if (restore) {
          const restored = cleanWorkLogs(item.work)
          if (restored.length) return { ...item, work: restored }
        }
        const { work: _work, ...rest } = item
        return rest
      })
      const present = new Set(kept.map((item) => item.id))
      for (const previous of current.appointments) {
        if (previous.work?.length && !present.has(previous.id)) kept.push(previous)
      }
      merged.appointments = kept
    }
    if (!allows(user, 'costos')) {
      const before = byId(current.appointments)
      merged.appointments = merged.appointments.map((item) => {
        const previous = before.get(item.id)
        return previous && previous.cost > 0 && item.cost !== previous.cost ? { ...item, cost: previous.cost } : item
      })
    }
    if (!allows(user, 'citas_cancelar')) {
      const before = byId(current.appointments)
      merged.appointments = merged.appointments.map((item) => {
        const previous = before.get(item.id)
        return previous && previous.status !== 'cancelada' && item.status === 'cancelada' ? { ...item, status: previous.status } : item
      })
    }
    if (!allows(user, 'ajustar') && merged.products) {
      const before = byId(current.products ?? [])
      merged.products = merged.products.map((item) => {
        const previous = before.get(item.id)
        return previous && item.cost !== previous.cost ? { ...item, cost: previous.cost } : item
      })
    }
    if (!allows(user, 'anular')) {
      const before = byId(current.sales ?? [])
      const triedVoid = (incoming.sales ?? []).some((item) => {
        const previous = before.get(item.id)
        return Boolean(previous && previous.status !== 'anulada' && item.status === 'anulada')
      })
      if (triedVoid) {
        merged.sales = current.sales
        merged.movements = current.movements
        merged.products = current.products
        merged.stockMoves = current.stockMoves
      }
    }
    merged.sales = keepFel(current.sales ?? [], merged.sales ?? [])
    merged.movements = keepMovementFel(current.movements, merged.movements)
    const certified = (current.sales ?? []).find((sale) => sale.fel?.status === 'certificada' && (merged.sales ?? []).some((item) => item.id === sale.id && item.status === 'anulada') && sale.status !== 'anulada')
    if (certified) throw new HttpError(400, 'Esa venta tiene factura electrónica. Anúlala desde el historial para avisar al certificador.')
    const problem = auditIncoming(user, current, merged, { canReplaceHistory: allows(user, 'respaldo') })
    if (problem) throw new HttpError(400, problem)
    return merged
  }

  async function login(request: IncomingMessage, response: ServerResponse) {
    const body = await readJsonBody<{ username?: string; password?: string; remember?: boolean }>(request, PUBLIC_LIMIT)
    const username = text(body.username).toLowerCase()
    const password = typeof body.password === 'string' ? body.password : ''
    const lockKey = `${username}|${clientIp(request)}`
    const lock = locks.get(lockKey)
    const now = Date.now()
    if (lock && lock.until > now) {
      const wait = Math.ceil((lock.until - now) / 1000)
      send(response, 429, { error: `Demasiados intentos. Espera ${wait} s e inténtalo de nuevo.`, wait })
      return
    }
    const state = readState()
    const auth = loadAuth()
    const user = state.users.find((item) => item.username.toLowerCase() === username && item.active)
    const stored = user ? auth.passwords[user.id] : undefined
    const valid = verifySecret(stored ?? decoy(), password)
    if (!user || !stored || !password || !valid) {
      const next = lock ?? { count: 0, strikes: 0, until: 0 }
      next.count += 1
      if (next.count >= MAX_TRIES) {
        next.strikes += 1
        next.count = 0
        next.until = now + Math.min(15 * 60_000, 60_000 * 2 ** (next.strikes - 1))
      }
      locks.set(lockKey, next)
      send(response, 401, { error: 'Usuario o clave incorrectos.' })
      return
    }
    locks.delete(lockKey)
    if (!stored.startsWith('scrypt$')) auth.passwords[user.id] = hashSecret(password)
    const token = randomBytes(32).toString('base64url')
    const remember = body.remember === true
    auth.sessions[sha(token)] = { userId: user.id, remember, expires: now + (remember ? REMEMBER_MS : SESSION_MS) }
    saveAuth(auth)
    send(response, 200, { token, userId: user.id, weak: weakSecret(password), mustChange: auth.mustChange?.[user.id] === true })
  }

  async function changePassword(request: IncomingMessage, response: ServerResponse) {
    const { user, key } = requireUser(request)
    const body = await readJsonBody<{ userId?: string; password?: string; current?: string }>(request, PUBLIC_LIMIT)
    const userId = text(body.userId, 80)
    const password = typeof body.password === 'string' ? body.password : ''
    const auth = loadAuth()
    if (!allows(user, 'equipo')) {
      if (userId !== user.id) throw new HttpError(403, 'No tienes permiso para cambiar esa clave.')
      const stored = auth.passwords[user.id]
      if (!stored || !verifySecret(stored, typeof body.current === 'string' ? body.current : '')) {
        throw new HttpError(400, 'La clave actual no coincide.')
      }
    }
    if (password.trim().length < 8) throw new HttpError(400, 'La clave debe tener al menos 8 caracteres.')
    if (password.trim() === DEMO_PASSWORD) throw new HttpError(400, 'Elige una clave distinta a la de demostración.')
    auth.passwords[userId] = hashSecret(password)
    auth.mustChange = auth.mustChange ?? {}
    if (userId === user.id) delete auth.mustChange[userId]
    else auth.mustChange[userId] = true
    for (const [other, session] of Object.entries(auth.sessions)) if (session.userId === userId && other !== key) delete auth.sessions[other]
    saveAuth(auth)
    send(response, 204)
  }


  async function setPin(request: IncomingMessage, response: ServerResponse) {
    const { user } = requireUser(request)
    if (!allows(user, 'equipo') && !allows(user, 'planilla_salarios')) throw new HttpError(403, 'No tienes permiso para asignar el PIN.')
    const body = await readJsonBody<{ userId?: string; pin?: string }>(request, PUBLIC_LIMIT)
    const userId = text(body.userId, 80)
    const pin = typeof body.pin === 'string' ? body.pin.trim() : ''
    if (!/^\d{3,6}$/.test(pin)) throw new HttpError(400, 'El PIN debe tener de 3 a 6 números.')
    const state = readState()
    const target = state.users.find((item) => item.id === userId && item.active && item.employeeCode)
    if (!target) throw new HttpError(400, 'Ese trabajador no existe o no tiene código.')
    const auth = loadAuth()
    auth.pins = auth.pins ?? {}
    if (Object.entries(auth.pins).some(([id, stored]) => id !== userId && verifySecret(stored, pin))) {
      throw new HttpError(400, 'Ese PIN ya lo usa otro trabajador. Elige otro.')
    }
    auth.pins[userId] = hashSecret(pin)
    saveAuth(auth)
    if (!target.pinSet) {
      const fresh = readState()
      commit({ ...fresh, users: fresh.users.map((item) => (item.id === userId ? { ...item, pinSet: true } : item)) }, fresh)
    }
    send(response, 204)
  }

  async function signWork(request: IncomingMessage, response: ServerResponse) {
    const { user } = requireUser(request)
    if (!allowsAny(user, ['fichas', 'egresos', 'constancias', 'citas'])) throw new HttpError(403, 'No tienes permiso para firmar la ficha.')
    const body = await readJsonBody<{ appointmentId?: string; activities?: unknown; pin?: string }>(request, PUBLIC_LIMIT)
    const pin = typeof body.pin === 'string' ? body.pin.trim() : ''
    const activities = cleanActivities(body.activities)
    if (activities.length === 0) throw new HttpError(400, 'Marca al menos una actividad.')
    const lockKey = `pin|${clientIp(request)}`
    const lock = locks.get(lockKey)
    const now = Date.now()
    if (lock && lock.until > now) throw new HttpError(429, `Demasiados intentos. Espera ${Math.ceil((lock.until - now) / 1000)} s.`)
    const state = readState()
    const auth = loadAuth()
    const worker = state.users.find((item) => item.active && item.employeeCode && auth.pins?.[item.id] && verifySecret(auth.pins[item.id], pin))
    if (!worker || !pin) {
      const next = lock ?? { count: 0, strikes: 0, until: 0 }
      next.count += 1
      if (next.count >= MAX_TRIES) {
        next.strikes += 1
        next.count = 0
        next.until = now + Math.min(15 * 60_000, 60_000 * 2 ** (next.strikes - 1))
      }
      locks.set(lockKey, next)
      throw new HttpError(401, 'PIN incorrecto.')
    }
    locks.delete(lockKey)
    const appointment = state.appointments.find((item) => item.id === text(body.appointmentId, 80))
    if (!appointment) throw new HttpError(404, 'Esa visita ya no existe.')
    if (appointment.status === 'cancelada') throw new HttpError(400, 'Una visita cancelada no genera comisión.')
    const taken = takenActivities(appointment, worker.id)
    const clash = activities.find((id) => taken.has(id))
    if (clash) throw new HttpError(400, `${workLabel(clash)} ya lo firmó otro trabajador en esta visita.`)
    const log: WorkLog = {
      userId: worker.id,
      name: [worker.name, worker.lastName].filter(Boolean).join(' '),
      employeeCode: worker.employeeCode ?? '',
      activities,
      at: new Date().toISOString(),
      date: appointment.date,
    }
    const work = [...(appointment.work ?? []).filter((item) => item.userId !== worker.id), log]
    const saved = commit(
      {
        ...state,
        appointments: state.appointments.map((item) => (item.id === appointment.id ? { ...item, work } : item)),
      },
      state,
    )
    send(response, 200, { revision: saved.revision, state: viewFor(user, saved) })
  }

  function publicData() {
    const state = readState()
    const today = isoDate()
    return {
      revision: state.revision ?? 0,
      products: visibleCatalog(state.products).map(({ cost: _cost, minStock: _min, sku: _sku, ...item }) => item),
      settings: {
        whatsapp: state.settings.whatsapp,
        address: state.settings.address,
        hours: state.settings.hours,
        ...publicSiteContent(state.settings),
      },
      busy: state.appointments
        .filter((item) => item.status !== 'cancelada' && item.date >= today)
        .map((item) => ({ date: item.date, time: item.time, minutes: visitMinutes(item) })),
    }
  }

  /**
   * Envía por WhatsApp y anota el mensaje sobre los datos más recientes. Mientras Meta responde pueden llegar otras
   * escrituras; guardar el estado leído antes de esperar las pisaría.
   */
  async function notifyWhatsapp(config: NonNullable<ReturnType<typeof loadWaConfig>>, base: AppState, input: Parameters<typeof dispatchOutbound>[2]) {
    const sent = await dispatchOutbound(config, base, input)
    if (!sent.result.ok) return sent.result
    const fresh = readState()
    commit(appendOutbound(fresh, { phone: input.phone, name: input.name, petName: input.petName, body: input.body, externalId: sent.result.externalId }), fresh)
    return sent.result
  }

  async function book(request: IncomingMessage, response: ServerResponse) {
    limitPublic(request)
    const body = await readJsonBody<Record<string, unknown>>(request, PUBLIC_LIMIT)
    const clientName = text(body.clientName)
    const phone = text(body.phone, 40)
    const petName = text(body.petName)
    const service = text(body.service)
    const date = text(body.date, 10)
    const time = text(body.time, 5)
    if (!clientName || !phone || !petName) throw new HttpError(400, 'Cliente, teléfono y mascota son obligatorios.')
    if (!BOOKABLE_SERVICES.includes(service)) throw new HttpError(400, 'Elige un servicio de la lista.')
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !BOOKING_SLOTS.includes(time)) throw new HttpError(400, 'Elige fecha y horario.')
    if (slotPassed(date, time)) throw new HttpError(400, 'Ese horario ya pasó. Elige otro.')
    const state = readState()
    if (slotTaken(state.appointments, date, time, service)) throw new HttpError(409, 'Ese horario ya tiene 3 citas. Elige otro.')
    const sameDay = state.appointments.filter((item) => item.date === date && item.status !== 'cancelada' && item.phone === normalizePhone(phone))
    if (sameDay.length >= MAX_DAILY_BOOKINGS) throw new HttpError(429, 'Ya tienes citas ese día. Escríbenos si necesitas otra.')
    const folio = nextFolio(state)
    const normalizedPhone = normalizePhone(phone)
    const appointment: Appointment = {
      id: newId(),
      folio,
      clientName,
      phone: normalizedPhone,
      petName,
      sex: text(body.sex, 20),
      breed: text(body.breed),
      size: text(body.size, 20),
      coat: text(body.coat, 20),
      service,
      date,
      time,
      allergies: text(body.allergies, 500),
      status: 'pendiente',
      cost: 0,
      petCode: resolvePetCode(state.appointments, { petName, phone: normalizedPhone, clientName }),
    }
    // La reserva se guarda antes de hablar con Meta: mientras se espera la respuesta otra solicitud puede escribir.
    const saved = commit({ ...state, appointments: [appointment, ...state.appointments] }, state)
    const wa = loadWaConfig()
    let notified = false
    if (wa) {
      const body = `Hola ${clientName}, recibimos tu reserva #${folio} para ${petName}: ${service} el ${longDate(date)} a las ${time}. Te confirmamos por este chat.`
      const result = await notifyWhatsapp(wa, saved, {
        phone,
        name: clientName,
        petName,
        body,
        forceTemplate: true,
        allowTemplate: true,
        templateParams: [clientName, String(folio), petName, service, `${longDate(date)} ${time}`],
      })
      notified = result.ok
      if (!result.ok) console.error('[whatsapp] reserva', result.error)
    }
    send(response, 200, { folio, whatsapp: notified })
  }

  async function order(request: IncomingMessage, response: ServerResponse) {
    limitPublic(request)
    const body = await readJsonBody<{ name?: string; phone?: string; lines?: { id?: unknown; qty?: unknown }[] }>(request, PUBLIC_LIMIT)
    const lines = Array.isArray(body.lines)
      ? body.lines.slice(0, 50).map((line) => ({ id: text(line.id, 80), qty: Number(line.qty) })).filter((line) => line.id && Number.isFinite(line.qty))
      : []
    if (lines.some((line) => !Number.isInteger(line.qty) || line.qty < 1 || line.qty > MAX_LINE_QTY)) {
      throw new HttpError(400, `Cada producto admite de 1 a ${MAX_LINE_QTY} unidades por pedido.`)
    }
    const state = readState()
    const result = placeOrder(state, { name: text(body.name), phone: text(body.phone, 40), lines })
    if (!result.ok) throw new HttpError(400, result.error)
    commit({ ...state, ...result.patch }, state)
    send(response, 200, result.value)
  }

  async function lead(request: IncomingMessage, response: ServerResponse) {
    limitPublic(request)
    const body = await readJsonBody<Record<string, unknown>>(request, PUBLIC_LIMIT)
    const name = text(body.name)
    const message = text(body.message, 2000)
    if (!name || !message) throw new HttpError(400, 'Nombre y mensaje son obligatorios.')
    const state = readState()
    const next: Lead = { id: newId(), createdAt: new Date().toISOString(), name, phone: text(body.phone, 40), message }
    commit({ ...state, leads: [next, ...state.leads] }, state)
    send(response, 204)
  }

  function findByAck(token: string) {
    const clean = token.trim()
    if (!clean || clean.length > 80) return null
    return readState().appointments.find((item) => item.report?.ackToken === clean) ?? null
  }

  function conformeInfo(appointment: Appointment) {
    return {
      folio: appointment.folio,
      petName: appointment.petName,
      date: appointment.date,
      ackedAt: appointment.report?.ackedAt,
      petCode: appointment.petCode,
    }
  }

  function getConforme(token: string, request: IncomingMessage, response: ServerResponse) {
    limitPublic(request)
    const appointment = findByAck(token)
    if (!appointment?.report) throw new HttpError(404, 'No encontramos esa constancia.')
    send(response, 200, conformeInfo(appointment))
  }

  function postConforme(token: string, request: IncomingMessage, response: ServerResponse) {
    limitPublic(request)
    const state = readState()
    const clean = token.trim()
    const index = state.appointments.findIndex((item) => item.report?.ackToken === clean)
    if (index < 0 || !state.appointments[index].report) throw new HttpError(404, 'No encontramos esa constancia.')
    const current = state.appointments[index]
    const report = current.report!
    if (report.ackedAt) {
      send(response, 200, conformeInfo(current))
      return
    }
    const next: Appointment = {
      ...current,
      report: { ...report, ackedAt: new Date().toISOString() },
    }
    const appointments = state.appointments.map((item, i) => (i === index ? next : item))
    commit({ ...state, appointments }, state)
    send(response, 200, conformeInfo(next))
  }

  async function putState(request: IncomingMessage, response: ServerResponse) {
    const { user } = requireUser(request)
    const body = await readJsonBody<{ base?: number; state?: AppState }>(request, PRIVATE_LIMIT)
    const current = readState()
    if (!body.state) throw new HttpError(400, 'Faltan los datos.')
    if (body.base !== (current.revision ?? 0)) {
      send(response, 409, { state: viewFor(user, current) })
      return
    }
    const merged = guard(user, current, body.state)
    const { state: withMedia, changed } = extractMedia(merged)
    const saved = commit(withMedia, current)
    const view = viewFor(user, saved)
    const sent = body.state
    const adjusted = changed || [...LISTS, 'users', 'settings', 'expenseAuths'].some((key) => !same(view[key as keyof AppState], key === 'users' ? strip(sent).users : sent[key as keyof AppState]))
    send(response, 200, adjusted ? { revision: saved.revision, state: view } : { revision: saved.revision })
  }

  function media(name: string, response: ServerResponse) {
    if (!MEDIA_NAME.test(name)) {
      send(response, 404)
      return
    }
    const file = path.join(mediaDir, name)
    if (!fs.existsSync(file)) {
      send(response, 404)
      return
    }
    const extension = name.split('.').pop()
    response.statusCode = 200
    response.setHeader('Content-Type', extension === 'pdf' ? 'application/pdf' : extension === 'jpg' ? 'image/jpeg' : `image/${extension}`)
    response.setHeader('X-Content-Type-Options', 'nosniff')
    if (extension === 'pdf') response.setHeader('Content-Security-Policy', "sandbox; default-src 'none'")
    response.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
    fs.createReadStream(file).pipe(response)
  }

  async function route(request: IncomingMessage, response: ServerResponse) {
    const url = new URL(request.url ?? '/', 'http://local')
    const method = request.method ?? 'GET'
    const at = url.pathname
    if (at.startsWith('/api/media/') && method === 'GET') return media(at.slice('/api/media/'.length), response)
    if (at === '/api/public' && method === 'GET') return send(response, 200, publicData())
    if (at === '/api/public/booking' && method === 'POST') return book(request, response)
    if (at === '/api/public/order' && method === 'POST') return order(request, response)
    if (at === '/api/public/lead' && method === 'POST') return lead(request, response)
    if (at.startsWith('/api/public/conforme/') && method === 'GET') return getConforme(decodeURIComponent(at.slice('/api/public/conforme/'.length)), request, response)
    if (at.startsWith('/api/public/conforme/') && method === 'POST') return postConforme(decodeURIComponent(at.slice('/api/public/conforme/'.length)), request, response)
    if (at === '/api/login' && method === 'POST') return login(request, response)
    if (at === '/api/logout' && method === 'POST') {
      const found = authenticate(request)
      if (found) {
        const auth = loadAuth()
        delete auth.sessions[found.key]
        saveAuth(auth)
      }
      return send(response, 204)
    }
    if (at === '/api/password' && method === 'POST') return changePassword(request, response)
    if (at === '/api/pin' && method === 'POST') return setPin(request, response)
    if (at === '/api/work' && method === 'POST') return signWork(request, response)
    if (at === '/api/state' && method === 'GET') {
      const { user, state } = requireUser(request)
      const since = Number(url.searchParams.get('since'))
      if (url.searchParams.has('since') && since === (state.revision ?? 0)) return send(response, 204)
      return send(response, 200, viewFor(user, state))
    }
    if (at === '/api/state' && method === 'PUT') return putState(request, response)
    if (at === '/api/whatsapp/status' && method === 'GET') {
      requireUser(request)
      return send(response, 200, waStatus(loadWaConfig()))
    }
    if (at.startsWith('/api/whatsapp/media/') && method === 'GET') {
      const { user, state: current } = requireUser(request)
      if (!allows(user, 'whatsapp') && !allows(user, 'whatsapp_enviar')) throw new HttpError(403, 'No tienes permiso para ver los mensajes de WhatsApp.')
      const id = decodeURIComponent(at.slice('/api/whatsapp/media/'.length))
      // Solo se entregan archivos que pertenecen a un mensaje guardado: no es un túnel hacia Meta.
      if (!current.conversations.some((thread) => thread.messages.some((message) => message.media?.id === id))) {
        throw new HttpError(404, 'Archivo no encontrado.')
      }
      try {
        const file = await loadWaMedia(loadWaConfig(), id, path.join(dataDir, 'wa-media'))
        response.statusCode = 200
        response.setHeader('Content-Type', file.mime)
        response.setHeader('Content-Length', file.data.length)
        response.setHeader('Cache-Control', 'private, max-age=86400')
        response.setHeader('Content-Disposition', file.inline ? 'inline' : 'attachment')
        response.end(file.data)
      } catch (error) {
        if (error instanceof MediaError) throw new HttpError(error.status, error.message)
        throw error
      }
      return
    }
    if (at === '/api/whatsapp/webhook' && method === 'GET') {
      const verifyToken = process.env.WA_VERIFY_TOKEN?.trim() || ''
      if (!verifyToken) return send(response, 503, { error: 'WhatsApp Cloud API no está configurada.' })
      const challenge = verifyWebhook({ verifyToken }, url.searchParams)
      if (!challenge) return send(response, 403, { error: 'Verificación rechazada.' })
      response.statusCode = 200
      response.setHeader('Content-Type', 'text/plain; charset=utf-8')
      response.setHeader('Cache-Control', 'no-store')
      response.end(challenge)
      return
    }
    if (at === '/api/whatsapp/webhook' && method === 'POST') {
      const config = loadWaConfig()
      if (!config) return send(response, 503, { error: 'WhatsApp Cloud API no está configurada.' })
      const raw = await readBody(request, PUBLIC_LIMIT)
      let payload: unknown
      try {
        payload = JSON.parse(raw)
      } catch {
        payload = undefined
      }
      if (!validSignature(config, raw, request.headers['x-hub-signature-256'])) {
        // Meta a veces firma con una clave que no es la de la app. Solo con el permiso explícito se acepta
        // por red (IP de Meta, que Nginx fija y el cliente no puede falsear) y por el número de la tienda.
        const fromMeta = config.trustMetaNetwork === true && fromMetaNetwork(clientIp(request))
        const trusted = fromMeta && isOwnWebhook(config, payload)
        if (!trusted) {
          if (fromMeta) console.error('[whatsapp] aviso rechazado', webhookReceipt(payload))
          return send(response, 401, { error: 'Firma inválida.' })
        }
        console.error('[whatsapp] aviso aceptado sin firma válida (red de Meta y número de la tienda)')
      }
      if (payload === undefined) throw new HttpError(400, 'La solicitud no es válida.')
      const current = readState()
      const merged = applyWebhook(current, payload as Parameters<typeof applyWebhook>[1])
      if (merged !== current) {
        commit(merged, current)
        void notifyWhatsApp(push, current, merged).catch(() => {
          console.error('[push] no se pudo avisar')
        })
      }
      return send(response, 200, { ok: true })
    }
    if (at === '/api/push/vapid' && method === 'GET') {
      const { user } = requireUser(request)
      if (!allowsAny(user, ['whatsapp', 'whatsapp_enviar'])) throw new HttpError(403, 'No tienes permiso para los avisos de WhatsApp.')
      return send(response, 200, { publicKey: push.publicKey() })
    }
    if (at === '/api/push/subscribe' && method === 'POST') {
      const { user } = requireUser(request)
      if (!allowsAny(user, ['whatsapp', 'whatsapp_enviar'])) throw new HttpError(403, 'No tienes permiso para los avisos de WhatsApp.')
      const device = readDeviceSubscription(await readJsonBody(request, PUBLIC_LIMIT))
      if (!device) throw new HttpError(400, 'Este teléfono no se pudo registrar para avisos.')
      push.subscribe(user.id, device)
      return send(response, 204)
    }
    if (at === '/api/push/unsubscribe' && method === 'POST') {
      const { user } = requireUser(request)
      const body = await readJsonBody<{ endpoint?: string }>(request, PUBLIC_LIMIT)
      const endpoint = typeof body.endpoint === 'string' ? body.endpoint : ''
      if (endpoint) push.unsubscribe(user.id, endpoint)
      return send(response, 204)
    }
    if (at === '/api/whatsapp/image' && method === 'POST') {
      const { user, state: current } = requireUser(request)
      if (!allows(user, 'whatsapp_enviar')) throw new HttpError(403, 'No tienes permiso para enviar mensajes de WhatsApp.')
      const config = loadWaConfig()
      if (!config) throw new HttpError(503, 'WhatsApp Cloud API no está configurada en el servidor.')
      const body = await readJsonBody<{ conversationId?: string; caption?: string; image?: string }>(request, IMAGE_LIMIT)
      let image: ReturnType<typeof readOutboundImage>
      try {
        image = readOutboundImage(typeof body.image === 'string' ? body.image : '')
      } catch (error) {
        throw new HttpError(400, error instanceof Error ? error.message : 'La imagen no se pudo leer.')
      }
      const caption = text(body.caption, 1024)
      const thread = body.conversationId ? current.conversations.find((item) => item.id === body.conversationId) : undefined
      if (!thread) throw new HttpError(400, 'Elige una conversación.')
      if (!withinServiceWindow(thread)) {
        throw new HttpError(400, 'Han pasado más de 24 h desde el último mensaje del cliente. WhatsApp no deja enviar una foto fuera de esa ventana.')
      }
      let delivered: { externalId: string; mediaId: string }
      try {
        delivered = await deliverImage(config, { to: thread.phone, caption, image })
      } catch (error) {
        throw new HttpError(400, error instanceof Error ? error.message : 'No se pudo enviar la imagen.')
      }
      try {
        cacheWaMedia(path.join(dataDir, 'wa-media'), delivered.mediaId, image.data, image.mime)
      } catch (error) {
        console.error('[whatsapp] no se pudo guardar la foto enviada', error)
      }
      const fresh = readState()
      commit(
        appendOutbound(fresh, {
          phone: thread.phone,
          name: thread.name,
          petName: thread.petName,
          body: caption || MEDIA_LABEL.image,
          externalId: delivered.externalId,
          media: { kind: 'image', id: delivered.mediaId, mime: image.mime },
        }),
        fresh,
      )
      return send(response, 200, { state: viewFor(user, readState()) })
    }
    if (at === '/api/whatsapp/send' && method === 'POST') {
      const { user, state: current } = requireUser(request)
      if (!allows(user, 'whatsapp_enviar')) throw new HttpError(403, 'No tienes permiso para enviar mensajes de WhatsApp.')
      const config = loadWaConfig()
      if (!config) throw new HttpError(503, 'WhatsApp Cloud API no está configurada en el servidor.')
      const body = await readJsonBody<{ conversationId?: string; phone?: string; text?: string; template?: boolean }>(request, PUBLIC_LIMIT)
      const textBody = text(body.text, 4000)
      if (!textBody) throw new HttpError(400, 'Escribe el mensaje.')
      const thread =
        (body.conversationId ? current.conversations.find((item) => item.id === body.conversationId) : undefined) ??
        (body.phone ? findThread(current.conversations, body.phone) : undefined)
      const phone = thread?.phone || text(body.phone, 40)
      if (!phone) throw new HttpError(400, 'Elige una conversación.')
      const sent = await notifyWhatsapp(config, current, {
        phone,
        name: thread?.name,
        petName: thread?.petName,
        body: textBody,
        forceTemplate: body.template === true,
        allowTemplate: body.template === true,
      })
      if (!sent.ok) throw new HttpError(400, sent.error)
      return send(response, 200, { mode: sent.mode, state: viewFor(user, readState()) })
    }
    if (at === '/api/fel/status' && method === 'GET') {
      const { state } = requireUser(request)
      return send(response, 200, felStatus(loadFelConfig(), state.settings.fel))
    }
    if (at === '/api/fel/nit' && method === 'POST') {
      const { user } = requireUser(request)
      if (!allows(user, 'caja') && !allows(user, 'citas_cobrar') && !allows(user, 'pedidos_cobrar')) throw new HttpError(403, 'No tienes permiso para consultar un NIT.')
      const config = loadFelConfig()
      if (!config) throw new HttpError(503, 'La factura electrónica todavía no tiene llaves en el servidor.')
      const body = await readJsonBody<{ nit?: string }>(request, 2000)
      const nit = typeof body.nit === 'string' ? body.nit : ''
      if (!nit.trim()) throw new HttpError(400, 'Escribe el NIT.')
      const found = await lookupNit(config, nit)
      if (!found.ok) throw new HttpError(404, found.error)
      return send(response, 200, { name: found.name })
    }
    if (at === '/api/fel/certify' && method === 'POST') {
      const { user, state: current } = requireUser(request)
      if (!allows(user, 'caja') && !allows(user, 'citas_cobrar') && !allows(user, 'pedidos_cobrar') && !allows(user, 'movimientos')) {
        throw new HttpError(403, 'No tienes permiso para emitir una factura.')
      }
      const config = loadFelConfig()
      if (!config) throw new HttpError(503, 'La factura electrónica todavía no tiene llaves en el servidor.')
      const emitter = current.settings.fel
      if (!emitterReady(emitter)) throw new HttpError(400, 'Faltan los datos fiscales del emisor. Complétalos en Usuarios.')
      const body = await readJsonBody<{ saleId?: string; movementId?: string }>(request, 2000)
      if (body.saleId) {
        const sale = (current.sales ?? []).find((item) => item.id === body.saleId)
        if (!sale || sale.status !== 'pagada') throw new HttpError(404, 'Esa venta no está cobrada.')
        if (!sale.invoiced) throw new HttpError(400, 'Esa venta no se marcó con factura.')
        if (sale.fel?.status === 'certificada') return send(response, 200, { fel: sale.fel, state: viewFor(user, current) })
        const stamp = await certifyDocument(config, emitter, saleDocument(sale))
        const saved = commit(stampSale(current, sale.id, stamp), current)
        if (stamp.status !== 'certificada') throw new HttpError(400, stamp.error || 'INFILE no certificó la factura.')
        return send(response, 200, { fel: stamp, state: viewFor(user, saved) })
      }
      const movement = current.movements.find((item) => item.id === body.movementId)
      if (!movement || movement.type !== 'ingreso' || movement.reverses) throw new HttpError(404, 'Ese cobro no existe.')
      if (!movement.invoiced) throw new HttpError(400, 'Ese cobro no se marcó con factura.')
      if (movement.saleId) throw new HttpError(400, 'Ese cobro pertenece a una venta. Certifica la venta.')
      if (movement.fel?.status === 'certificada') return send(response, 200, { fel: movement.fel, state: viewFor(user, current) })
      const appointment = movement.folio ? current.appointments.find((item) => item.folio === movement.folio) : undefined
      const stamp = await certifyDocument(config, emitter, movementDocument(movement, appointment))
      const saved = commit(stampMovement(current, movement.id, stamp), current)
      if (stamp.status !== 'certificada') throw new HttpError(400, stamp.error || 'INFILE no certificó la factura.')
      return send(response, 200, { fel: stamp, state: viewFor(user, saved) })
    }
    if (at === '/api/fel/anular' && method === 'POST') {
      const { user, state: current } = requireUser(request)
      if (!allows(user, 'anular')) throw new HttpError(403, 'No tienes permiso para anular.')
      const body = await readJsonBody<{ saleId?: string; reason?: string }>(request, 2000)
      const sale = (current.sales ?? []).find((item) => item.id === body.saleId)
      if (!sale) throw new HttpError(404, 'Esa venta no existe.')
      const reason = typeof body.reason === 'string' ? body.reason.trim() : ''
      if (sale.fel?.status === 'certificada') {
        const config = loadFelConfig()
        if (!config) throw new HttpError(503, 'La factura electrónica todavía no tiene llaves en el servidor.')
        const emitter = current.settings.fel
        if (!emitterReady(emitter) || !sale.fel.uuid) throw new HttpError(400, 'No se puede anular la factura electrónica: faltan datos del emisor.')
        const cancelled = await cancelDocument(config, {
          uuid: sale.fel.uuid,
          nit: emitter.nit,
          receptor: sale.nit ?? 'CF',
          issuedAt: sale.at,
          reason,
          identifier: `anula-${sale.id}`,
        })
        if (!cancelled.ok) throw new HttpError(400, cancelled.error)
      }
      const result = voidSale(current, sale.id, reason)
      if (!result.ok) throw new HttpError(400, result.error)
      const next = { ...current, ...result.patch }
      const stamped = sale.fel?.status === 'certificada' ? stampSale(next, sale.id, { ...sale.fel, status: 'anulada', cancelledAt: new Date().toISOString() }) : next
      const saved = commit(stamped, current)
      return send(response, 200, { state: viewFor(user, saved) })
    }
    send(response, 404, { error: 'No existe.' })
  }

  return async function handle(request: IncomingMessage, response: ServerResponse, next?: () => void) {
    if (!request.url?.startsWith('/api/')) {
      if (next) next()
      else send(response, 404)
      return
    }
    try {
      await route(request, response)
    } catch (error) {
      if (response.headersSent) return
      if (error instanceof HttpError) send(response, error.status, { error: error.message })
      else {
        console.error('[pups-api]', error)
        send(response, 500, { error: 'El servidor no pudo guardar. Inténtalo de nuevo.' })
      }
    }
  }
}
