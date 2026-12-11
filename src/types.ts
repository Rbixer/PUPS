export type Role = 'Administrador' | 'Recepción' | 'Trabajador'

export type Permission =
  | 'citas'
  | 'fichas'
  | 'whatsapp'
  | 'caja'
  | 'corte'
  | 'movimientos'
  | 'costos'
  | 'anular'
  | 'estadisticas'
  | 'reportes'
  | 'equipo'
  | 'compras'
  | 'inventario'
  | 'ajustar'
  | 'planilla'
  | 'contabilidad'
  | 'tareas'
  // Versión 3: cada módulo del lanzador y sus acciones sensibles tienen permiso propio.
  | 'citas_cobrar'
  | 'citas_cancelar'
  | 'fichas_fotos'
  | 'fichas_publicar'
  | 'clientes'
  | 'whatsapp_enviar'
  | 'whatsapp_linea'
  | 'tareas_borrar'
  | 'pedidos_cobrar'
  | 'tienda'
  | 'tienda_precios'
  | 'tienda_visibilidad'
  | 'constancias'
  | 'empleados'
  | 'empleados_credito'
  | 'egresos'
  | 'corte_depositos'
  | 'inventario_crear'
  | 'gastos'
  | 'por_pagar'
  | 'planilla_pagar'
  | 'planilla_anular'
  | 'planilla_salarios'
  | 'conta_diario'
  | 'conta_bancos'
  | 'conta_impuestos'
  | 'conta_regimen'
  | 'control'
  | 'control_editar'
  | 'asistencia_equipo'
  | 'respaldo'
  | 'negocio'

/** Versión del esquema de permisos guardado en el usuario (4 = el rol Trabajador también cancela citas). */
export const PERMISSIONS_VERSION = 4

export type AppointmentStatus = 'pendiente' | 'completada' | 'cancelada'

export type Mark = '' | 'si' | 'no'

export type CheckItem = {
  value: Mark
  note: string
}

export type GroomingPackage = 'premium' | 'estandar' | 'basico' | 'paquete' | 'stripping'

export type GroomingReport = {
  plan: 'grooming' | 'premium'
  /** Opción elegida en Grooming: premium, estándar, básico, paquete o stripping. */
  packageId: GroomingPackage
  /** Se llena al guardar, para que el módulo Constancias la muestre. */
  savedAt?: string
  address: string
  age: string
  weight: string
  castrated: Mark
  ingreso: Record<string, CheckItem>
  egreso: Record<string, CheckItem>
  /** Comportamiento por área: "si" es que tuvo dificultad, "no" que se dejó trabajar. */
  behavior?: Partial<Record<BehaviorArea, CheckItem>>
  recommendations: string
  /** 0 antes, 1 durante, 2 después, 3 segunda de durante. */
  photos: string[]
  /** Token público para que el cliente marque Conforme. */
  ackToken?: string
  /** Cuándo el cliente marcó Conforme (ISO). */
  ackedAt?: string
}

export type BehaviorArea = 'bano' | 'secado' | 'corte' | 'unas'

export type User = {
  id: string
  name: string
  username: string
  /** Solo existe en datos viejos y respaldos: el servidor guarda las claves aparte y nunca las envía. */
  password?: string
  role: Role
  active: boolean
  /** Si falta, el rol aporta los permisos de siempre. */
  permissions?: Permission[]
  /** 2 = permisos granulares guardados desde Usuarios; si falta, se expanden los legacy. */
  permissionsVersion?: number
  /** Código fijo del trabajador. Se imprime en las citas que registra. */
  employeeCode?: string
  lastName?: string
  phone?: string
  email?: string
  salary?: number
  /** Porcentaje de «Otros (comisiones)» sobre los servicios del mes. */
  commissionRate?: number
  /** Bonificación decreto 37-2000. Si falta, Q250. No lleva IGSS. */
  bonus?: number
  /** Bonificación incentivo, además del decreto. Sí lleva IGSS. */
  incentive?: number
  /** Anticipo sobre sueldos que se descuenta cada mes. */
  salaryAdvance?: number
  /** Otros descuentos fijos por gastos del trabajador, además de sus compras en tienda. */
  workerExpense?: number
  hiredAt?: string
  /** Meta mensual en quetzales de ventas de mostrador. */
  salesGoal?: number
  /** Meta mensual de servicios completados. */
  servicesGoal?: number
}

/** Entrada y salida que marca cada trabajador. Las horas se guardan en ISO (UTC). */
export type Attendance = {
  id: string
  userId: string
  date: string
  inAt: string
  outAt?: string
  note?: string
}

