import { describe, expect, it } from 'vitest'
import * as ops from '../src/ops'
import { createSeed } from '../src/seed'
import { shelfOf } from '../src/shop'
import type { AppState, CatalogItem } from '../src/types'

function withProducts(items: CatalogItem[]): AppState {
  return { ...createSeed(), products: items }
}

const base: CatalogItem = { id: 'p-1', name: 'Arnés rojo', detail: '', category: 'Accesorios', price: 65, unit: 'pieza', stock: 3, image: '', active: false }

describe('inventario: foto y código de barras', () => {
  it('un producto fuera de la portada se puede editar sin foto', () => {
    const state = withProducts([base])
    const saved = ops.saveProduct(state, { ...base, minStock: 2, sku: '7501234567890' })
    expect(saved.ok).toBe(true)
    if (saved.ok) expect(shelfOf(saved.patch.products).find((item) => item.id === 'p-1')?.sku).toBe('7501234567890')
  })

  it('para salir en la portada sí hace falta la foto', () => {
    const state = withProducts([base])
    const saved = ops.saveProduct(state, { ...base, active: true })
    expect(saved.ok).toBe(false)
  })

  it('guarda la foto nueva en el producto', () => {
    const state = withProducts([base])
    const saved = ops.saveProduct(state, { ...base, active: true, image: 'data:image/jpeg;base64,AAAA' })
    expect(saved.ok).toBe(true)
    if (saved.ok) expect(saved.value.image).toBe('data:image/jpeg;base64,AAAA')
  })

  it('no deja repetir el código de barras de otro producto', () => {
    const other: CatalogItem = { ...base, id: 'p-2', name: 'Correa', sku: '123' }
    const state = withProducts([base, other])
    const repeated = ops.saveProduct(state, { ...base, sku: ' 123 ' })
    expect(repeated.ok).toBe(false)
    const same = ops.saveProduct(state, { ...other, minStock: 1 })
    expect(same.ok).toBe(true)
  })
})
