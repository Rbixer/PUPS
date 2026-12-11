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
  const url = typeof target === 'string' && target.startsWith('/') && !target.startsWith('//') ? target : '/admin/whatsapp'
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    for (const client of windows) {
      if (!client.url.includes('/admin')) continue
      if ('navigate' in client) await client.navigate(url)
      await client.focus()
      return
    }
    await self.clients.openWindow(url)
  })())
})