export type ControlField =
  | 'servicio'
  | 'hospedaje'
  | 'domicilio'
  | 'bien'
  | 'local'
  | 'telefono'
  | 'internet'
  | 'luz'
  | 'impuesto'
  | 'afp'
  | 'planilla'
  | 'deas'
  | 'extra'
  | 'bonos'
  | 'comision'
  | 'prestamo'
  | 'proveedores'
  | 'gastos'
  | 'basico'
  | 'estandar'
  | 'premium'
  | 'diferencia'
  | 'hospedajeCant'
  | 'domicilioCant'
  | 'ventas'

export type ControlRow = {
  year: number
  month: number
  values: Partial<Record<ControlField, number>>
}

export type Appointment = {
  id: string
  folio: number
  petName: string
  date: string
  time: string
  status: AppointmentStatus
  /** Por qué se canceló. La constancia se conserva para enviarla al cliente. */
  cancelReason?: string
  clientName: string
  phone: string
  sex: string
  breed: string
  service: string
  /** Paquete elegido al agendar. `null` es «sin paquete»; si falta, se usa la constancia. */
  packageId?: GroomingPackage | null
  size: string
  coat: string
  allergies: string
  /** Edad anotada al agendar, por ejemplo «2 años». La constancia la reutiliza. */
  age?: string
  /** Pedido extra del cliente, además del baño. */
  request?: string
  /** Recuperación de manto: adicional al servicio y se cobra aparte. */
  coatRecovery?: boolean
  /** Monto del adicional. El costo de la cita sigue siendo solo el servicio. */
  coatRecoveryAmount?: number
  cost: number
  /** Código visible de la mascota (P-1001…) para no confundir homónimos. */
  petCode?: string
  /** Trabajador que registró la cita. */
  employeeCode?: string
  employeeId?: string
  report?: GroomingReport
  /** Foto de cómo llegó. Si falta, se usa la de la constancia. */
  beforePhoto?: string
  /** Foto de cómo salió. Si falta, se usa la de la constancia. */
  afterPhoto?: string
}

export type Movement = {
  id: string
  type: 'ingreso' | 'egreso'
  date: string
  /** Momento en que se registró. Sirve para que un segundo corte del mismo día no vuelva a contar lo anterior. */
  at?: string
  concept: string
  amount: number
  method: string
  notes: string
  document: string
  folio?: number
  category?: string
  saleId?: string
  purchaseId?: string
  payableId?: string
  payrollId?: string
  fixedId?: string
  /** Mes (AAAA-MM) que cubre un gasto fijo. */
  period?: string
  /** Movimiento que esta devolución revierte. La contabilidad lo refleja con la fecha de la devolución. */
  reverses?: string
  /** Gasto con factura: en el régimen general separa el crédito fiscal. */
  withTax?: boolean
  /** Cobro facturado. Se marca al cobrar; si falta, el cobro cuenta como sin factura. */
  invoiced?: boolean
  /** Rubro del gasto para el estado de resultados. */
  area?: ExpenseArea
}

export type ExpenseArea = 'administrativo' | 'venta' | 'servicio'

/** Categorías de inventario/tienda. Las extras del negocio se guardan en settings.productCategories. */
export type ShopCategoryName = string

export type CatalogItem = {
  id: string
  name: string
  detail: string
  category: ShopCategoryName
  price: number
  unit: string
  stock: number
  image: string
  /** Si es false, no se muestra en la portada. */
  active?: boolean
  /** Costo unitario promedio, se actualiza con cada compra. */
  cost?: number
  minStock?: number
  /** Fecha de vencimiento (AAAA-MM-DD). Vacía si el producto no vence. */
  expiresOn?: string
  /** Los insumos se controlan en inventario y no salen en la tienda. */
  kind?: ProductUse
  sku?: string
}

export type SaleLine = {
  productId?: string
  name: string
  qty: number
  price: number
  cost?: number
  /** Precio de lista cuando quien vendió lo cambió al cobrar; solo existe si el precio se modificó. */
  listPrice?: number
  /** Quién modificó el precio (id y nombre al momento de la venta). */
  priceBy?: string
  priceByName?: string
  /** Trabajador que hizo el grooming, cuando la línea es ese servicio. */
  employeeCode?: string
  employeeId?: string
  employeeName?: string
}

export type SaleStatus = 'pagada' | 'por cobrar' | 'anulada'

export type Sale = {
  id: string
  number: string
  date: string
  at: string
  channel: 'mostrador' | 'tienda'
  clientName: string
  /** NIT del cliente; «CF» es consumidor final. Las ventas anteriores no lo guardaron. */
  nit?: string
  phone: string
  lines: SaleLine[]
  discount: number
  total: number
  method: string
  status: SaleStatus
  document: string
  userId?: string
  invoiced?: boolean
  /** Compra de un trabajador; si se paga con descuento en planilla queda pendiente hasta la planilla. */
  employeeId?: string
}

