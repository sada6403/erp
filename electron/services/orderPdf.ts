// v1.1 C: a printable page with the full details of one customer order (products, quantities, totals, payment split, delivery address, who placed it).
// Pure: no Electron here, so it is tested directly. The PDF itself is printed from this HTML by orders:exportPdf.
type Row = Record<string, unknown>
const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string))
const money = (n: unknown) => 'Rs ' + (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const METHODS: Record<string, string> = { cod: 'Cash on delivery', bank_transfer: 'Bank transfer' }

/** Who may download an order PDF: a Super Admin (any branch) or a branch manager (their own branch only). Cashiers and others may not. */
export function orderPdfScope(user: Row | undefined, perms: Row): { allowed: boolean; branchLimit: string | null; reason?: string } {
  if (perms.all) return { allowed: true, branchLimit: null }
  if (!perms.employees) return { allowed: false, branchLimit: null, reason: 'Only a Super Admin or a branch manager can download order PDFs' }
  const branch = user?.branch_id ? String(user.branch_id) : ''
  if (!branch) return { allowed: false, branchLimit: null, reason: 'Your account has no branch' }
  return { allowed: true, branchLimit: branch }
}

export const orderPdfName = (o: Row) => `order-${String(o.order_number ?? 'details').replace(/[^A-Za-z0-9_-]/g, '')}.pdf`

export function buildOrderHtml(o: Row, now: Date = new Date()): string {
  const items = (Array.isArray(o.items) ? o.items : []) as Row[]
  const subtotal = items.reduce((s, i) => s + (Number(i.line_total) || 0), 0)
  const wallet = Number(o.wallet_amount) || 0
  const total = Number(o.total_amount) || 0
  const cod = Math.max(0, Math.round((total - wallet - (Number(o.paid_amount) || 0)) * 100) / 100)
  const placed = (o.placed_by as Row | null | undefined)
  const by = placed?.type === 'agent' ? `${placed.name ?? 'Field agent'} (agent, on behalf of ${o.on_behalf_of ?? 'the customer'})` : placed?.type === 'customer_app' ? `${placed.name ?? 'Customer'} (customer, mobile app)` : placed?.name ? `${placed.name} (POS staff)` : ''
  const pm = METHODS[String(o.payment_method ?? '')] ?? String(o.payment_method ?? '')
  const rows = items.map(i => `<tr><td>${esc(i.product_name)}${i.variant_name ? ` (${esc(i.variant_name)})` : ''}</td><td class="r">${esc(Number(i.quantity))} ${esc(i.unit ?? '')}</td><td class="r">${money(i.unit_price)}</td><td class="r">${money(i.line_total)}</td></tr>`).join('')
  const kv = (k: string, v: unknown) => (v === null || v === undefined || v === '' ? '' : `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`)
  return `<!doctype html><html><head><meta charset="utf-8"><title>Order ${esc(o.order_number)}</title><style>
body{font-family:Segoe UI,Arial,sans-serif;color:#111;margin:24px;font-size:12px}h1{font-size:20px;margin:0 0 2px}h2{font-size:13px;margin:16px 0 6px;border-bottom:1px solid #ccc;padding-bottom:2px}
table{border-collapse:collapse;width:100%}td,th{padding:4px 6px;vertical-align:top;text-align:left}.items th{background:#f1f1f1;border-bottom:1px solid #bbb}.items td{border-bottom:1px solid #e5e5e5}.r{text-align:right}
.kv th{width:30%;color:#555;font-weight:600}.tot td,.tot th{padding:2px 6px}.tot .r{width:140px}.big td,.big th{font-weight:700;font-size:13px;border-top:1px solid #333}.muted{color:#666;font-size:10px}
</style></head><body>
<h1>Order ${esc(o.order_number)}</h1>
<div class="muted">${esc(o.channel === 'app' ? 'Mobile app' : 'POS')}${o.branch_name ? ` · ${esc(o.branch_name)}` : ''} · placed ${esc(o.created_at ?? '')} · status ${esc(o.status ?? '')} · printed ${esc(now.toISOString().slice(0, 16).replace('T', ' '))}</div>
<h2>Customer</h2><table class="kv">${kv('Name', o.customer_name)}${kv('Phone', o.customer_phone)}${kv('Placed by', by)}</table>
<h2>Deliver to</h2><table class="kv">${kv('Address', o.customer_address)}${kv('Estimated date', o.estimated_delivery_date)}${kv('Notes', o.notes)}</table>
<h2>Products</h2><table class="items"><thead><tr><th>Product</th><th class="r">Quantity</th><th class="r">Unit price</th><th class="r">Total</th></tr></thead><tbody>${rows}</tbody></table>
<table class="tot" style="margin-top:8px;margin-left:auto;width:320px"><tr><td>Products</td><td class="r">${money(subtotal)}</td></tr><tr><td>Delivery fee</td><td class="r">${money(o.delivery_fee)}</td></tr>
${wallet > 0 ? `<tr><td>Paid from wallet</td><td class="r">- ${money(wallet)}</td></tr>` : ''}<tr class="big"><th>Order total</th><td class="r">${money(total)}</td></tr>
<tr><td>${esc(pm || 'Payment')}${wallet > 0 || cod > 0 ? ' to pay on delivery' : ''}</td><td class="r">${money(cod)}</td></tr></table>
</body></html>`
}
