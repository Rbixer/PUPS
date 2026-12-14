import { useEffect, useState, type ChangeEvent } from 'react'
import { expiringStock, EXPIRY_WINDOW } from '../alerts'
import { InventoryLoad } from '../components/InventoryLoad'
import { amountOf, Field, Flash, Metrics, Tabs, Tag } from '../components/ui'
import { addDays, count, isoDate, longDate, money, newId } from '../format'
import { shrinkImage } from '../image'
import { round2 } from '../ops'
import { categoryNames, shelfOf } from '../shop'
import { useStore } from '../store'
import type { CatalogItem, StockKind } from '../types'

const KIND_LABEL: Record<StockKind, string> = {
  inicial: 'Existencia inicial',
  compra: 'Compra',
  venta: 'Venta',
  pedido: 'Pedido en línea',
  ajuste: 'Ajuste',
  consumo: 'Consumo',
  anulación: 'Anulación',
}

type Filter = 'todo' | 'bajo' | 'vence' | string

function low(item: CatalogItem) {
  return item.stock <= (item.minStock ?? 0)
}

function expiryTone(item: CatalogItem, today: string): 'bad' | 'warn' | null {
  if (!item.expiresOn || item.stock <= 0) return null
  if (item.expiresOn < today) return 'bad'
  if (item.expiresOn <= addDays(today, EXPIRY_WINDOW)) return 'warn'
  return null
}