export type StockKind = 'inicial' | 'compra' | 'venta' | 'pedido' | 'ajuste' | 'consumo' | 'anulación'

export type StockMove = {
  id: string
  date: string
  at: string
  productId: string
  qty: number
  kind: StockKind
  reference: string
  note: string
  balance: number
  unitCost?: number
  /** Costo promedio del producto antes de este movimiento; valora la existencia de apertura. */
  costBefore?: number
}

export type Supplier = {
  id: string
  name: string
  nit: string
  phone: string
  email: string
  contact: string
  notes: string
}

export type PurchaseLine = {
  productId?: string
  description: string
  qty: number
  cost: number
  /** Para venta o para uso en servicio. En un pedido se confirma cuando llega la mercadería. */
  use?: ProductUse
}

export type ProductUse = 'venta' | 'insumo'

export type Purchase = {
  id: string
  number: string
  date: string
  supplierId?: string
  supplierName: string
  invoice: string
  /** Factura con IVA: genera crédito fiscal en el régimen general. */
  withTax: boolean
  lines: PurchaseLine[]
  total: number
  terms: 'contado' | 'credito'
  method?: string
  dueDate?: string
  payableId?: string
  document?: string
  notes: string
  /** Pedido al proveedor. `borrador` se puede corregir; `pedida` espera la mercadería; `recibida` ya entró al inventario. Las compras con factura no llevan etapa. */
  stage?: 'borrador' | 'pedida' | 'recibida'
  /** Día en que la mercadería entró al inventario. */
  receivedOn?: string
}

export type PayablePayment = { id: string; date: string; amount: number; method: string; document: string }

export type Payable = {
  id: string
  number: string
  date: string
  dueDate: string
  supplierId?: string
  supplierName: string
  invoice: string
  concept: string
  category: string
  amount: number
  payments: PayablePayment[]
  purchaseId?: string
  payrollId?: string
  /** Factura con IVA: en el régimen general separa el crédito fiscal. */
  withTax?: boolean
}

export type FixedCost = {
  id: string
  name: string
  category: string
  amount: number
  /** Día del mes en que vence. */
  day: number
  active: boolean
  /** Llega con factura que separa IVA crédito. */
  withTax?: boolean
  area?: ExpenseArea
}

export type PayrollLine = {
  userId: string
  name: string
  code: string
  salary: number
  servicesBase: number
  services: number
  commissionRate: number
  commission: number
  bonus: number
  /** Bonificación incentivo del mes. */
  incentive?: number
  extra: number
  deductions: number
  /** Anticipo sobre sueldos descontado en esta planilla. */
  salaryAdvance?: number
  /** Otros gastos del trabajador descontados en esta planilla. */
  workerExpense?: number
  /** Parte de los descuentos que paga compras del trabajador. */
  purchases?: number
  igss: number
  net: number
  employerIgss: number
  aguinaldo: number
  bono14: number
  vacaciones: number
  indemnizacion: number
}

export type PayrollRun = {
  id: string
  period: string
  paidAt: string
  method: string
  document: string
  payableId?: string
  lines: PayrollLine[]
}

export type TaskStatus = 'pendiente' | 'en curso' | 'hecha'

export type Task = {
  id: string
  title: string
  detail: string
  assigneeId?: string
  dueDate?: string
  priority: 'alta' | 'media' | 'baja'
  status: TaskStatus
  createdBy?: string
  createdAt: string
  doneAt?: string
  folio?: number
}

export type CashClose = {
  id: string
  /** Último día que cubre el corte. */
  date: string
  /** Primer día que cubre; los cortes viejos cubren solo `date`. */
  from?: string
  opening: number
  cashIn: number
  cashOut: number
  /** Efectivo que salió a depósitos en esos días. */
  deposited?: number
  expected: number
  counted: number
  difference: number
  byMethod: Record<string, number>
  split?: CashSplit
  closedBy?: string
  closedAt: string
  note: string
  /** Billetes y monedas que se contaron al cerrar, antes de depositar. */
  count?: CashCount
  /** Efectivo que salió al banco como parte del cierre; el siguiente corte arranca con `counted` menos esto. */
  depositedAtClose?: number
  /** Una boleta por tipo (servicios y ventas), con su motivo si ese tipo no se depositó. */
  slips?: CloseSlip[]
}

export type DepositKind = 'servicios' | 'ventas'

/** Cuántos billetes y monedas de cada denominación (en quetzales, como texto de la clave). */
export type CashCount = { bills: Record<string, number>; coins: Record<string, number> }

