self.addEventListener('push', (event) => {
  let body = 'Mensaje nuevo de WhatsApp'
  let url = '/admin/whatsapp'
  try {
    const data = event.data ? event.data.json() : null
    if (data && typeof data.body === 'string' && data.body.trim()) body = data.body.trim().slice(0, 80)
    if (data && typeof data.url === 'string' && data.url.startsWith('/') && !data.url.startsWith('//')) url = data.url
  } catch {
    /* Un aviso sin datos igual abre el chat. */
  }
  event.waitUntil(self.registration.showNotification('WhatsApp', {
    body,
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    tag: 'whatsapp',
    renotify: true,
    data: { url },
  }))
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const target = event.notification.data && event.notification.data.url
  const path = typeof target === 'string' && target.startsWith('/') && !target.startsWith('//') ? target : '/admin/whatsapp'
  const absolute = new URL(path, self.location.origin).href
  const ios = /iPhone|iPad|iPod/i.test(self.navigator.userAgent || '')

  const sameOrigin = (list) => list.filter((client) => {
    try {
      return new URL(client.url).origin === self.location.origin
    } catch {
      return false
    }
  })

  const tell = async (client) => {
    const send = () => {
      try {
        client.postMessage({ type: 'pups-open', url: path })
      } catch {
        /* La ventana se cerró antes de recibir la ruta. */
      }
    }
    send()
    try {
      await client.focus()
    } catch {
      /* En iPhone enfocar puede fallar; no hay que abrir otra ventana. */
    }
    // La página a veces todavía está arrancando y se pierde el primer aviso.
    await new Promise((resolve) => setTimeout(resolve, 400))
    send()
    await new Promise((resolve) => setTimeout(resolve, 800))
    send()
  }

  event.waitUntil((async () => {
    let windows = sameOrigin(await self.clients.matchAll({ type: 'window', includeUncontrolled: true }))
    // iOS ya está abriendo la app. navigate() y openWindow() la cierran al segundo.
    if (!windows.length) {
      for (let attempt = 0; attempt < 12 && !windows.length; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 150))
        windows = sameOrigin(await self.clients.matchAll({ type: 'window', includeUncontrolled: true }))
      }
    }
    const open = windows.find((client) => client.url.includes('/admin')) || windows[0]
    if (open) return tell(open)
    if (!ios) await self.clients.openWindow(absolute)
  })())
})
