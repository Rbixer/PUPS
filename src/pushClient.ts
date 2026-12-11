const TOKEN = 'pups-token'

export type PushStatus = 'unsupported' | 'install' | 'pending' | 'off' | 'denied' | 'on'

function sessionToken() {
  for (const store of [sessionStorage, localStorage]) {
    try {
      const raw = store.getItem(TOKEN)
      if (!raw) continue
      const parsed = JSON.parse(raw) as { token?: string }
      if (parsed.token) return parsed.token
    } catch {
      /* La sesión guardada no se puede leer. */
    }
  }
  return ''
}

function decodeKey(value: string) {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4 || 4)) % 4)
  const raw = atob(padded)
  const bytes = new Uint8Array(raw.length)
  for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index)
  return bytes
}

function needsInstall() {
  const ios = /iPad|iPhone|iPod/i.test(navigator.userAgent)
  const standalone = window.matchMedia('(display-mode: standalone)').matches || ('standalone' in navigator && Boolean((navigator as Navigator & { standalone?: boolean }).standalone))
  return ios && !standalone
}

function supported() {
  return 'Notification' in window && 'serviceWorker' in navigator && 'PushManager' in window
}

async function registration() {
  return Promise.race([
    navigator.serviceWorker.ready,
    new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 4000)),
  ])
}

/** Pide permiso si hace falta y registra este teléfono para avisos de WhatsApp. Sin permiso no pregunta. */
export async function enableWhatsAppPush(ask: boolean): Promise<PushStatus> {
  if (!supported()) return 'unsupported'
  if (needsInstall()) return 'install'
  if (!sessionToken()) return 'off'
  let permission = Notification.permission
  if (permission === 'default') {
    if (!ask) return 'off'
    permission = await Notification.requestPermission()
  }
  if (permission !== 'granted') return permission === 'denied' ? 'denied' : 'off'
  const ready = await registration()
  if (!ready) return 'pending'
  const keyResponse = await fetch('/api/push/vapid', { headers: { authorization: `Bearer ${sessionToken()}` }, cache: 'no-store' })
  if (!keyResponse.ok) return 'off'
  const { publicKey } = await keyResponse.json() as { publicKey?: string }
  if (!publicKey) return 'off'
  const current = await ready.pushManager.getSubscription()
  const subscription = current ?? await ready.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: decodeKey(publicKey),
  })
  const saved = await fetch('/api/push/subscribe', {
    method: 'POST',
    headers: { authorization: `Bearer ${sessionToken()}`, 'content-type': 'application/json' },
    cache: 'no-store',
    body: JSON.stringify(subscription),
  })
  return saved.ok ? 'on' : 'off'
}

/** Deja de avisar en este teléfono. */
export async function disableWhatsAppPush() {
  if (!('serviceWorker' in navigator)) return
  const ready = await registration()
  const subscription = await ready?.pushManager.getSubscription()
  const token = sessionToken()
  if (subscription && token) {
    await fetch('/api/push/unsubscribe', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      cache: 'no-store',
      body: JSON.stringify({ endpoint: subscription.endpoint }),
    })
    await subscription.unsubscribe()
  }
}