export type CloseSlip = {
  kind: DepositKind
  /** Depósito que quedó registrado; falta si no se depositó ese tipo. */
  depositId?: string
  accountName?: string
  reference?: string
  amount: number
  /** Por qué ese tipo no se depositó en el corte. */
  reason?: string
}

/** Cuenta bancaria a la que se deposita; la administra el administrador. */
export type BankAccount = {
  id: string
  /** Nombre corto que se ve en el corte, p. ej. «Servicios». */
  name: string
  bank: string
  number: string
  /** Para qué tipo de depósito se ofrece; «ambas» sale en los dos. */
  use: DepositKind | 'ambas'
  active: boolean
}

/** Cobros de ventas y servicios separados por factura. */
export type CashSplit = Record<'facturado' | 'sinFactura', { ventas: number; servicios: number }>

/** Efectivo que sale de la caja al banco. No es gasto: solo baja el efectivo acumulado. */
export type CashDeposit = {
  id: string
  date: string
  amount: number
  bank: string
  reference: string
  note: string
  userId?: string
  at: string
  /** Tipo de lo que se depositó, cuando salió de un corte. */
  kind?: DepositKind
  accountId?: string
  /** Foto de la boleta: tomada o cargada. */
  photo?: string
  /** Corte en el que se registró. */
  closeId?: string
}

export type Lead = {
  id: string
  name: string
  phone: string
  message: string
  createdAt: string
}

export type Settings = {
  whatsapp: string
  address: string
  hours: string
  /** Sin régimen elegido, la contabilidad no separa impuestos. */
  taxRegime?: 'general' | 'pequeno'
  /** Cambios de régimen con su fecha, para que el historial no se recalcule con el régimen nuevo. */
  taxHistory?: { from: string; regime?: 'general' | 'pequeno' }[]
  cashFloat?: number
  /** Meta mensual de paquetes de grooming del control general. */
  controlGoal?: number
  /** Aviso arriba del sitio público; vacío no se muestra. */
  promoText?: string
  promoLink?: string
  facebook?: string
  instagram?: string
  /** Reseñas reales de clientes; la sección del sitio aparece solo si hay alguna. */
  reviews?: SiteReview[]
  /** Fotos de resultados para la galería del sitio. */
  gallery?: SitePhoto[]
  /** Categorías de producto agregadas además de las base. */
  productCategories?: string[]
  /** Cuentas donde se depositan las boletas del corte. */
  bankAccounts?: BankAccount[]
}

export type SiteReview = { name: string; text: string }

export type SitePhoto = { src: string; caption: string }

export type WaDirection = 'in' | 'out'

/** Estado de entrega según Cloud API. Los mensajes viejos pueden traer solo recibido/enviado. */
export type WaDelivery = 'pendiente' | 'enviado' | 'entregado' | 'leido' | 'fallido' | 'recibido'

export type WaMediaKind = 'image' | 'sticker' | 'audio' | 'video' | 'document'

/** Archivo que mandó el cliente. El contenido se baja de Meta al abrirlo y se guarda en el servidor. */
export type WaMedia = {
  kind: WaMediaKind
  id: string
  mime?: string
  name?: string
  /** Nota de voz (audio grabado en el momento). */
  voice?: boolean
}

export type WaMessage = {
  id: string
  direction: WaDirection
  body: string
  at: string
  status: WaDelivery
  /** Id que devolvió Meta; sirve para actualizar entregado/leído. */
  externalId?: string
  error?: string
  media?: WaMedia
  /** Enlace a un mapa cuando el cliente comparte su ubicación. */
  link?: string
}

export type Conversation = {
  id: string
  phone: string
  name: string
  petName: string
  unread: number
  messages: WaMessage[]
  /** Último mensaje entrante del cliente; habilita texto libre 24 h. */
  lastInboundAt?: string
}

export type AppState = {
  version: number
  revision?: number
  sessionUserId: string | null
  users: User[]
  appointments: Appointment[]
  movements: Movement[]
  leads: Lead[]
  /** Si falta, la tienda usa el catálogo de demostración. */
  products?: CatalogItem[]
  settings: Settings
  conversations: Conversation[]
  controlRows?: ControlRow[]
  sales?: Sale[]
  stockMoves?: StockMove[]
  suppliers?: Supplier[]
  purchases?: Purchase[]
  payables?: Payable[]
  fixedCosts?: FixedCost[]
  payrolls?: PayrollRun[]
  tasks?: Task[]
  cashCloses?: CashClose[]
  deposits?: CashDeposit[]
  attendance?: Attendance[]
  /** Último número usado por serie (ING, EG, VEN, COM, CXP, FOLIO). Evita repetir documentos borrados. */
  counters?: Record<string, number>
}
