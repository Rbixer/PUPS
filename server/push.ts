import { createECDH, createPrivateKey, randomBytes, sign } from 'node:crypto'
import fs from 'node:fs'
import https from 'node:https'
import path from 'node:path'
import { encrypt } from 'http_ece'
import { allowsAny } from '../src/access'
import type { AppState } from '../src/types'

const SUBJECT = 'mailto:panel@pups.gt'
const MAX_PER_USER = 8
const KEY = /^[A-Za-z0-9_-]{16,200}$/

const PUSH_HOSTS = new Set([
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com',
  'web.push.apple.com',
  'notify.windows.com',
])

export type DeviceSubscription = {
  endpoint: string
  keys: { p256dh: string; auth: string }
}

type SavedSubscription = DeviceSubscription & { userId: string; at: string }

type PushFile = {
  publicKey: string
  privateKey: string
  subscriptions: SavedSubscription[]
}

export type PushNotice = { title: string; body: string; url: string }

export type PushSender = (subscription: DeviceSubscription, payload: string, vapid: { subject: string; publicKey: string; privateKey: string }) => Promise<'ok' | 'gone'>

/** El aviso no lleva el texto del cliente: en la pantalla de bloqueo solo dice que llegó un mensaje. */
export function inboundNotice(before: AppState, after: AppState) {
  const seen = new Set<string>()
  for (const thread of before.conversations ?? []) {
    for (const message of thread.messages) {
      if (message.direction === 'in' && message.id) seen.add(message.id)
    }
  }
  let count = 0
  let name = ''
  for (const thread of after.conversations ?? []) {
    for (const message of thread.messages) {
      if (message.direction !== 'in' || !message.id || seen.has(message.id)) continue
      count += 1
      if (!name) name = displayName(thread.name)
    }
  }
  if (count < 1) return null
  const body = count === 1 ? (name ? `Mensaje de ${name}` : 'Mensaje nuevo de WhatsApp') : `${count} mensajes nuevos de WhatsApp`
  return { count, body }
}

function displayName(value: string) {
  const clean = value.trim().replace(/\s+/g, ' ').slice(0, 40)
  const digits = clean.replace(/\D/g, '')
  if (!clean || digits.length >= 8) return ''
  return clean
}

export function pushEndpointAllowed(endpoint: string) {
  try {
    const url = new URL(endpoint)
    if (url.protocol !== 'https:' || url.username || url.password) return false
    const host = url.hostname.toLowerCase()
    return PUSH_HOSTS.has(host) || host.endsWith('.notify.windows.com') || host.endsWith('.push.apple.com')
  } catch {
    return false
  }
}

export function readDeviceSubscription(body: unknown): DeviceSubscription | null {
  if (!body || typeof body !== 'object') return null
  const record = body as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } }
  const endpoint = typeof record.endpoint === 'string' ? record.endpoint.trim() : ''
  const p256dh = typeof record.keys?.p256dh === 'string' ? record.keys.p256dh.trim() : ''
  const auth = typeof record.keys?.auth === 'string' ? record.keys.auth.trim() : ''
  if (!pushEndpointAllowed(endpoint) || !KEY.test(p256dh) || !KEY.test(auth)) return null
  return { endpoint, keys: { p256dh, auth } }
}

function pad(value: Buffer, size: number) {
  if (value.length >= size) return value
  return Buffer.concat([Buffer.alloc(size - value.length), value])
}

export function generateVapidKeys() {
  const curve = createECDH('prime256v1')
  curve.generateKeys()
  return {
    publicKey: pad(curve.getPublicKey(), 65).toString('base64url'),
    privateKey: pad(curve.getPrivateKey(), 32).toString('base64url'),
  }
}

export function vapidAuthorization(audience: string, vapid: { subject: string; publicKey: string; privateKey: string }) {
  const header = Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })).toString('base64url')
  const payload = Buffer.from(JSON.stringify({
    aud: audience,
    exp: Math.floor(Date.now() / 1000) + 12 * 60 * 60,
    sub: vapid.subject,
  })).toString('base64url')
  const raw = Buffer.from(vapid.publicKey, 'base64url')
  const key = createPrivateKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      d: vapid.privateKey,
      x: raw.subarray(1, 33).toString('base64url'),
      y: raw.subarray(33).toString('base64url'),
    },
    format: 'jwk',
  })
  const signature = sign('sha256', Buffer.from(`${header}.${payload}`), { key, dsaEncoding: 'ieee-p1363' })
  return `vapid t=${header}.${payload}.${signature.toString('base64url')}, k=${vapid.publicKey}`
}

export function encryptPayload(userPublicKey: string, userAuth: string, payload: string) {
  const local = createECDH('prime256v1')
  local.generateKeys()
  return encrypt(Buffer.from(payload), {
    version: 'aes128gcm',
    dh: userPublicKey,
    privateKey: local,
    salt: randomBytes(16).toString('base64url'),
    authSecret: userAuth,
  })
}