export function Inventario() {
  const { state, allows, updateSettings } = useStore()
  const products = shelfOf(state.products)
  const categories = categoryNames(state.settings)
  const [filter, setFilter] = useState<Filter>('todo')
  const [picked, setPicked] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [newCategory, setNewCategory] = useState('')
  const [categoryNotice, setCategoryNotice] = useState('')
  const today = isoDate()
  const expiring = expiringStock(products, today)
  const expiringIds = new Set(expiring.map((item) => item.id))
  const categoryOpen = filter !== 'todo' && filter !== 'bajo' && filter !== 'vence'
  const needle = query.trim().toLowerCase()
  const visible = products.filter((item) => {
    if (filter === 'bajo' && !low(item)) return false
    if (filter === 'vence' && !expiringIds.has(item.id)) return false
    if (categoryOpen && item.category !== filter) return false
    return !needle || `${item.name} ${item.sku ?? ''} ${item.category}`.toLowerCase().includes(needle)
  })
  const current = products.find((item) => item.id === picked) ?? null
  const valueOf = (items: CatalogItem[]) => round2(items.reduce((sum, item) => sum + Math.max(0, item.stock) * (item.cost ?? 0), 0))
  const value = valueOf(products)
  const supplies = valueOf(products.filter((item) => item.kind === 'insumo'))
  const retail = round2(products.filter((item) => item.kind !== 'insumo').reduce((sum, item) => sum + Math.max(0, item.stock) * item.price, 0))
  const lows = products.filter(low)
  const noCost = products.filter((item) => item.cost === undefined).length

  return (
    <section className="stack">
      <header className="page-head">
        <div>
          <p className="eyebrow">Inventario</p>
          <h1>Inventario</h1>
          <p className="lede">Existencias de la tienda y de los insumos de grooming. Cada entrada y salida queda en el kárdex del producto.</p>
        </div>
      </header>
      <Metrics
        items={[
          {
            label: 'Valor al costo',
            value: money(value),
            detail: `Venta ${money(round2(value - supplies))} · servicio ${money(supplies)}${noCost ? ` · ${noCost} sin costo` : ''}`,
          },
          { label: 'Valor a precio de venta', value: money(retail), tone: 'ok' },
          { label: 'Bajo mínimo', value: lows.length, tone: lows.length ? 'bad' : undefined, detail: lows.slice(0, 3).map((item) => item.name).join(', ') || 'Todo en orden' },
          { label: 'Productos', value: products.length, detail: count(products.filter((item) => item.kind === 'insumo').length, 'insumo', 'insumos') },
          {
            label: 'Por vencer',
            value: expiring.length,
            tone: expiring.some((item) => item.expiresOn! < today) ? 'bad' : expiring.length ? 'hot' : undefined,
            detail: expiring.slice(0, 3).map((item) => item.name).join(', ') || `Aviso ${EXPIRY_WINDOW} días antes`,
          },
        ]}
      />
      <div className="biz-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
        <Tabs
          label="Filtro de inventario"
          value={filter}
          onChange={setFilter}
          tabs={[
            { id: 'todo', label: 'Todos' },
            ...categories.map((name) => ({ id: name, label: name, count: products.filter((item) => item.category === name).length })),
            { id: 'vence', label: 'Por vencer', count: expiring.length },
            { id: 'bajo', label: 'Bajo mínimo', count: lows.length },
          ]}
        />
        <input type="search" className="filters-search-input" placeholder="Buscar" value={query} onChange={(event) => setQuery(event.target.value)} aria-label="Buscar en inventario" style={{ padding: '10px 12px', border: '1px solid var(--line)', borderRadius: 10, background: 'var(--surface)', minWidth: 200 }} />
      </div>
      {allows('inventario_crear') ? (
        <form
          className="biz-row"
          style={{ gap: 8, alignItems: 'end' }}
          onSubmit={(event) => {
            event.preventDefault()
            const name = newCategory.trim()
            if (!name) return
            if (categories.some((item) => item.toLowerCase() === name.toLowerCase())) {
              setCategoryNotice(`“${name}” ya está en la lista.`)
              return
            }
            const extras = [...(state.settings.productCategories ?? []), name]
            updateSettings({ productCategories: extras })
            setNewCategory('')
            setCategoryNotice(`Categoría “${name}” agregada.`)
            setFilter(name)
          }}
        >
          <Field label="Agregar categoría">
            <input value={newCategory} onChange={(event) => setNewCategory(event.target.value)} placeholder="Ej. Juguetes" />
          </Field>
          <button type="submit" className="btn btn-ghost btn-sm">
            Agregar
          </button>
          {categoryNotice ? <span className="hint">{categoryNotice}</span> : null}
        </form>
      ) : null}
      {allows('inventario_crear') || allows('ajustar') ? <InventoryLoad /> : null}

      <div className="biz-split wide-left">
        <div className="ledger">
          <div className="table-wrap">
            <table className="biz-table">
              <thead>
                <tr>
                  <th>Producto</th>
                  <th className="num">Existencia</th>
                  <th className="num">Mínimo</th>
                  {allows('ajustar') ? <th className="num">Costo</th> : null}
                  {allows('ajustar') ? <th className="num">Valor</th> : null}
                  <th>Estado</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((item) => (
                  <tr key={item.id} className={current?.id === item.id ? 'is-picked' : ''}>
                    <td>
                      <button type="button" className="linkish" onClick={() => setPicked(item.id)}>
                        {item.name}
                      </button>
                      <small>
                        {item.kind === 'insumo' ? `Uso en servicio · ${item.category}` : `Para venta · ${item.category}`} · {item.unit}
                        {item.sku ? ` · ${item.sku}` : ''}
                        {item.expiresOn ? ` · vence ${longDate(item.expiresOn)}` : ''}
                        {item.kind !== 'insumo' && item.active === false ? ' · no sale en la tienda en línea' : ''}
                      </small>
                    </td>
                    <td className="num">{item.stock}</td>
                    <td className="num">{item.minStock ?? '—'}</td>
                    {allows('ajustar') ? <td className="num">{item.cost !== undefined ? money(item.cost) : '—'}</td> : null}
                    {allows('ajustar') ? <td className="num">{item.cost !== undefined ? money(Math.max(0, item.stock) * item.cost) : '—'}</td> : null}
                    <td>
                      <span style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap' }}>
                        {item.stock <= 0 ? <Tag tone="bad">Agotado</Tag> : low(item) ? <Tag tone="warn">Reponer</Tag> : <Tag tone="ok">Bien</Tag>}
                        {expiryTone(item, today) === 'bad' ? <Tag tone="bad">Vencido</Tag> : null}
                        {expiryTone(item, today) === 'warn' ? <Tag tone="warn">Por vencer</Tag> : null}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {visible.length === 0 ? <p className="empty empty-inset">Sin productos con ese filtro.</p> : null}
        </div>
        <div className="biz-stack">
          {current ? (
            <Kardex
              key={current.id}
              item={current}
              canAdjust={allows('ajustar')}
              canEdit={allows('inventario_crear') || allows('ajustar')}
              categories={categories}
              onSaved={(category) => {
                if (categoryOpen && category !== filter) setFilter(category)
              }}
            />
          ) : (
            <p className="empty">Elige un producto para ver su kárdex y ajustar existencia.</p>
          )}
          {allows('inventario_crear') ? (
            <NewSupply
              category={categoryOpen ? filter : (categories[0] ?? 'Consumible')}
              categories={categories}
              onCreated={(category) => {
                if (categoryOpen) setFilter(category)
              }}
            />
          ) : null}
        </div>
      </div>
    </section>
  )
}

function Kardex({
  item,
  canAdjust,
  canEdit,
  categories,
  onSaved,
}: {
  item: CatalogItem
  canAdjust: boolean
  canEdit: boolean
  categories: string[]
  onSaved: (category: string) => void
}) {
  const { state, adjustStock, saveProduct } = useStore()
  const moves = (state.stockMoves ?? []).filter((move) => move.productId === item.id)
  const [form, setForm] = useState({ kind: 'consumo' as 'consumo' | 'sube' | 'baja', qty: '', note: '' })
  const [limits, setLimits] = useState({
    minStock: String(item.minStock ?? ''),
    cost: item.cost !== undefined ? String(item.cost) : '',
    category: item.category,
    expiresOn: item.expiresOn ?? '',
    sku: item.sku ?? '',
    image: item.image ?? '',
  })
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  async function onPhoto(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    try {
      const image = await shrinkImage(file)
      setLimits((current) => ({ ...current, image }))
      setError('')
      setNotice('Foto lista. Toca Guardar para dejarla en el producto.')
    } catch {
      setNotice('')
      setError('No se pudo leer esa foto. Prueba con otra en formato JPG o PNG.')
    }
  }

  return (
    <div className="ledger">
      <header className="module-bar">
        <h2>{item.name}</h2>
        <span>Hay {item.stock}</span>
      </header>
      {canAdjust ? (
          <form
            className="biz-form"
            onSubmit={(event) => {
              event.preventDefault()
              const qty = amountOf(form.qty)
              if (!Number.isInteger(qty) || qty <= 0) {
                setError('Escribe una cantidad entera mayor a cero.')
                setNotice('')
                return
              }
              const result = adjustStock({ productId: item.id, qty: form.kind === 'baja' ? -qty : qty, kind: form.kind === 'consumo' ? 'consumo' : 'ajuste', note: form.note })
              if (!result.ok) {
                setError(result.error)
                setNotice('')
                return
              }
              setError('')
              setNotice(`Movimiento registrado. Quedan ${result.value.balance}.`)
              setForm({ ...form, qty: '', note: '' })
            }}
          >
            <div className="form-trio">
              <Field label="Movimiento">
                <select value={form.kind} onChange={(event) => setForm({ ...form, kind: event.target.value as 'consumo' | 'sube' | 'baja' })}>
                  <option value="consumo">Consumo de grooming</option>
                  <option value="sube">Ajuste por conteo · sobran</option>
                  <option value="baja">Ajuste por conteo · faltan</option>
                </select>
              </Field>
              <Field label={form.kind === 'consumo' ? 'Cantidad usada' : form.kind === 'sube' ? 'Cuántas sobran' : 'Cuántas faltan'}>
                <input className="num" inputMode="numeric" value={form.qty} onChange={(event) => setForm({ ...form, qty: event.target.value })} required />
              </Field>
              <Field label="Motivo">
                <input value={form.note} onChange={(event) => setForm({ ...form, note: event.target.value })} required />
              </Field>
            </div>
            <button type="submit" className="btn btn-ghost btn-sm" style={{ justifySelf: 'start' }}>
              Registrar movimiento
            </button>
          </form>
      ) : null}
          {canEdit ? (
          <form
            className="biz-form"
            style={{ borderTop: '1px solid var(--line)' }}
            onSubmit={(event) => {
              event.preventDefault()
              const result = saveProduct({
                ...item,
                category: limits.category,
                expiresOn: limits.expiresOn,
                sku: limits.sku.trim(),
                image: limits.image,
                minStock: limits.minStock.trim() ? amountOf(limits.minStock) : undefined,
                ...(canAdjust ? { cost: limits.cost.trim() ? amountOf(limits.cost) : undefined } : {}),
              })
              setError(result ?? '')
              setNotice(result ? '' : 'Datos del producto guardados.')
              if (!result) onSaved(limits.category)
            }}
          >
            <div className="biz-row">
              <Field label="Categoría">
                <select value={limits.category} onChange={(event) => setLimits({ ...limits, category: event.target.value })}>
                  {categories.map((name) => (
                    <option key={name}>{name}</option>
                  ))}
                </select>
              </Field>
              <Field label="Vence">
                <input type="date" value={limits.expiresOn} onChange={(event) => setLimits({ ...limits, expiresOn: event.target.value })} />
              </Field>
              <Field label="Existencia mínima">
                <input className="num" inputMode="numeric" value={limits.minStock} onChange={(event) => setLimits({ ...limits, minStock: event.target.value })} />
              </Field>
              {canAdjust ? (
                <Field label="Costo unitario (Q)">
                  <input className="num" inputMode="decimal" value={limits.cost} onChange={(event) => setLimits({ ...limits, cost: event.target.value })} />
                </Field>
              ) : null}
              <Field label="Código de barras">
                <input
                  className="num"
                  inputMode="numeric"
                  autoComplete="off"
                  value={limits.sku}
                  onChange={(event) => setLimits({ ...limits, sku: event.target.value })}
                  placeholder="Escanéalo o escríbelo"
                />
              </Field>
            </div>
            <div className="biz-row product-photo-row">
              {limits.image ? <img className="product-photo-preview" src={limits.image} alt={`Foto de ${item.name}`} /> : <span className="product-photo-empty">Sin foto</span>}
              <div className="product-photo-actions">
                <label className="btn btn-ghost btn-sm">
                  {limits.image ? 'Cambiar foto' : 'Subir foto'}
                  <input type="file" accept="image/*" hidden onChange={(event) => void onPhoto(event)} />
                </label>
                <label className="btn btn-ghost btn-sm">
                  Tomar foto
                  <input type="file" accept="image/*" capture="environment" hidden onChange={(event) => void onPhoto(event)} />
                </label>
              </div>
              <button type="submit" className="btn btn-primary btn-sm">
                Guardar
              </button>
            </div>
          </form>
          ) : null}
          {canAdjust || canEdit ? (
          <div style={{ padding: '0 18px' }}>
            <Flash error={error} notice={notice} />
          </div>
          ) : null}
      <header className="module-bar">
        <h2>Kárdex</h2>
        <span>{moves.length} movimientos</span>
      </header>
      {moves.length === 0 ? (
        <p className="empty empty-inset">Sin movimientos registrados desde que se activó el inventario.</p>
      ) : (
        <div className="table-wrap">
          <table className="biz-table">
            <thead>
              <tr>
                <th>Fecha</th>
                <th>Movimiento</th>
                <th className="num">Cant.</th>
                <th className="num">Saldo</th>
              </tr>
            </thead>
            <tbody>
              {moves.slice(0, 40).map((move) => (
                <tr key={move.id}>
                  <td>{longDate(move.date)}</td>
                  <td>
                    {KIND_LABEL[move.kind]}
                    <small>
                      {move.reference} · {move.note}
                    </small>
                  </td>
                  <td className={`num ${move.qty > 0 ? 'ok-text' : 'hot-text'}`}>{move.qty > 0 ? `+${move.qty}` : move.qty}</td>
                  <td className="num">{move.balance}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

function NewSupply({ category, categories, onCreated }: { category: string; categories: string[]; onCreated: (category: string) => void }) {
  const { saveProduct } = useStore()
  const [form, setForm] = useState({ name: '', unit: '', stock: '', minStock: '', cost: '', category, expiresOn: '' })
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  useEffect(() => {
    setForm((current) => (current.category === category ? current : { ...current, category }))
  }, [category])
  return (
    <form
      className="ledger biz-form"
      onSubmit={(event) => {
        event.preventDefault()
        const savedCategory = form.category
        const result = saveProduct({
          id: newId(),
          name: form.name,
          detail: '',
          category: savedCategory,
          price: 0,
          unit: form.unit,
          stock: amountOf(form.stock) || 0,
          image: '',
          kind: 'insumo',
          active: false,
          expiresOn: form.expiresOn,
          minStock: form.minStock.trim() ? amountOf(form.minStock) : undefined,
          cost: form.cost.trim() ? amountOf(form.cost) : undefined,
        })
        if (result) {
          setError(result)
          setNotice('')
          return
        }
        setError('')
        setNotice(`${form.name.trim()} quedó en ${savedCategory}.`)
        setForm({ name: '', unit: '', stock: '', minStock: '', cost: '', category: savedCategory, expiresOn: '' })
        onCreated(savedCategory)
      }}
    >
      <h2>Nuevo insumo de grooming</h2>
      <p className="hint" style={{ margin: 0 }}>
        Se guarda en {form.category} y no sale en la tienda. El aviso de vencimiento aparece {EXPIRY_WINDOW} días antes.
      </p>
      <div className="form-pair">
        <Field label="Nombre">
          <input value={form.name} onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))} required />
        </Field>
        <Field label="Categoría">
          <select value={form.category} onChange={(event) => setForm((current) => ({ ...current, category: event.target.value }))}>
            {categories.map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
        </Field>
      </div>
      <div className="form-pair">
        <Field label="Unidad">
          <input value={form.unit} onChange={(event) => setForm((current) => ({ ...current, unit: event.target.value }))} placeholder="galón, pieza…" />
        </Field>
        <Field label="Vence">
          <input type="date" value={form.expiresOn} onChange={(event) => setForm((current) => ({ ...current, expiresOn: event.target.value }))} />
        </Field>
      </div>
      <div className="form-trio">
        <Field label="Existencia">
          <input className="num" inputMode="numeric" value={form.stock} onChange={(event) => setForm((current) => ({ ...current, stock: event.target.value }))} />
        </Field>
        <Field label="Mínimo">
          <input className="num" inputMode="numeric" value={form.minStock} onChange={(event) => setForm((current) => ({ ...current, minStock: event.target.value }))} />
        </Field>
        <Field label="Costo (Q)">
          <input className="num" inputMode="decimal" value={form.cost} onChange={(event) => setForm((current) => ({ ...current, cost: event.target.value }))} />
        </Field>
      </div>
      <Flash error={error} notice={notice} />
      <button type="submit" className="btn btn-primary">
        Agregar insumo
      </button>
    </form>
  )
}
