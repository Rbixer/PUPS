import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createSeed } from '../src/seed'
import { applyWebhook } from '../server/whatsapp'
import { createECDH } from 'node:crypto'
import { createPushStore, encryptPayload, generateVapidKeys, inboundNotice, notifyWhatsApp, pushEndpointAllowed, readDeviceSubscription, vapidAuthorization, type DeviceSubscription, type PushSender } from '../server/push'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function tempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pups-push-'))
  dirs.push(dir)
  return dir
}

function device(endpoint: string): DeviceSubscription {
  return { endpoint, keys: { p256dh: 'A'.repeat(32), auth: 'B'.repeat(24) } }
}

const inbound = {
  entry: [
    {
      changes: [
        {
          value: {
            contacts: [{ wa_id: '50255559999', profile: { name: 'Carla' } }],
            messages: [{ id: 'wamid.in1', from: '50255559999', timestamp: '1710000000', type: 'text', text: { body: 'Hola, quiero una cita' } }],
          },
        },
      ],
    },
  ],
}

describe('avisos push de WhatsApp', () => {
  it('avisa que llegó un mensaje y no copia el texto', () => {
    const seed = createSeed()
    const next = applyWebhook(seed, inbound)
    const notice = inboundNotice(seed, next)
    expect(notice?.body).toBe('Mensaje de Carla')
    expect(notice?.body).not.toContain('Hola')
    expect(inboundNotice(next, next)).toBeNull()
  })

  it('si el nombre parece un teléfono, el aviso no lo muestra', () => {
    const seed = createSeed()
    const next = applyWebhook(seed, {
      entry: [{ changes: [{ value: { contacts: [{ profile: { name: '50255550000' } }], messages: [{ id: 'wamid.in2', from: '50255550000', timestamp: '1710000000', type: 'text', text: { body: 'secreto' } }] } }] }],
    })
    expect(inboundNotice(seed, next)?.body).toBe('Mensaje nuevo de WhatsApp')
    expect(inboundNotice(seed, next)?.body).not.toContain('secreto')
  })

  it('prepara la clave y el cifrado sin salir a internet', () => {
    const keys = generateVapidKeys()
    expect(Buffer.from(keys.publicKey, 'base64url')).toHaveLength(65)
    expect(Buffer.from(keys.privateKey, 'base64url')).toHaveLength(32)
    const header = vapidAuthorization('https://fcm.googleapis.com', { subject: 'mailto:panel@pups.gt', ...keys })
    expect(header).toMatch(/^vapid t=[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+, k=/)
    const browser = createECDH('prime256v1')
    browser.generateKeys()
    const body = encryptPayload(browser.getPublicKey().toString('base64url'), 'C'.repeat(22), '{"title":"WhatsApp"}')
    expect(body.length).toBeGreaterThan(80)
  })

  it('solo acepta servidores de push conocidos', () => {
    expect(pushEndpointAllowed('https://fcm.googleapis.com/fcm/send/abc')).toBe(true)
    expect(pushEndpointAllowed('https://web.push.apple.com/Q')).toBe(true)
    expect(pushEndpointAllowed('http://127.0.0.1/push')).toBe(false)
    expect(pushEndpointAllowed('https://evil.example/push')).toBe(false)
    expect(readDeviceSubscription({ endpoint: 'http://127.0.0.1/push', keys: { p256dh: 'A'.repeat(32), auth: 'B'.repeat(24) } })).toBeNull()
  })

  it('avisa a quien puede ver WhatsApp y olvida un teléfono dado de baja', async () => {
    const seed = createSeed()
    const admin = seed.users.find((user) => user.role === 'Administrador')!
    const worker = { ...admin, id: 'u-piso', username: 'piso', name: 'Piso', role: 'Trabajador' as const, permissions: ['citas' as const], permissionsVersion: 4 }
    const withWorker = { ...seed, users: [...seed.users, worker] }
    const sent: { endpoint: string; payload: string }[] = []
    const send: PushSender = async (subscription, payload) => {
      sent.push({ endpoint: subscription.endpoint, payload })
      return subscription.endpoint.includes('/gone') ? 'gone' : 'ok'
    }
    const dir = tempDir()
    const file = path.join(dir, 'push.json')
    const store = createPushStore(file, send)
    store.subscribe(admin.id, device('https://fcm.googleapis.com/fcm/send/ok'))
    store.subscribe(worker.id, device('https://fcm.googleapis.com/fcm/send/worker'))
    store.subscribe(admin.id, device('https://updates.push.services.mozilla.com/wpush/v2/gone'))
    const next = applyWebhook(withWorker, inbound)
    await notifyWhatsApp(store, withWorker, next)
    expect(sent.map((item) => item.endpoint).sort()).toEqual([
      'https://fcm.googleapis.com/fcm/send/ok',
      'https://updates.push.services.mozilla.com/wpush/v2/gone',
    ])
    expect(sent.every((item) => item.payload.includes('Mensaje de Carla') && !item.payload.includes('Hola'))).toBe(true)
    const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as { subscriptions: { endpoint: string }[]; privateKey: string }
    expect(saved.subscriptions.map((item) => item.endpoint)).toEqual([
      'https://fcm.googleapis.com/fcm/send/ok',
      'https://fcm.googleapis.com/fcm/send/worker',
    ])
    expect(saved.privateKey.length).toBeGreaterThan(20)
    store.unsubscribe(admin.id, 'https://fcm.googleapis.com/fcm/send/ok')
    const after = JSON.parse(fs.readFileSync(file, 'utf8')) as { subscriptions: { endpoint: string }[] }
    expect(after.subscriptions.map((item) => item.endpoint)).toEqual(['https://fcm.googleapis.com/fcm/send/worker'])
  })
})