function postPush(endpoint: string, headers: Record<string, string>, body: Buffer) {
  const url = new URL(endpoint)
  return new Promise<number>((resolve, reject) => {
    const request = https.request({
      method: 'POST',
      protocol: url.protocol,
      hostname: url.hostname,
      port: url.port || 443,
      path: `${url.pathname}${url.search}`,
      headers: { ...headers, 'Content-Length': body.length },
      timeout: 10_000,
    }, (response) => {
      response.resume()
      response.on('end', () => resolve(response.statusCode ?? 0))
    })
    request.on('error', reject)
    request.on('timeout', () => request.destroy(new Error('tiempo')))
    request.end(body)
  })
}

async function webPushSend(subscription: DeviceSubscription, payload: string, vapid: { subject: string; publicKey: string; privateKey: string }): Promise<'ok' | 'gone'> {
  if (!pushEndpointAllowed(subscription.endpoint)) throw Object.assign(new Error('destino'), { statusCode: 0 })
  const audience = new URL(subscription.endpoint).origin
  const body = encryptPayload(subscription.keys.p256dh, subscription.keys.auth, payload)
  const status = await postPush(subscription.endpoint, {
    TTL: String(12 * 60 * 60),
    Urgency: 'high',
    'Content-Type': 'application/octet-stream',
    'Content-Encoding': 'aes128gcm',
    Authorization: vapidAuthorization(audience, vapid),
  }, body)
  if (status >= 200 && status < 300) return 'ok'
  if (status === 404 || status === 410) return 'gone'
  throw Object.assign(new Error('push'), { statusCode: status })
}

function writeFile(file: string, data: PushFile) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(temp, JSON.stringify(data), { mode: 0o600 })
  fs.renameSync(temp, file)
  fs.chmodSync(file, 0o600)
}

export function createPushStore(file: string, send: PushSender = webPushSend) {
  function load(): PushFile {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as PushFile
      if (parsed?.publicKey && parsed?.privateKey && Array.isArray(parsed.subscriptions)) return parsed
    } catch {
      /* El archivo se crea con el primer aviso. */
    }
    const keys = generateVapidKeys()
    const fresh: PushFile = { publicKey: keys.publicKey, privateKey: keys.privateKey, subscriptions: [] }
    writeFile(file, fresh)
    return fresh
  }

  function publicKey() {
    return load().publicKey
  }

  function subscribe(userId: string, device: DeviceSubscription) {
    const current = load()
    const next: SavedSubscription = { ...device, userId, at: new Date().toISOString() }
    const mine = [next, ...current.subscriptions.filter((item) => item.endpoint !== device.endpoint && item.userId === userId)]
    const kept = mine.slice(0, MAX_PER_USER)
    const others = current.subscriptions.filter((item) => item.endpoint !== device.endpoint && item.userId !== userId)
    writeFile(file, { ...current, subscriptions: [...kept, ...others] })
  }

  function unsubscribe(userId: string, endpoint: string) {
    const current = load()
    writeFile(file, {
      ...current,
      subscriptions: current.subscriptions.filter((item) => item.userId !== userId || item.endpoint !== endpoint),
    })
  }

  async function notify(userIds: Iterable<string>, notice: PushNotice) {
    const wanted = new Set(userIds)
    const current = load()
    const targets = current.subscriptions.filter((item) => wanted.has(item.userId))
    if (targets.length === 0) return
    const vapid = { subject: SUBJECT, publicKey: current.publicKey, privateKey: current.privateKey }
    const payload = JSON.stringify({ title: notice.title, body: notice.body.slice(0, 80), url: notice.url })
    const gone = new Set<string>()
    await Promise.all(targets.map(async (item) => {
      try {
        const result = await send(item, payload, vapid)
        if (result === 'gone') gone.add(item.endpoint)
      } catch (error) {
        const status = typeof error === 'object' && error && 'statusCode' in error ? Number(error.statusCode) : 0
        console.error('[push] no se pudo avisar', status || 'red')
      }
    }))
    if (gone.size === 0) return
    const latest = load()
    writeFile(file, { ...latest, subscriptions: latest.subscriptions.filter((item) => !gone.has(item.endpoint)) })
  }

  return { publicKey, subscribe, unsubscribe, notify }
}

export async function notifyWhatsApp(store: ReturnType<typeof createPushStore>, before: AppState, after: AppState) {
  const notice = inboundNotice(before, after)
  if (!notice) return
  const ids = (after.users ?? []).filter((user) => allowsAny(user, ['whatsapp', 'whatsapp_enviar'])).map((user) => user.id)
  await store.notify(ids, { title: 'WhatsApp', body: notice.body, url: '/admin/whatsapp' })
}
