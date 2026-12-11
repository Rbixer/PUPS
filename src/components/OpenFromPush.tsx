import { useEffect } from 'react'
import { useNavigate } from 'react-router-dom'

function openPath(value: string) {
  return value.startsWith('/') && !value.startsWith('//') ? value : ''
}

/** Lleva a Mensajes cuando el aviso se toca, sin recargar: en iPhone una recarga cierra la app. */
export function OpenFromPush() {
  const navigate = useNavigate()

  useEffect(() => {
    const go = (value: string) => {
      const path = openPath(value)
      if (!path) return
      const here = `${window.location.pathname}${window.location.search}`
      if (here !== path) navigate(path)
      window.__pupsOpen = ''
    }
    go(window.__pupsOpen ?? '')
    const onOpen = (event: Event) => go((event as CustomEvent<string>).detail)
    window.addEventListener('pups-open', onOpen)
    return () => window.removeEventListener('pups-open', onOpen)
  }, [navigate])

  return null
}
